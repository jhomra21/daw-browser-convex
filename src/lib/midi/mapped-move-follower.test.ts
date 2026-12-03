import { expect, test } from 'bun:test'
import { getAutomationParameterDescriptor } from '@daw-browser/shared'
import { createMappedMoveFollower } from './mapped-move-follower'
import type { MappedMove } from './project-midi-mapping-router'

const descriptor = getAutomationParameterDescriptor('volume')

if (!descriptor) throw new Error('Volume has no descriptor.')

const move = (value: number): MappedMove => ({
  targetKey: 'key',
  target: { trackId: 'a', parameterId: 'volume' },
  parameter: { instanceId: 'mixer:a', parameterId: 'mixer.gain', descriptor, toLive: (live) => live },
  value,
})

const harness = (save: (move: MappedMove) => void | Promise<void>, failed: (cause: unknown) => void = () => {}) => {
  const timers = new Map<number, () => void>()
  let next = 0
  const shown: ReadonlyMap<string, number>[] = []

  const follower = createMappedMoveFollower({
    settleMs: 250,
    scheduler: {
      schedule: (callback) => {
        timers.set(++next, callback)

        return next
      },
      clear: (timer) => { timers.delete(timer) },
    },
    show: (values) => shown.push(values),
    save,
    failed,
  })

  return { follower, shown, fire: () => { for (const [timer, callback] of timers) {
      timers.delete(timer)
      callback()
    } }, last: () => shown.at(-1) }
}

test('a settled value keeps showing until its save lands, so the control does not snap back', async () => {
  let land = () => {}
  const h = harness(() => new Promise<void>((resolve) => { land = resolve }))

  h.follower.move(move(0.4))
  h.fire()
  expect(h.last()?.get('key')).toBe(0.4)

  land()
  await Promise.resolve()
  await Promise.resolve()
  expect(h.last()?.size).toBe(0)
})

test('a move during a save shows the newer value and saves it after its own stillness', async () => {
  const saved: number[] = []
  let land = () => {}

  const h = harness((settled) => {
    saved.push(settled.value)

    return new Promise<void>((resolve) => { land = resolve })
  })

  h.follower.move(move(0.4))
  h.fire()
  h.follower.move(move(0.6))
  land()
  await Promise.resolve()
  await Promise.resolve()
  expect(h.last()?.get('key')).toBe(0.6)
  h.fire()
  expect(saved).toEqual([0.4, 0.6])
})

test('a failed save is reported and stops showing the value', async () => {
  const failures: unknown[] = []
  const h = harness(() => Promise.reject(new Error('refused')), (error) => failures.push(error))

  h.follower.move(move(0.4))
  h.fire()
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
  expect(failures).toHaveLength(1)
  expect(h.last()?.size).toBe(0)
})

test('settled values of one parameter save one at a time, and only the newest waits behind the one in flight', async () => {
  const saved: number[] = []
  const lands: (() => void)[] = []

  const h = harness((settled) => {
    saved.push(settled.value)

    return new Promise<void>((resolve) => { lands.push(resolve) })
  })

  h.follower.move(move(0.1))
  h.fire()
  h.follower.move(move(0.5))
  h.fire()
  h.follower.move(move(0.9))
  h.fire()
  expect(saved).toEqual([0.1])
  expect(h.last()?.get('key')).toBe(0.9)

  lands[0]?.()
  await Promise.resolve()
  await Promise.resolve()
  expect(saved).toEqual([0.1, 0.9])
  lands[1]?.()
  await Promise.resolve()
  await Promise.resolve()
  expect(h.last()?.size).toBe(0)
})

test('a cancel drops the value waiting behind a save', async () => {
  const saved: number[] = []
  let land = () => {}

  const h = harness((settled) => {
    saved.push(settled.value)

    return new Promise<void>((resolve) => { land = resolve })
  })

  h.follower.move(move(0.1))
  h.fire()
  h.follower.move(move(0.5))
  h.fire()
  h.follower.cancel()
  land()
  await Promise.resolve()
  await Promise.resolve()
  expect(saved).toEqual([0.1])
})
