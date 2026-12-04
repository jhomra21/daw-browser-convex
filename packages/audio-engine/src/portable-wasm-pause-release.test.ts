import { expect, test } from 'bun:test'
import type { AudioCoreInstrumentState } from '@daw-browser/audio-core-contract'

const hostV2Url = new URL('../../../public/audio-worklets/daw-portable-audio-core-host-v2.js', import.meta.url)
const wasmUrl = new URL('../../../native/build/audio-core-wasm/audio-core/daw-audio-core-wasm.wasm', import.meta.url)
const sampleRate = 48_000

const synth: Extract<AudioCoreInstrumentState, { kind: 'synth' }> = {
  version: 1, kind: 'synth', voiceCapacity: 8, outputLayout: 'stereo', parameterTargets: [],
  oscillators: [
    { enabled: true, waveform: 0, level: 0.8, octave: 0, semitone: 0, detuneCents: 0, morph: 0 },
    { enabled: false, waveform: 0, level: 0, octave: 0, semitone: 0, detuneCents: 0, morph: 0 },
  ],
  noiseEnabled: false, noiseLevel: 0, filterEnabled: false, filterMode: 0, filterSlope: 0, filterCutoffHz: 4000, filterResonance: 0, filterHighpassHz: 20, hiQuality: false,
  filterKeyTracking: 0, filterEnvelopeAmountOctaves: 0, filterAttackMs: 0, filterDecayMs: 0, filterSustain: 1, filterReleaseMs: 0,
  ampAttackMs: 0, ampDecayMs: 0, ampSustain: 0.8, ampReleaseMs: 100, lfoEnabled: false, lfoWaveform: 0, lfoRateHz: 1,
  lfoPitchCents: 0, lfoFilterOctaves: 0, lfoAmplitude: 0, lfoPan: 0, outputGain: 0.8, outputPan: 0,
}

const graph = {
  version: 1, revision: 1, masterNodeId: 'master', assets: [],
  nodes: [
    { id: 'track', kind: 'instrument', inputLayout: 'stereo', outputLayout: 'stereo', latencyFrames: 0, processorOrder: [], instrument: synth,
      mixer: { instanceId: 100, gain: 1, pan: 0, muted: false, soloed: false, parameterTargets: [] } },
    { id: 'master', kind: 'master', inputLayout: 'stereo', outputLayout: 'stereo', latencyFrames: 0, processorOrder: [],
      mixer: { instanceId: 900, gain: 1, pan: 0, muted: false, soloed: false, parameterTargets: [] } },
  ],
  edges: [{ version: 1, id: 'track-master', fromNodeId: 'track', toNodeId: 'master', gain: 1, tap: 'post-fader', sidechain: false, pdcDelayFrames: 0 }],
}

const peakOf = (signal: readonly number[]) => Math.max(...signal.map(Math.abs))

// A Synth track with one note held for four bars, playing from frame 0.
const playLongNote = async () => {
  const { DawPortableAudioCoreHost } = await import(hostV2Url.href)
  const host = new DawPortableAudioCoreHost({ sampleRate, postMessage: () => undefined, close: () => undefined })
  expect(await host.initialize({ wasmBytes: await Bun.file(wasmUrl).arrayBuffer(), contractHash: 'test-contract', maxFramesPerBlock: 128 })).toBe(true)

  const render = (blocks: number) => Array.from({ length: blocks }, () => {
    const left = new Float32Array(128)
    host.process([], [[left, new Float32Array(128)]])

    return Array.from(left)
  }).flat()

  host.handleMessage({ version: 2, type: 'prepare-graph', requestId: 1, snapshot: graph })
  host.handleMessage({ version: 2, type: 'publish-graph', requestId: 2, revision: 1 })
  host.handleMessage({ version: 2, type: 'transport', requestId: 3, epoch: 1, running: true, frame: 0 })
  host.handleMessage({ version: 2, type: 'install-schedule', requestId: 4, schedule: {
    revision: 1, transportEpoch: 1, sampleRateHz: sampleRate, bpm: 120, timeOrigin: { timelineSec: 0, frame: 0 }, events: [
      { frame: 0, sequence: 1, type: 'note-on', target: { kind: 'instrument', trackId: 'track' }, noteId: 1, pitch: 72, velocity: 0.8 },
      { frame: 4 * 96_000, sequence: 2, type: 'note-off', target: { kind: 'instrument', trackId: 'track' }, noteId: 1, pitch: 72 },
    ] } })
  const playing = peakOf(render(60))

  return { host, render, playing }
}

const pause = (host: { handleMessage: (message: object) => void }, frame: number) =>
  host.handleMessage({ version: 2, type: 'transport', requestId: 5, epoch: 1, running: false, frame })

test('Pause releases the sounding note through its release tail and it decays to silence', async () => {
  const { host, render, playing } = await playLongNote()
  pause(host, 7_680)
  const firstBlock = peakOf(render(1))
  const tail = render(200)

  expect({ audible: playing > 0.1, tailStartsNearLevel: firstBlock > playing * 0.5, silent: peakOf(tail.slice(-4_800)) < 1e-3 })
    .toEqual({ audible: true, tailStartsNearLevel: true, silent: true })
})

test('a live note played after Pause still sounds and Resume does not retrigger the paused note', async () => {
  const { host, render, playing } = await playLongNote()
  pause(host, 7_680)
  render(200)
  host.handleMessage({ version: 2, type: 'instrument-events', epoch: 1, events: [
    { nodeId: 'track', noteId: 64, sequence: 1, frame: 0, type: 'note-on', channel: 0, note: 64, value: 1 },
  ] })
  const live = peakOf(render(20))
  host.handleMessage({ version: 2, type: 'instrument-events', epoch: 1, events: [
    { nodeId: 'track', noteId: 64, sequence: 2, frame: 0, type: 'note-off', channel: 0, note: 64, value: 0 },
  ] })
  render(200)
  host.handleMessage({ version: 2, type: 'transport', requestId: 6, epoch: 1, running: true, frame: 7_680 })

  expect({ liveSounds: live > 0.1, resumeSilent: peakOf(render(40)) < 1e-3, playing: playing > 0.1 })
    .toEqual({ liveSounds: true, resumeSilent: true, playing: true })
})
