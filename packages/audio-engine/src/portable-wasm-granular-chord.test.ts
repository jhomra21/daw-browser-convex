import { expect, test } from 'bun:test'
import type { AudioCoreInstrumentState } from '@daw-browser/audio-core-contract'
import type { PortableWasmStatusMessage } from './portable-wasm-protocol'

// A Granular chord through the built portable core. The sources make the sum's size measurable without a reference: a constant
// is fully coherent (every grain adds), noise is incoherent (grains add in power), and a sine at a known pitch lets the share of
// each note in the chord be read from the spectrum.
const hostUrl = new URL('../../../public/audio-worklets/daw-portable-audio-core-host-v2.js', import.meta.url)
const wasmUrl = new URL('../../../native/build/audio-core-wasm/audio-core/daw-audio-core-wasm.wasm', import.meta.url)
const rate = 48_000
const sourceFrames = 4 * rate
const sineHz = 440
const chord = [60, 64, 67, 72]

const mixerTargets = [
  { id: 'mixer.gain', target: 26, minValue: 0, maxValue: 4 },
  { id: 'mixer.pan', target: 27, minValue: -1, maxValue: 1 },
  { id: 'mixer.mute', target: 28, minValue: 0, maxValue: 1 },
  { id: 'mixer.solo', target: 29, minValue: 0, maxValue: 1 },
]

const trackGraph = (instrument: AudioCoreInstrumentState) => ({
  version: 1, revision: 1, masterNodeId: 'master', assets: [],
  nodes: [
    { id: 'track', kind: 'instrument', inputLayout: 'stereo', outputLayout: 'stereo', latencyFrames: 0, processorOrder: [], instrument,
      mixer: { instanceId: 100, gain: 1, pan: 0, muted: false, soloed: false, parameterTargets: mixerTargets } },
    { id: 'master', kind: 'master', inputLayout: 'stereo', outputLayout: 'stereo', latencyFrames: 0, processorOrder: [],
      mixer: { instanceId: 900, gain: 1, pan: 0, muted: false, soloed: false, parameterTargets: mixerTargets } },
  ],
  edges: [{ version: 1, id: 'track-master', fromNodeId: 'track', toNodeId: 'master', gain: 1, tap: 'post-fader', sidechain: false, pdcDelayFrames: 0 }],
})

const sources = {
  constant: () => new Float32Array(sourceFrames).fill(1),
  noise: () => {
    let state = 12345

    return new Float32Array(sourceFrames).map(() => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0

      return state / 2 ** 31 - 1
    })
  },
  sine: () => new Float32Array(sourceFrames).map((_, frame) => Math.sin(2 * Math.PI * sineHz * frame / rate)),
}

const cloud = (maxGrains: number): AudioCoreInstrumentState => ({
  version: 1, kind: 'granular', voiceCapacity: 8, outputLayout: 'stereo', parameterTargets: [], assetId: 'source', seed: 7, maxGrains,
  'shape': 0.5, freeze: false, grainSizeMs: 50, densityHz: 40, position: 0.5, spray: 1, pitchSemitones: 0, reverseProbability: 0, stereoSpread: 0,
  rootNote: 60, keyFollow: 1, velocityToVolume: 0, volumeDb: 0, ampAttackMs: 0, ampDecayMs: 0, ampSustain: 1, ampReleaseMs: 1,
})

// The left channel after a 0.5 s run-in, with the keys held from frame 0.
const render = async (source: keyof typeof sources, keys: readonly number[], maxGrains: number) => {
  const { DawPortableAudioCoreHost } = await import(hostUrl.href)
  const messages: PortableWasmStatusMessage[] = []
  const host = new DawPortableAudioCoreHost({ sampleRate: rate, postMessage: (message: PortableWasmStatusMessage) => messages.push(message), close: () => undefined })
  expect(await host.initialize({ wasmBytes: await Bun.file(wasmUrl).arrayBuffer(), contractHash: 'test-contract', maxFramesPerBlock: 128 })).toBe(true)
  host.handleMessage({ version: 2, type: 'register-asset', requestId: 900, generation: 0,
    asset: { version: 1, assetId: 'source', frameCount: sourceFrames, sampleRateHz: rate, channelCount: 1 }, planes: [sources[source]()] })
  host.handleMessage({ version: 2, type: 'prepare-graph', requestId: 1, snapshot: trackGraph(cloud(maxGrains)) })
  host.handleMessage({ version: 2, type: 'publish-graph', requestId: 2, revision: 1 })
  expect(messages.findLast((message) => message.type === 'graph-published')?.result).toBe('published')
  host.handleMessage({ version: 2, type: 'transport', requestId: 3, epoch: 1, running: true, frame: 0 })

  host.handleMessage({ version: 2, type: 'install-schedule', requestId: 4, schedule: {
    revision: 1, transportEpoch: 1, sampleRateHz: rate, bpm: 120, timeOrigin: { timelineSec: 0, frame: 0 },
    events: keys.map((pitch, index) => ({
      frame: 0, sequence: index + 1, type: 'note-on', target: { kind: 'instrument', trackId: 'track' }, noteId: index + 1, pitch, velocity: 1 })) } })

  const out: number[] = []

  for (let block = 0; block < 1.5 * rate / 128; block += 1) {
    const left = new Float32Array(128)
    host.process([], [[left, new Float32Array(128)]])
    out.push(...left)
  }

  return out.slice(rate / 2)
}

const peak = (signal: readonly number[]) => Math.max(...signal.map(Math.abs))
const mean = (signal: readonly number[]) => signal.reduce((sum, sample) => sum + Math.abs(sample), 0) / signal.length
const rms = (signal: readonly number[]) => Math.sqrt(signal.reduce((sum, sample) => sum + sample * sample, 0) / signal.length)

// The energy at one frequency, from a Goertzel pass.
const energyAt = (signal: readonly number[], hz: number) => {
  const w = 2 * Math.PI * hz / rate
  const coefficient = 2 * Math.cos(w)
  let previous = 0
  let before = 0

  for (const sample of signal) {
    const next = sample + coefficient * previous - before
    before = previous
    previous = next
  }

  return before * before + previous * previous - coefficient * previous * before
}

const keyHz = (key: number) => sineHz * 2 ** ((key - 60) / 12)

// A grain of 50 ms spreads its pitch over about 20 Hz, and the grains' phases are random: the band around the pitch is the share.
const bandEnergyAt = (signal: readonly number[], hz: number) =>
  Array.from({ length: 13 }, (_, step) => energyAt(signal, hz + (step - 6) * 5)).reduce((sum, energy) => sum + energy, 0)

test('a four-note Granular chord of a coherent source peaks near the square root of its notes above one note, not their number', async () => {
  const single = peak(await render('constant', [60], 64))
  const chordPeak = peak(await render('constant', chord, 64))
  console.log('granular chord constant, default cap', { single, chordPeak, ratio: chordPeak / single })
  expect(chordPeak / single).toBeLessThan(2.2)
})

test('a four-note Granular chord of a noise source plays at the level of one note', async () => {
  const single = rms(await render('noise', [60], 64))
  const chordRms = rms(await render('noise', chord, 64))
  console.log('granular chord noise, default cap', { single, chordRms, ratio: chordRms / single })
  expect(chordRms / single).toBeGreaterThan(0.8)
  expect(chordRms / single).toBeLessThan(1.25)
})

// A full pool holds the same number of grains whoever starts them, so the chord's average level is the single note's.
test('a Granular chord at a saturated grain cap is no louder than one note', async () => {
  for (const source of ['constant', 'noise'] as const) {
    const measure = source === 'constant' ? mean : rms
    const single = measure(await render(source, [60], 2))
    const chordLevel = measure(await render(source, chord, 2))
    console.log('granular chord saturated cap', { source, single, chordLevel, ratio: chordLevel / single })
    expect(chordLevel / single).toBeLessThan(1.25)
  }
})

test('every note of a Granular chord sounds when the grain pool holds fewer grains than the chord asks for', async () => {
  for (const maxGrains of [1, 2, 4]) {
    const signal = await render('sine', chord, maxGrains)
    const energies = chord.map((key) => bandEnergyAt(signal, keyHz(key)))
    const strongest = Math.max(...energies)
    console.log('granular chord note shares', { maxGrains, shares: energies.map((energy) => energy / strongest) })

    for (const energy of energies) expect(energy / strongest).toBeGreaterThan(0.1)
  }
})
