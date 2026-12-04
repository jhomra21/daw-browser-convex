import { expect, test } from 'bun:test'
import type { AudioCoreInstrumentState } from '@daw-browser/audio-core-contract'

const hostV2Url = new URL('../../../public/audio-worklets/daw-portable-audio-core-host-v2.js', import.meta.url)
const wasmUrl = new URL('../../../native/build/audio-core-wasm/audio-core/daw-audio-core-wasm.wasm', import.meta.url)
const sampleRate = 48_000
const burstFrames = 3_000
const noteFrames = [0, 12_000, 24_000, 35_000]

const oneShotSampler: AudioCoreInstrumentState = {
  version: 1, kind: 'sampler', voiceCapacity: 1, outputLayout: 'stereo', parameterTargets: [],
  ampAttackMs: 0, ampDecayMs: 0, ampSustain: 1, ampReleaseMs: 1,
  filterEnabled: false, filterMode: 'lowpass', filterCutoffHz: 8000, filterResonance: 0.7, filterEnvelopeAmount: 0,
  filterAttackMs: 0, filterDecayMs: 0, filterSustain: 1, filterReleaseMs: 0, lfoEnabled: false, lfoRateHz: 1,
  lfoPitchCents: 0, lfoFilterHz: 0, lfoAmplitude: 0, lfoPan: 0, retrigger: false, interpolation: 'normal',
  zones: [{
    assetId: 'burst', keyLow: 0, keyHigh: 127, velocityLow: 1, velocityHigh: 127, rootNote: 60, tuneCents: 0, gain: 1, pan: 0,
    roundRobinGroup: 0, roundRobinIndex: 0, playbackMode: 'one-shot', startFrame: 0, endFrame: burstFrames,
    loopStartFrame: 0, loopEndFrame: 0, crossfadeFrameCount: 0, chokeGroup: 0, envelopeMode: 'trigger',
  }],
}

const trackGraph = (instrument: AudioCoreInstrumentState) => ({
  version: 1, revision: 1, masterNodeId: 'master', assets: [],
  nodes: [
    { id: 'track', kind: 'instrument', inputLayout: 'stereo', outputLayout: 'stereo', latencyFrames: 0, processorOrder: [], instrument,
      mixer: { instanceId: 100, gain: 1, pan: 0, muted: false, soloed: false, parameterTargets: [] } },
    { id: 'master', kind: 'master', inputLayout: 'stereo', outputLayout: 'stereo', latencyFrames: 0, processorOrder: [],
      mixer: { instanceId: 900, gain: 1, pan: 0, muted: false, soloed: false, parameterTargets: [] } },
  ],
  edges: [{ version: 1, id: 'track-master', fromNodeId: 'track', toNodeId: 'master', gain: 1, tap: 'post-fader', sidechain: false, pdcDelayFrames: 0 }],
})

const noteEvents = noteFrames.flatMap((frame, index) => [
  { frame, sequence: index * 2 + 1, type: 'note-on', target: { kind: 'instrument', trackId: 'track' }, noteId: index + 1, pitch: 60, velocity: 0.8 },
  { frame: frame + 1_500, sequence: index * 2 + 2, type: 'note-off', target: { kind: 'instrument', trackId: 'track' }, noteId: index + 1, pitch: 60 },
])

// Plays the clip from frame 0 as a Play does: the graph, then the schedule while paused, then the transport.
const play = async (pausedBlocks: number) => {
  const { DawPortableAudioCoreHost } = await import(hostV2Url.href)
  const host = new DawPortableAudioCoreHost({ sampleRate, postMessage: () => undefined, close: () => undefined })
  expect(await host.initialize({ wasmBytes: await Bun.file(wasmUrl).arrayBuffer(), contractHash: 'test-contract', maxFramesPerBlock: 128 })).toBe(true)
  const burst = new Float32Array(burstFrames).map((_, frame) => 0.5 * Math.sin(0.3 * frame))

  const render = () => {
    const left = new Float32Array(128)
    host.process([], [[left, new Float32Array(128)]])

    return Array.from(left)
  }

  host.handleMessage({ version: 2, type: 'register-asset', requestId: 900, generation: 0,
    asset: { version: 1, assetId: 'burst', frameCount: burstFrames, sampleRateHz: sampleRate, channelCount: 2 }, planes: [burst, burst] })
  host.handleMessage({ version: 2, type: 'prepare-graph', requestId: 1, snapshot: trackGraph(oneShotSampler) })
  host.handleMessage({ version: 2, type: 'publish-graph', requestId: 2, revision: 1 })
  host.handleMessage({ version: 2, type: 'transport', requestId: 3, epoch: 1, running: false, frame: 0 })
  host.handleMessage({ version: 2, type: 'install-schedule', requestId: 4, schedule: {
    revision: 1, transportEpoch: 1, sampleRateHz: sampleRate, bpm: 120, timeOrigin: { timelineSec: 0, frame: 0 }, events: noteEvents } })
  const pausedPeak = Math.max(0, ...Array.from({ length: pausedBlocks }, render).flat().map(Math.abs))
  host.handleMessage({ version: 2, type: 'transport', requestId: 5, epoch: 1, running: true, frame: 0 })

  return { out: Array.from({ length: 400 }, render).flat(), pausedPeak }
}

const soundingNotes = (out: readonly number[]) => noteFrames.filter((frame) =>
  Math.max(...out.slice(frame, frame + 2_000).map(Math.abs)) > 0.01)

// The host keeps rendering while the transport is stopped, and the blocks it renders between the schedule install and
// the start of the transport vary with how long the start takes to prepare its sources.
test('every note of a clip played from frame 0 sounds, however many blocks rendered before the transport started', async () => {
  const takes = await Promise.all([0, 1, 2, 5, 50].map(async (pausedBlocks) => ({ pausedBlocks, ...await play(pausedBlocks) })))

  expect(takes.map(({ pausedBlocks, out, pausedPeak }) => ({ pausedBlocks, sounding: soundingNotes(out), pausedPeak })))
    .toEqual(takes.map(({ pausedBlocks }) => ({ pausedBlocks, sounding: noteFrames, pausedPeak: 0 })))
})
