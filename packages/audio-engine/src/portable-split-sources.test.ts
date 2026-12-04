import { expect, test } from 'bun:test'
import { audioCoreContractVersion, type AudioAssetRef } from '../../audio-core-contract/src/index'
import type { Clip, Track } from '@daw-browser/timeline-core/types'
import { projectPortableClipEvents } from './portable-clip-projector'
import type { PortableWasmStatusMessage } from './portable-wasm-protocol'

const hostV2Url = new URL('../../../public/audio-worklets/daw-portable-audio-core-host-v2.js', import.meta.url)
const wasmUrl = new URL('../../../native/build/audio-core-wasm/audio-core/daw-audio-core-wasm.wasm', import.meta.url)

// The two clip rows a live cloud project held after Split at 2.01 s (project mvr-2, Convex clips table).
const sourceDurationSec = 4.816757369614512
const asset: AudioAssetRef = { version: audioCoreContractVersion, assetId: 'asset-bongo', frameCount: Math.round(sourceDurationSec * 44_100), sampleRateHz: 44_100, channelCount: 1 }

const splitRow = (overrides: Partial<Clip>): Clip => ({
  id: 'clip', name: 'mv-check-bongo.wav', color: 'clip-audio', sourceAssetKey: asset.assetId, sourceDurationSec,
  leftPadSec: 0, bufferOffsetSec: 0, startSec: 0, duration: 0, ...overrides,
})

const rows = [
  splitRow({ id: 'left', startSec: 0, duration: 2.01 }),
  splitRow({ id: 'right', startSec: 2.01, duration: 2.8067573696145125, bufferOffsetSec: 2.01 }),
]

const track: Track = { id: 'track', name: 'Track 2', volume: 1, clips: rows }

const project = (rangeStartSec: number) => projectPortableClipEvents({
  tracks: [track], assets: new Map([[asset.assetId, asset]]), bpm: 120, sampleRateHz: 48_000,
  rangeStartSec, rangeEndSec: 10, epoch: 1, firstSequence: 1,
})

test('the right half of a split cloud clip projects a source offset the core accepts', () => {
  const projection = project(0)

  if (!projection.supported) throw new Error(projection.reasons.join('; '))
  // The core reads the fraction as a float32 and refuses 1.0.
  expect(projection.events.map((event) => Math.fround(event.sourceOffsetFraction ?? 0))).toSatisfy((fractions: number[]) => fractions.every((fraction) => fraction < 1))
  expect(projection.events.map((event) => event.sourceOffsetFrame + (event.sourceOffsetFraction ?? 0))[1]).toBeCloseTo(2.01 * 44_100, 6)
})

test('the built core replaces its sources with the split halves', async () => {
  const { DawPortableAudioCoreHost } = await import(hostV2Url.href)
  const messages: PortableWasmStatusMessage[] = []
  const host = new DawPortableAudioCoreHost({ sampleRate: 48_000, postMessage: (message: PortableWasmStatusMessage) => messages.push(message), close: () => undefined })
  expect(await host.initialize({ wasmBytes: await Bun.file(wasmUrl).arrayBuffer(), contractHash: 'test-contract', maxFramesPerBlock: 128 })).toBe(true)
  const mixer = (instanceId: number) => ({ instanceId, gain: 1, pan: 0, muted: false, soloed: false, parameterTargets: [] })

  host.handleMessage({ version: 2, type: 'prepare-graph', requestId: 1, snapshot: {
    version: 1, revision: 1, masterNodeId: 'master', assets: [],
    nodes: [
      { id: 'track', kind: 'source', inputLayout: 'stereo', outputLayout: 'stereo', latencyFrames: 0, processorOrder: [], mixer: mixer(100) },
      { id: 'master', kind: 'master', inputLayout: 'stereo', outputLayout: 'stereo', latencyFrames: 0, processorOrder: [], mixer: mixer(900) },
    ],
    edges: [{ version: 1, id: 'track-master', fromNodeId: 'track', toNodeId: 'master', gain: 1, tap: 'post-fader', sidechain: false, pdcDelayFrames: 0 }],
  } })
  host.handleMessage({ version: 2, type: 'publish-graph', requestId: 2, revision: 1 })
  host.handleMessage({ version: 2, type: 'transport', requestId: 3, epoch: 1, running: false, frame: 0 })
  host.handleMessage({ version: 2, type: 'register-asset', requestId: 4, generation: 0, asset, planes: [new Float32Array(asset.frameCount).fill(0.1)] })

  const projection = project(0)

  if (!projection.supported) throw new Error(projection.reasons.join('; '))
  host.handleMessage({ version: 2, type: 'replace-sources', requestId: 9, revision: 1, epoch: 1, prepared: [], ordinary: projection.events })
  expect(messages).toContainEqual({ version: 2, type: 'sources-replaced', requestId: 9, revision: 1, epoch: 1, result: 'replaced' })
})
