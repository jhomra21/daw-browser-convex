import 'fake-indexeddb/auto'
import { expect, test } from 'bun:test'
import { audioCoreContractVersion, synthParameterRegistry } from '@daw-browser/audio-core-contract'
import type { AudioCoreGraphSnapshot } from '@daw-browser/audio-core-contract'
import { resolveGraphProcessor } from '@daw-browser/audio-engine/mixer/resolve-graph-processor'
import type { AudioEffectRuntimeInstance } from '@daw-browser/audio-engine/audio-engine'
import { resolveLiveMixerGraph } from '@daw-browser/audio-engine/live-mixer-runtime'
import type { PortableWasmBackendSelection, PortableWasmPlaybackSession } from '@daw-browser/audio-engine/wasm-audio-worklet-backend'
import { audioCoreWasmAbiVersion, audioCoreWasmArtifactVersion, audioCoreWasmPagedAbiVersion } from '@daw-browser/audio-core-wasm'
import {
  createDefaultSynthParams,
  createDefaultUtilityParams,
  synthAutomationKey,
  type ProjectMidiMapping,
  type ProjectMidiMappingSource,
} from '@daw-browser/shared'
import { createPortableBrowserPlaybackController } from '~/lib/portable-browser-playback-controller'
import type { LiveProcessorControl, LiveProcessorControlRequest } from '~/lib/live-processor-control'
import type { RuntimeTrack } from '~/lib/timeline-runtime-types'
import type { MidiInputEvent } from '~/lib/midi/midi-input'
import { createProjectMidiMappingRouter } from './project-midi-mapping-router'

type ProcessorEvents = Parameters<PortableWasmPlaybackSession['queueProcessorEvents']>[3]

const settle = async () => { for (let turn = 0; turn < 20; turn++) await Bun.sleep(0) }

const cc = (controller: number, value: number, channel = 1): MidiInputEvent => ({ sourceId: 'in', timeStamp: 0, channel, kind: 'control-change', controller, value })
const bend = (value: number, channel = 1): MidiInputEvent => ({ sourceId: 'in', timeStamp: 0, channel, kind: 'pitch-bend', value })
const pressure = (value: number, channel = 1): MidiInputEvent => ({ sourceId: 'in', timeStamp: 0, channel, kind: 'channel-pressure', pressure: value })
const polyPressure = (note: number, value: number, channel = 1): MidiInputEvent => ({ sourceId: 'in', timeStamp: 0, channel, kind: 'poly-pressure', note, pressure: value })
const noteOn = (note: number, velocity = 0.5, channel = 1): MidiInputEvent => ({ sourceId: 'in', timeStamp: 0, channel, kind: 'note-on', note, velocity })
const noteOff = (note: number, channel = 1): MidiInputEvent => ({ sourceId: 'in', timeStamp: 0, channel, kind: 'note-off', note, velocity: 0 })

const volumeMapping = (id: string, source: ProjectMidiMappingSource, outputMin = 0, outputMax = 1): ProjectMidiMapping => (
  { id, source, target: { trackId: `track-${id}`, parameterId: 'volume' }, outputMin, outputMax }
)

// A control that records what the router asks of the live parameter path.
const recordingControl = () => {
  const requests: LiveProcessorControlRequest[] = []

  const control: Pick<LiveProcessorControl, 'preview'> = {
    preview: async (request) => {
      requests.push(request)

      return { accepted: true, sequence: requests.length }
    },
  }

  return { control, requests, trackIds: () => requests.map((request) => request.instanceId.replace('mixer:track-', '')).sort() }
}

test('project-midi-mapping-matches-all-source-channel-variants', async () => {
  const { control, requests, trackIds } = recordingControl()
  const router = createProjectMidiMappingRouter({ control: () => control })

  router.setMappings([
    volumeMapping('a', { kind: 'cc', controller: 7 }),
    volumeMapping('b', { kind: 'cc', controller: 7, channel: 2 }),
    volumeMapping('c', { kind: 'cc', controller: 8 }),
    volumeMapping('d', { kind: 'pitch-bend' }),
    volumeMapping('e', { kind: 'pitch-bend', channel: 3 }),
    volumeMapping('f', { kind: 'channel-pressure' }),
    volumeMapping('g', { kind: 'channel-pressure', channel: 1 }),
    volumeMapping('h', { kind: 'poly-pressure' }),
    volumeMapping('i', { kind: 'poly-pressure', pitch: 60 }),
    volumeMapping('j', { kind: 'poly-pressure', pitch: 60, channel: 2 }),
    volumeMapping('k', { kind: 'note', pitch: 60 }),
    volumeMapping('l', { kind: 'note', pitch: 60, channel: 2 }),
  ])

  const matched = async (event: MidiInputEvent) => {
    requests.length = 0
    router.receive(event)
    await settle()

    return trackIds()
  }

  expect({
    cc7ch1: await matched(cc(7, 0.5)),
    cc7ch2: await matched(cc(7, 0.5, 2)),
    cc8ch5: await matched(cc(8, 0.5, 5)),
    cc9: await matched(cc(9, 0.5)),
    bendCh3: await matched(bend(0, 3)),
    bendCh1: await matched(bend(0, 1)),
    pressureCh1: await matched(pressure(0.5, 1)),
    pressureCh2: await matched(pressure(0.5, 2)),
    polyP60Ch2: await matched(polyPressure(60, 0.5, 2)),
    polyP61Ch2: await matched(polyPressure(61, 0.5, 2)),
    polyP60Ch1: await matched(polyPressure(60, 0.5, 1)),
    noteOn60Ch2: await matched(noteOn(60, 0.5, 2)),
    noteOn60Ch1: await matched(noteOn(60, 0.5, 1)),
    noteOn61: await matched(noteOn(61)),
    noteOff60: await matched(noteOff(60)),
    noteOn60Velocity0: await matched(noteOn(60, 0)),
  }).toEqual({
    cc7ch1: ['a'], cc7ch2: ['a', 'b'], cc8ch5: ['c'], cc9: [],
    bendCh3: ['d', 'e'], bendCh1: ['d'],
    pressureCh1: ['f', 'g'], pressureCh2: ['f'],
    polyP60Ch2: ['h', 'i', 'j'], polyP61Ch2: ['h'], polyP60Ch1: ['h', 'i'],
    noteOn60Ch2: ['k', 'l'], noteOn60Ch1: ['k'], noteOn61: [], noteOff60: [], noteOn60Velocity0: [],
  })
})

test('mapped-note-toggles-min-max-on-note-on-only', async () => {
  const { control, requests } = recordingControl()
  const router = createProjectMidiMappingRouter({ control: () => control })
  const mappings = [volumeMapping('a', { kind: 'note', pitch: 60 }, 0.25, 1.5), volumeMapping('b', { kind: 'note', pitch: 60 }, 0, 1)]
  router.setMappings(mappings)

  const sent = async (event: MidiInputEvent) => {
    requests.length = 0
    router.receive(event)
    await settle()

    return requests.map((request) => request.values[0]?.value)
  }

  expect(await sent(noteOn(60))).toEqual([1.5, 1])
  expect(await sent(noteOff(60))).toEqual([])
  expect(await sent(noteOn(60, 0))).toEqual([])
  expect(await sent(noteOn(60, 0.9))).toEqual([0.25, 0])
  expect(await sent(noteOn(60))).toEqual([1.5, 1])
  // The toggle state is bookkeeping of the mapping set: a changed set, or a lost input, starts every note mapping from Min again.
  router.setMappings(mappings)
  expect(await sent(noteOn(60))).toEqual([1.5, 1])
  router.clearToggles()
  expect(await sent(noteOn(60))).toEqual([1.5, 1])
  expect(await sent(noteOn(60))).toEqual([0.25, 0])
})

const selected: PortableWasmBackendSelection = {
  selected: true,
  capability: {
    available: true,
    artifact: {
      bytes: new ArrayBuffer(0),
      module: new WebAssembly.Module(new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0])),
      manifest: {
        version: audioCoreWasmArtifactVersion, abiVersion: audioCoreWasmAbiVersion, pagedAbi: audioCoreWasmPagedAbiVersion,
        contractVersion: audioCoreContractVersion, contractHash: 'test', fixedMemory: true, memoryBytes: 1, sha256: 'test', wasmUrl: 'test',
      },
    },
    sharedQueue: 'available',
  },
}

const context: AudioContext = Object.assign(Object.create(null), { sampleRate: 48_000 })
const track: RuntimeTrack = { id: 'synth', kind: 'instrument', name: 'Synth', volume: 0.8, clips: [] }

// The real portable controller over a recording session: what the router sends is what the worklet would be asked to apply.
const portableFixture = async (options: { holdProcessorEvents?: Promise<void> } = {}) => {
  const processorBatches: Array<{ revision: number; events: ProcessorEvents }> = []
  const instrumentBatches: Array<ReadonlyArray<{ nodeId: string; type: string; note: number; value: number }>> = []
  const graphs: AudioCoreGraphSnapshot[] = []
  const instances: AudioEffectRuntimeInstance[] = [{ id: 'utility-1', kind: 'utility', params: { version: 1, state: createDefaultUtilityParams() } }]
  const fx = { masterFxInstances: instances, trackFx: { synth: { instances: [], instrument: { kind: 'synth' as const, instanceId: 'synth:1', params: createDefaultSynthParams() } } } }

  const snapshot = {
    revision: 1, bpm: 120,
    transport: { state: 'playing' as const, playheadSec: 0, loopEnabled: false, loopStartSec: 0, loopEndSec: 0 },
    tracks: [track], assets: [],
    mixer: { graph: resolveLiveMixerGraph([track], fx.trackFx, { masterFxInstances: instances }), fx, automationEnvelopes: [], sidechainRoutes: [] },
  }

  const controller = createPortableBrowserPlaybackController({
    compileSnapshot: async () => ({ supported: true, snapshot }),
    getAudioContext: () => context,
    select: async () => selected,
    backend: { createPlaybackSession: async () => ({
      connectInput: () => () => undefined, dispose: () => undefined, markActive: () => undefined,
      onFault: () => () => true, onRecordingStatus: () => () => true, onTransportPosition: () => () => true,
      postRecordingControl: () => undefined,
      prepareGraph: async (graph: AudioCoreGraphSnapshot) => { graphs.push(graph) },
      registerAsset: async () => ({ status: 'registered' as const, handle: { slot: 0, generation: 1 } }),
      publishGraph: async () => undefined, installSchedule: async () => undefined, scheduleSources: async () => undefined,
      setTransport: async () => undefined,
      queueProcessorEvents: async (revision: number, _epoch: number, _sequence: number, events: ProcessorEvents) => {
        await options.holdProcessorEvents
        processorBatches.push({ revision, events })
      },
      queueInstrumentEvents: async (_epoch: number, events: typeof instrumentBatches[number]) => { instrumentBatches.push(events) },
    }) },
  })

  expect(await controller.start(snapshot.transport)).toBe('started')
  const graph = graphs[0]

  if (!graph) throw new Error('The session was not given a graph.')
  const router = createProjectMidiMappingRouter({ control: () => controller.liveProcessorControl })

  return { controller, router, processorBatches, instrumentBatches, graph }
}

test('mapped-cc-reaches-portable-live-parameter', async () => {
  const f = await portableFixture()

  try {
    const filterKey = synthAutomationKey('synth', 'synth:1', 'filter.frequency')
    const filterTarget = synthParameterRegistry.find((entry) => entry.id === 'synth.filterCutoffHz')?.target

    f.router.setMappings([
      { id: 'gain', source: { kind: 'cc', controller: 1 }, target: { master: true, processorInstanceId: 'utility-1', parameterId: 'utility.gainDb' }, outputMin: -12, outputMax: 6 },
      { id: 'volume', source: { kind: 'cc', controller: 2 }, target: { trackId: 'synth', parameterId: 'volume' }, outputMin: 0, outputMax: 1 },
      { id: 'master-volume', source: { kind: 'cc', controller: 3 }, target: { master: true, parameterId: 'volume' }, outputMin: 0, outputMax: 2 },
      { id: 'filter', source: { kind: 'cc', controller: 4 }, target: { trackId: 'synth', parameterId: filterKey }, outputMin: 200, outputMax: 2000 },
      { id: 'vst', source: { kind: 'cc', controller: 5 }, target: { trackId: 'synth', processorInstanceId: 'vst-1', parameterId: 'vst3:vst-1:7' }, outputMin: 0, outputMax: 1 },
      { id: 'gone', source: { kind: 'cc', controller: 6 }, target: { trackId: 'deleted-track', parameterId: 'volume' }, outputMin: 0, outputMax: 1 },
      { id: 'stranger', source: { kind: 'cc', controller: 7 }, target: { master: true, processorInstanceId: 'removed-effect', parameterId: 'utility.gainDb' }, outputMin: 0, outputMax: 1 },
    ])

    const utility = resolveGraphProcessor(f.graph, 'utility-1')
    const synthMixer = f.graph.nodes.find((node) => node.id === 'synth')?.mixer
    const masterMixer = f.graph.nodes.find((node) => node.id === f.graph.masterNodeId)?.mixer

    const gainTarget = utility?.parameterTargets.get('utility.gainDb')

    if (!utility || gainTarget === undefined || !synthMixer || !masterMixer) throw new Error('The graph is missing a mapped target.')

    f.router.receive(cc(1, 0.5))
    await settle()
    expect(f.processorBatches.at(-1)?.events).toEqual([{ processorInstanceId: utility.processor.instanceId, parameterTarget: gainTarget, frameOffset: 0, value: -3 }])

    f.router.receive(cc(2, 0.25))
    f.router.receive(cc(3, 1))
    await settle()
    expect(f.processorBatches.slice(-2).flatMap((batch) => batch.events)).toEqual([
      { processorInstanceId: synthMixer.instanceId, parameterTarget: 26, frameOffset: 0, value: 0.25 },
      { processorInstanceId: masterMixer.instanceId, parameterTarget: 26, frameOffset: 0, value: 2 },
    ])

    f.router.receive(cc(4, 0))
    await settle()
    expect(f.instrumentBatches.at(-1)).toEqual([expect.objectContaining({ nodeId: 'synth', type: 'parameter', note: filterTarget })])
    expect(f.instrumentBatches.at(-1)?.[0]?.value).toBeCloseTo(200, 3)

    const delivered = f.processorBatches.length + f.instrumentBatches.length
    f.router.receive(cc(5, 1))
    f.router.receive(cc(6, 1))
    f.router.receive(cc(7, 1))
    await settle()
    expect(f.processorBatches.length + f.instrumentBatches.length).toBe(delivered)
  } finally { f.controller.dispose() }
})

test('rapid-midi-coalesces-within-live-queue-bound', async () => {
  const held = Promise.withResolvers<void>()
  const f = await portableFixture({ holdProcessorEvents: held.promise })

  try {
    f.router.setMappings([{ id: 'gain', source: { kind: 'cc', controller: 1 }, target: { master: true, processorInstanceId: 'utility-1', parameterId: 'utility.gainDb' }, outputMin: -12, outputMax: 6 }])

    for (let step = 0; step <= 1000; step++) f.router.receive(cc(1, step / 1000))
    held.resolve()
    await settle()
    expect(f.processorBatches.map((batch) => batch.events.map((event) => event.value))).toEqual([[-12], [6]])
  } finally { f.controller.dispose() }

  // Many targets moved at once still reach the session one request at a time, each inside the 256-event bound.
  const { control, requests } = recordingControl()
  let inFlight = 0, widest = 0

  const router = createProjectMidiMappingRouter({
    control: () => ({ preview: async (request) => {
      inFlight++
      widest = Math.max(widest, inFlight)
      await Promise.resolve()
      inFlight--

      return control.preview(request)
    } }),
  })

  router.setMappings(Array.from({ length: 300 }, (_, index) => volumeMapping(String(index), { kind: 'cc', controller: 1 })))

  for (let step = 0; step < 50; step++) router.receive(cc(1, step / 50))
  await settle()
  expect({ widest, largest: Math.max(...requests.map((request) => request.values.length)) }).toEqual({ widest: 1, largest: 1 })
  expect(requests.slice(-300).every((request) => request.values[0]?.value === 49 / 50)).toBe(true)
})
