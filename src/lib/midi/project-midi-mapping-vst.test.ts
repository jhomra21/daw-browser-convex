import { expect, test } from 'bun:test'
import { automationTargetKey, externalAutomationParameterId, type ProjectMidiMapping } from '@daw-browser/shared'
import { liveParameterOfLane, type LiveProcessorControlRequest } from '~/lib/live-processor-control'
import type { NativeVstParameterEvent } from '~/lib/desktop/native-vst-parameter-queue'
import type { MidiInputEvent } from '~/lib/midi/midi-input'
import { createProjectMidiMappingRouter, type MappedMove } from './project-midi-mapping-router'

const settle = async () => { for (let turn = 0; turn < 20; turn++) await Bun.sleep(0) }

const cc = (controller: number, value: number): MidiInputEvent => ({ sourceId: 'in', timeStamp: 0, channel: 1, kind: 'control-change', controller, value })

const parameterId = externalAutomationParameterId('vst-1', 7)
const mapping: ProjectMidiMapping = { id: 'vst', source: { kind: 'cc', controller: 1 }, target: { trackId: 'keys', processorInstanceId: 'vst-1', parameterId }, outputMin: 0.2, outputMax: 0.8 }

const recorders = () => {
  const vstEvents: NativeVstParameterEvent[] = []
  const requests: LiveProcessorControlRequest[] = []
  const moves: MappedMove[] = []

  return {
    vstEvents, requests, moves,
    vst: {
      enqueue: async (event: NativeVstParameterEvent) => {
        vstEvents.push(event)

        return 'delivered' as const
      },
    },
    control: {
      preview: async (request: LiveProcessorControlRequest) => {
        requests.push(request)

        return { accepted: true as const, sequence: 1 }
      },
    },
  }
}

test('mapped-vst-parameter-overrides-and-reenables-schedule', async () => {
  const f = recorders()
  const router = createProjectMidiMappingRouter({ control: () => f.control, vst: () => f.vst, moved: (move) => f.moves.push(move) })
  router.setMappings([mapping])

  for (const value of [0, 0.5, 1]) router.receive(cc(1, value))
  await settle()

  // The host's own live parameter lane carries the move, as the plugin card's slider does, and the session's lane request is not used.
  expect(f.vstEvents.at(-1)).toEqual({ instanceId: 'vst-1', id: 7, value: 0.8 })
  expect(f.requests).toEqual([])

  // The move overrides the lane the plugin's parameter is automated on, and that lane re-enables as the same live parameter.
  const lane = { kind: 'track', trackId: 'keys', effectInstanceId: 'vst-1' } as const
  expect(f.moves.map((move) => move.targetKey)).toEqual(Array(3).fill(automationTargetKey(lane, parameterId)))
  expect(liveParameterOfLane(lane, parameterId)).toEqual({ instanceId: 'vst-1', parameterId })
  expect(f.moves[0]?.parameter).toMatchObject({ instanceId: 'vst-1', parameterId })
})

test('a mapped VST parameter does nothing without a native session', async () => {
  const f = recorders()
  const router = createProjectMidiMappingRouter({ control: () => f.control, vst: () => undefined })
  router.setMappings([mapping])

  router.receive(cc(1, 1))
  await settle()

  expect({ vst: f.vstEvents, requests: f.requests }).toEqual({ vst: [], requests: [] })
})

test('a mapped VST parameter of another instance than the mapping names is not resolved', async () => {
  const f = recorders()
  const router = createProjectMidiMappingRouter({ control: () => f.control, vst: () => f.vst })
  router.setMappings([{ ...mapping, target: { ...mapping.target, processorInstanceId: 'vst-2' } }])

  router.receive(cc(1, 1))
  await settle()

  expect(f.vstEvents).toEqual([])
})

test('a mapped VST parameter with no native queue starts no override, save or toggle', async () => {
  const f = recorders()
  const notes: ProjectMidiMapping = { ...mapping, id: 'toggle', source: { kind: 'note', pitch: 60 } }
  const queues: (typeof f.vst)[] = []
  const router = createProjectMidiMappingRouter({ control: () => f.control, vst: () => queues[0], moved: (move) => f.moves.push(move) })
  router.setMappings([mapping, notes])

  router.receive(cc(1, 1))
  router.receive({ sourceId: 'in', timeStamp: 0, channel: 1, kind: 'note-on', note: 60, velocity: 1 })
  await settle()
  expect(f.moves).toEqual([])

  // The note above was not a toggle: the first note-on once a queue exists goes to Max.
  queues.push(f.vst)
  router.receive({ sourceId: 'in', timeStamp: 0, channel: 1, kind: 'note-on', note: 60, velocity: 1 })
  await settle()
  expect(f.vstEvents.map((event) => event.value)).toEqual([0.8])
})
