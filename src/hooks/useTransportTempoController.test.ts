import { createRoot, flush } from 'solid-js'
import { afterEach, beforeEach, expect, test } from 'bun:test'

import { installGlobals } from '~/test-support/install-globals'
import { useTransportTempoController } from './useTransportTempoController'

class FakeInput {
  classList = { add: () => undefined, remove: () => undefined }
  setPointerCapture = () => undefined
  releasePointerCapture = () => undefined
}

let restore = () => {}

beforeEach(() => { restore = installGlobals({ HTMLInputElement: FakeInput }) })

afterEach(() => restore())

const pointer = (clientY: number) => ({ currentTarget: new FakeInput(), pointerId: 1, clientY, shiftKey: false, preventDefault: () => undefined })

// The pointer events are plain objects: the controller reads only these fields.
const mount = (commitOnRelease: boolean, updateBpm = true) => {
  const commits: number[] = []
  let bpm = 120

  const controller = createRoot(() => useTransportTempoController({
    bpm: () => bpm,
    commitOnRelease: () => commitOnRelease,
    onChangeBpm: (next) => {
      commits.push(next)

      if (updateBpm) bpm = next
    },
  }))

  flush()

  return { controller, commits }
}

const drag = (controller: ReturnType<typeof mount>['controller'], steps: number[]) => {
  const target = new FakeInput()
  const event = (clientY: number) => ({ ...pointer(clientY), currentTarget: target })
  controller.beginTempoDrag(event(100))

  for (const y of steps) controller.updateTempoDrag(event(y))

  controller.endTempoDrag(event(steps.at(-1) ?? 100))
  flush()
}

test('a drag shows the draft while it moves and commits once on release', () => {
  const { controller, commits } = mount(true)
  const target = new FakeInput()
  controller.beginTempoDrag({ ...pointer(100), currentTarget: target })
  controller.updateTempoDrag({ ...pointer(70), currentTarget: target })
  controller.updateTempoDrag({ ...pointer(50), currentTarget: target })
  flush()
  expect(controller.tempoDraft()).toBe('160')
  expect(commits).toEqual([])
  controller.endTempoDrag({ ...pointer(50), currentTarget: target })
  expect(commits).toEqual([160])
})

test('a drag that ends where it began commits nothing', () => {
  const { controller, commits } = mount(true)
  drag(controller, [60, 100])
  expect(commits).toEqual([])
  expect(controller.tempoDraft()).toBe('120')
})

test('a typed value commits once, on Enter', () => {
  const { controller, commits } = mount(true, false)
  controller.setTempoEditing(true)
  controller.setTempoDraft('96')
  flush()
  controller.commitTempo()
  controller.setTempoEditing(false)

  if (controller.tempoEditing()) controller.commitTempo()

  controller.setTempoEditing(false)

  expect(commits).toEqual([96])
})

test('Escape cancels a typed value and blur does not commit', () => {
  const { controller, commits } = mount(true)
  controller.setTempoEditing(true)
  controller.setTempoDraft('96')
  flush()
  controller.setTempoDraft('120')
  controller.setTempoEditing(false)

  if (controller.tempoEditing()) controller.commitTempo()

  controller.setTempoEditing(false)
  flush()

  expect(commits).toEqual([])
  expect(controller.tempoDraft()).toBe('120')
})

test('a typed value commits once on blur', () => {
  const { controller, commits } = mount(true)
  controller.setTempoEditing(true)
  controller.setTempoDraft('96')
  flush()

  if (controller.tempoEditing()) controller.commitTempo()

  controller.setTempoEditing(false)

  expect(commits).toEqual([96])
})

test('a project whose tempo is committed as it moves keeps doing so', () => {
  const { controller, commits } = mount(false)
  drag(controller, [90, 80])
  expect(commits).toEqual([128, 136])
})
