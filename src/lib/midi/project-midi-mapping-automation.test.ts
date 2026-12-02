import 'fake-indexeddb/auto'
import { expect, test } from 'bun:test'
import { automationTargetKey, getAutomationParameterDescriptor, synthAutomationKey, type ProjectMidiMapping } from '@daw-browser/shared'
import type { MidiInputEvent } from '~/lib/midi/midi-input'
import { portableFixture } from '~/test-support/portable-mapping-fixture'
import { mixerLiveInstanceId } from '~/lib/live-processor-control'
import { createProjectMidiMappingRouter, type MappedMove } from './project-midi-mapping-router'
import { createMappedMoveFollower } from './mapped-move-follower'

const settle = async () => { for (let turn = 0; turn < 20; turn++) await Bun.sleep(0) }

const cc = (controller: number, value: number): MidiInputEvent => ({ sourceId: 'in', timeStamp: 0, channel: 1, kind: 'control-change', controller, value })

const mappings: ProjectMidiMapping[] = [
  { id: 'volume', source: { kind: 'cc', controller: 1 }, target: { trackId: 'synth', parameterId: 'volume' }, outputMin: 0, outputMax: 1 },
  { id: 'master', source: { kind: 'cc', controller: 2 }, target: { master: true, parameterId: 'volume' }, outputMin: 0, outputMax: 2 },
  { id: 'filter', source: { kind: 'cc', controller: 3 }, target: { trackId: 'synth', parameterId: synthAutomationKey('synth', 'synth:1', 'filter.frequency') }, outputMin: 200, outputMax: 2000 },
  { id: 'gain', source: { kind: 'cc', controller: 4 }, target: { master: true, processorInstanceId: 'utility-1', parameterId: 'utility.gainDb' }, outputMin: -12, outputMax: 6 },
]

test('mapped-volume-and-instrument-override-and-reenable', async () => {
  const f = await portableFixture()

  try {
    const moves: MappedMove[] = []
    const router = createProjectMidiMappingRouter({ control: () => f.controller.liveProcessorControl, moved: (move) => moves.push(move) })
    router.setMappings(mappings)

    for (const controller of [1, 2, 3, 4]) router.receive(cc(controller, 0.5))
    await settle()

    // A move names the exact parameter automation would drive: the key the controller overrides.
    expect(moves.map((move) => move.targetKey)).toEqual([
      automationTargetKey({ kind: 'track', trackId: 'synth' }, 'volume'),
      automationTargetKey({ kind: 'master' }, 'volume'),
      automationTargetKey({ kind: 'track', trackId: 'synth' }, synthAutomationKey('synth', 'synth:1', 'filter.frequency')),
      automationTargetKey({ kind: 'master', effectInstanceId: 'utility-1' }, 'utility.gainDb'),
    ])

    // Re-enabling a mapped fader hands the lane back to the session, as it does an effect parameter.
    const synthMixer = f.graph.nodes.find((node) => node.id === 'synth')?.mixer

    if (!synthMixer) throw new Error('The synth node has no mixer.')
    const reenable = await f.controller.reenableProcessorAutomation(mixerLiveInstanceId('synth'), ['mixer.gain'])
    expect(reenable).toMatchObject({ accepted: true })
    expect(f.reenabled).toEqual([{ processorInstanceId: synthMixer.instanceId, parameterTargets: [26] }])
  } finally { f.controller.dispose() }
})

const volumeMove = (value: number): MappedMove => {
  const descriptor = getAutomationParameterDescriptor('volume')

  if (!descriptor) throw new Error('Volume has no descriptor.')

  return {
    targetKey: 'track-volume',
    target: { trackId: 'a', parameterId: 'volume' },
    parameter: { instanceId: 'mixer:a', parameterId: 'mixer.gain', descriptor, toLive: (live) => live },
    value,
  }
}

// A scheduler the test fires by hand: a settle is a timer, so its timing is the test's to give.
const manualScheduler = () => {
  let next = 0
  const timers = new Map<number, () => void>()

  return {
    scheduler: {
      schedule: (callback: () => void) => {
        timers.set(++next, callback)

        return next
      },
      clear: (timer: number) => { timers.delete(timer) },
    },
    pending: () => timers.size,
    fire: () => { for (const [timer, callback] of timers) {
        timers.delete(timer)
        callback()
      }
    },
  }
}

test('mapped-move-follows-and-saves-once', async () => {
  const clock = manualScheduler()
  const shown: Array<ReadonlyMap<string, number>> = []
  const saved: number[] = []
  const follower = createMappedMoveFollower({ settleMs: 150, scheduler: clock.scheduler, show: (values) => shown.push(values), save: (move) => { saved.push(move.value) }, failed: (cause) => { throw cause } })

  for (const value of [0.1, 0.4, 0.7]) follower.move(volumeMove(value))
  // Every event moves the display; none of them saves.
  expect(shown.map((values) => values.get('track-volume'))).toEqual([0.1, 0.4, 0.7])
  expect(saved).toEqual([])
  expect(clock.pending()).toBe(1)

  clock.fire()
  expect(saved).toEqual([0.7])
  expect(shown.at(-1)?.get('track-volume')).toBe(0.7)
  await settle()
  expect(shown.at(-1)?.size).toBe(0)

  // A move cut short by a project switch saves nothing and leaves no timer behind.
  follower.move(volumeMove(0.2))
  follower.cancel()
  await settle()
  expect({ pending: clock.pending(), saved, shown: shown.at(-1)?.size }).toEqual({ pending: 0, saved: [0.7], shown: 0 })

  // A note toggle is one discrete move: it saves at once.
  follower.move(volumeMove(1), { immediate: true })
  await settle()
  expect({ pending: clock.pending(), saved }).toEqual({ pending: 0, saved: [0.7, 1] })
})
