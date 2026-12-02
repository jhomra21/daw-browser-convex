import { expect } from 'bun:test'
import { audioCoreContractVersion } from '@daw-browser/audio-core-contract'
import type { AudioCoreGraphSnapshot } from '@daw-browser/audio-core-contract'
import type { AudioEffectRuntimeInstance } from '@daw-browser/audio-engine/audio-engine'
import { resolveLiveMixerGraph } from '@daw-browser/audio-engine/live-mixer-runtime'
import type { PortableWasmBackendSelection, PortableWasmPlaybackSession } from '@daw-browser/audio-engine/wasm-audio-worklet-backend'
import { audioCoreWasmAbiVersion, audioCoreWasmArtifactVersion, audioCoreWasmPagedAbiVersion } from '@daw-browser/audio-core-wasm'
import { createDefaultSynthParams, createDefaultUtilityParams } from '@daw-browser/shared'
import { createPortableBrowserPlaybackController } from '~/lib/portable-browser-playback-controller'
import type { RuntimeTrack } from '~/lib/timeline-runtime-types'
import { createProjectMidiMappingRouter } from '~/lib/midi/project-midi-mapping-router'

type ProcessorEvents = Parameters<PortableWasmPlaybackSession['queueProcessorEvents']>[3]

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
export const portableFixture = async (options: { holdProcessorEvents?: Promise<void> } = {}) => {
  const processorBatches: Array<{ revision: number; events: ProcessorEvents }> = []
  const reenabled: Array<{ processorInstanceId: number; parameterTargets: readonly number[] }> = []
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
      reenableProcessorAutomation: async (_revision: number, _epoch: number, processorInstanceId: number, parameterTargets: readonly number[]) => { reenabled.push({ processorInstanceId, parameterTargets }) },
    }) },
  })

  expect(await controller.start(snapshot.transport)).toBe('started')
  const graph = graphs[0]

  if (!graph) throw new Error('The session was not given a graph.')
  const router = createProjectMidiMappingRouter({ control: () => controller.liveProcessorControl })

  return { controller, router, processorBatches, instrumentBatches, reenabled, graph }
}

