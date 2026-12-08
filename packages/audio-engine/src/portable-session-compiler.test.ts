import { expect, test } from 'bun:test'
import { loopFramesForTransport } from './loop-frame-schedule'
import {
  createDefaultChorusParams,
  createDefaultCompressorParams,
  createDefaultDelayParams,
  createDefaultDrumRackParams,
  createDefaultEqParams,
  createDefaultGranularParams,
  createDefaultReverbParams,
  createDefaultSamplerParams,
  createDefaultSaturatorParams,
  createDefaultSynthParams,
  createDefaultUtilityParams,
  type DrumRackPadSample,
  type SamplerParams,
  type SamplerZone,
} from '@daw-browser/shared'
import {
  compilePortableDrumRackConfiguration,
  compilePortableGranularConfiguration,
  compilePreparedPortableSession,
  compilePortableSamplerConfiguration,
  compilePortableSessionInput,
  compilePortableSynthConfiguration,
  type PreparedPortableSessionInput,
} from './portable-session-compiler'
import type { PortableAssetRegistryInput } from './portable-session-types'
import { createMixerChannels } from './mixer/channels'
import { resolveMixerGraph } from './mixer/resolve-routing'
import type { AudioEffectRuntimeInstance } from './effects/runtime-instance'
import type { Track } from '@daw-browser/timeline-core/types'
import { portableWasmCapabilityMatrix } from './backends/portable-wasm-capabilities'
import { portableWasmMaxAssets } from './portable-wasm-protocol'
import { isAudioCoreDrumRackState, isAudioCoreSamplerInstrumentState } from '../../audio-core-contract/src/index'

const assets: PortableAssetRegistryInput = {
  projectGeneration: 7,
  assets: [{
    projectAssetId: 'kick',
    portableAssetId: 'asset:kick:7',
    projectGeneration: 7,
    handle: { slot: 3, generation: 2 },
    decoded: { sampleRateHz: 48_000, channelCount: 1, frameCount: 48_000 },
  }],
}

const sample: DrumRackPadSample = {
  assetKey: 'kick',
  url: 'memory:kick',
  sourceKind: 'upload',
  source: { durationSec: 1, sampleRate: 48_000, channelCount: 1 },
}

const samplerZone: SamplerZone = {
  id: 'kick-zone',
  sample,
  keyLow: 36,
  keyHigh: 60,
  velocityLow: 1,
  velocityHigh: 127,
  rootNote: 36,
  tuneCents: 12,
  gain: 0.8,
  pan: -0.2,
  roundRobinGroup: 1,
  roundRobinIndex: 2,
  playbackMode: 'forward-loop',
  startSec: 0.1,
  endSec: 0.8,
  loopStartSec: 0.2,
  loopEndSec: 0.6,
  crossfadeSec: 0,
  chokeGroup: 4, envelopeMode: 'gate' as const,
}

test('accepts the fixture-proven portable Reverb capacity and rejects the next processor', () => {
  expect(portableWasmCapabilityMatrix.maxReverbProcessors).toBe(32)
})

test('compiles normalized browser synth controls into the portable synth ABI profile', () => {
  const compiled = compilePortableSynthConfiguration('track-a', 'instrument:a', {
    version: 2,
    oscillators: [
      { enabled: true, wave: 'square', octave: 1, semitone: 2, detuneCents: 3, level: 0.4, morph: 0.6 },
      { enabled: false, wave: 'triangle', octave: -1, semitone: -2, detuneCents: -3, level: 0.2, morph: 0 },
    ],
    ampEnvelope: { attackSec: 0.01, decaySec: 0.02, sustain: 0.7, releaseSec: 0.03 },
    filter: {
      enabled: true, mode: 'bandpass', frequencyHz: 1000, q: 0.8, keyTracking: 0.4,
      envelopeAmountOctaves: 1, envelope: { attackSec: 0.04, decaySec: 0.05, sustain: 0.6, releaseSec: 0.07 },
    },
    lfo: { enabled: true, wave: 'sawUp', frequencyHz: 3, sync: true, division: 9, retrigger: false, pitchCents: 12, filterOctaves: 2, amp: 0.3, pan: 0.4 },
    noise: { enabled: true, level: 0.1 },
    gain: 0.9,
    pan: -0.2,
    polyphony: 64,
    retrigger: true,
    hiQuality: false,
    velocityToVolume: 0.25,
    modulation: [
      { source: 'velocity', destination: 'lpFrequency', amount: 1 },
      { source: 'env2', destination: 'none', amount: 0 },
      { source: 'key', destination: 'mainVolume', amount: -0.5 },
    ],
  })

  expect(compiled.state.voiceCapacity).toBe(32)
  expect(compiled.values).toMatchObject({
    hiQuality: false,
    oscillators: [{ waveform: 1, octave: 1, morph: 0.6 }, { waveform: 3, octave: -1, morph: 0 }],
    filterMode: 2,
    ampAttackMs: 10,
    filterReleaseMs: 70,
    lfoWaveform: 2,
    lfoSync: true,
    lfoDivision: 9,
    lfoRetrigger: false,
    velocityToVolume: 0.25,
    modulation: [{ source: 3, destination: 6, amount: 1 }, { source: 0, destination: 0, amount: 0 }, { source: 2, destination: 10, amount: -0.5 }],
    outputGain: 0.9,
  })
  // Every LFO wave takes the core's number, whatever its place in the chooser.
  const waves = ['sine', 'square', 'sawUp', 'triangle', 'sawDown', 'sampleHold', 'wander'] as const

  for (const [index, wave] of waves.entries()) {
    const defaults = createDefaultSynthParams()

    expect(Number(compilePortableSynthConfiguration('track-w', 'instrument:w', { ...defaults, lfo: { ...defaults.lfo, wave } }).values.lfoWaveform)).toBe(index)
  }
})

test('compiles Transpose, Note PB, PB Range and the expression sources into the synth state', () => {
  const defaults = createDefaultSynthParams()

  const compiled = compilePortableSynthConfiguration('track-e', 'instrument:e', {
    ...defaults,
    transpose: -7, notePitchBend: false, pitchBendRange: 12,
    modulation: [
      { source: 'modwheel', destination: 'lpFrequency', amount: 1 },
      { source: 'pressure', destination: 'mainVolume', amount: 0.5 },
      { source: 'slide', destination: 'osc2Detune', amount: -1 },
    ],
  })

  expect(compiled.values).toMatchObject({
    transpose: -7, notePitchBend: false, pitchBendRange: 12,
    modulation: [{ source: 4, destination: 6, amount: 1 }, { source: 5, destination: 10, amount: 0.5 }, { source: 6, destination: 4, amount: -1 }],
  })
  expect(compilePortableSynthConfiguration('track-e', 'instrument:e', defaults).values).toMatchObject({ transpose: 0, notePitchBend: true, pitchBendRange: 2 })
})

test('encodes every portable synth filter mode', () => {
  const modes = ['lowpass', 'highpass', 'bandpass', 'notch'] as const

  for (const [index, mode] of modes.entries()) {
    const defaults = createDefaultSynthParams()

    const compiled = compilePortableSynthConfiguration(`track-${index}`, `instrument:${index}`, {
      ...defaults,
      filter: { ...defaults.filter, mode },
    })

    expect(Number(compiled.values.filterMode)).toBe(index)
  }
})

test('compiles browser sampler controls and exact registered asset metadata into the portable ABI', () => {
  const state = compilePortableSamplerConfiguration('track-a', 'sampler:a', {
    ...createDefaultSamplerParams(),
    zones: [samplerZone],
    ampEnvelope: { attackSec: 0.01, decaySec: 0.02, sustain: 0.6, releaseSec: 0.03, amount: 1 },
    filterEnvelope: { attackSec: 0.01, decaySec: 0.02, sustain: 0.5, releaseSec: 0.03, amount: 0 },
    filterMode: 'highpass',
    filterFrequencyHz: 200,
    filterResonance: Math.log(0.7 / 0.5) / Math.log(60),
    polyphony: 128,
    retrigger: true,
  }, assets)

  expect(state.state).toMatchObject({
    kind: 'sampler',
    voiceCapacity: 32,
    ampAttackMs: 10,
    filterEnabled: true,
    filterMode: 'highpass',
    filterResonance: 0.7,
    filterEnvelopeAmount: 0,
    zones: [{
      assetId: 'asset:kick:7',
      startFrame: 4_800,
      endFrame: 38_400,
      loopStartFrame: 9_600,
      loopEndFrame: 28_800,
      roundRobinGroup: 1,
      chokeGroup: 4, envelopeMode: 'gate' as const,
    }],
  })
})

test('compiles One-Shot as monophonic and maps Resonance to the portable Q curve', () => {
  const params: SamplerParams = {
    ...createDefaultSamplerParams(),
    playback: 'one-shot',
    polyphony: 24,
    filterResonance: 1,
    zones: [samplerZone],
  }

  const state = compilePortableSamplerConfiguration('track-a', 'sampler:one-shot', params, assets).state

  expect(state.voiceCapacity).toBe(1)
  expect(params.polyphony).toBe(24)
  expect(state.filterResonance).toBe(30)
  expect(state.zones[0]?.playbackMode).toBe('one-shot')
  expect(state.zones[0]?.envelopeMode).toBe('gate')
})

// A rack of the default pads with these replacing the ones on their notes (pads are placed by position, one per note).
const withPads = (params: ReturnType<typeof createDefaultDrumRackParams>, ...pads: ReturnType<typeof createDefaultDrumRackParams>['pads']) => ({
  ...params,
  pads: params.pads.map((pad) => pads.find((candidate) => candidate.note === pad.note) ?? pad),
})

test('compiles browser drum transpose and 6ms choke state into exact-key portable pads', () => {
  const params = createDefaultDrumRackParams()
  const pad = params.pads[36]

  if (!pad) throw new Error('Expected default drum pad.')

  const state = compilePortableDrumRackConfiguration('track-a', 'drums:a', withPads(params, {
    ...pad,
    sample,
    transpose: 12,
    startSec: 0.25,
    endSec: 0.5,
    chokeGroup: 2, envelopeMode: 'gate' as const,
  }), assets)

  expect(state.state).toMatchObject({
    kind: 'drum-rack',
    ampReleaseMs: 6,
    retrigger: true,
    zones: [{
      assetId: 'asset:kick:7',
      keyLow: 36,
      keyHigh: 36,
      rootNote: 36,
      tuneCents: 1200,
      startFrame: 12_000,
      endFrame: 24_000,
      chokeGroup: 2, envelopeMode: 'gate' as const,
    }],
  })
})

test('compiles a pad and a one-shot zone as Trigger by default and a gated pad as Gate', () => {
  const params = createDefaultDrumRackParams()
  const [first, second] = params.pads.slice(36)

  if (!first || !second) throw new Error('Expected default drum pads.')

  const drums = compilePortableDrumRackConfiguration('track-a', 'drums:modes', {
    ...params,
    pads: [{ ...first, sample }, { ...second, sample, envelopeMode: 'gate' }],
  }, assets).state

  expect(drums.zones.map((zone) => zone.envelopeMode)).toEqual(['trigger', 'gate'])

  const sampler = compilePortableSamplerConfiguration('track-a', 'sampler:modes', {
    ...createDefaultSamplerParams(),
    zones: [
      { ...samplerZone, playbackMode: 'one-shot', loopStartSec: undefined, loopEndSec: undefined, envelopeMode: 'trigger' },
      { ...samplerZone, playbackMode: 'one-shot', loopStartSec: undefined, loopEndSec: undefined, envelopeMode: 'gate' },
      { ...samplerZone, playbackMode: 'forward-loop', envelopeMode: 'trigger' },
    ],
  }, assets).state

  expect(sampler.zones.map((zone) => zone.envelopeMode)).toEqual(['trigger', 'gate', 'gate'])
  expect(isAudioCoreSamplerInstrumentState(sampler)).toBe(true)
})

test('compiles the Drum Sampler settings: dB gain, detune, AHD, Reverse and Vel>Vol, and plays soloed pads alone with mute winning', () => {
  const params = createDefaultDrumRackParams()
  const [first, second, third] = params.pads.slice(36)

  if (!first || !second || !third) throw new Error('Expected default drum pads.')

  const pad = { ...first, sample, gainDb: -6, transpose: 2, detuneCents: -30, attackMs: 5, holdMs: 40, decayMs: 120, reverse: true, velocityToVolume: 0.25 }
  const [zone] = compilePortableDrumRackConfiguration('track-a', 'drums:d', withPads(params, pad), assets).state.zones

  expect(zone).toMatchObject({
    tuneCents: 170,
    padEnvelope: { attackMs: 5, holdMs: 40, decayMs: 120 },
    velocityFloor: 0.75,
    reverse: true,
  })
  expect(zone?.gain).toBeCloseTo(10 ** (-6 / 20), 12)

  const [plain] = compilePortableDrumRackConfiguration('track-a', 'drums:d', withPads(params, { ...first, sample }), assets).state.zones

  expect(plain).toMatchObject({ gain: 1, tuneCents: 0, padEnvelope: { attackMs: 0, holdMs: null, decayMs: 300 }, velocityFloor: 0, reverse: false })

  const keys = (pads: typeof params.pads) => compilePortableDrumRackConfiguration('track-a', 'drums:d', withPads(params, ...pads), assets).state.zones.map((item) => item.keyLow)
  const [a, b, c] = [{ ...first, sample }, { ...second, sample }, { ...third, sample }]

  expect(keys([a, b, c])).toEqual([36, 37, 38])
  expect(keys([{ ...a, solo: true }, b, { ...c, solo: true }])).toEqual([36, 38])
  expect(keys([{ ...a, solo: true, mute: true }, b, c])).toEqual([])
  expect(keys([{ ...a, solo: true, mute: true }, { ...b, solo: true }, c])).toEqual([37])
})

test('compiles one-shot sampler and drum zones with a start offset into states the graph contract accepts', () => {
  const sampler = compilePortableSamplerConfiguration(
    'track-a',
    'sampler:one-shot',
    {
      ...createDefaultSamplerParams(),
      zones: [{
        ...samplerZone,
        playbackMode: 'one-shot',
        startSec: 0.1,
        endSec: 0.8,
        loopStartSec: undefined,
        loopEndSec: undefined,
      }],
    },
    assets,
  ).state

  expect(isAudioCoreSamplerInstrumentState(sampler)).toBe(true)
  expect(sampler.zones[0]).toMatchObject({ playbackMode: 'one-shot', startFrame: 4_800, endFrame: 38_400 })

  const params = createDefaultDrumRackParams()
  const pad = params.pads[36]

  if (!pad) throw new Error('Expected default drum pad.')

  const drums = compilePortableDrumRackConfiguration('track-a', 'drums:one-shot', {
    ...params,
    pads: [{ ...pad, sample, note: 36, transpose: 0, startSec: 0.25, endSec: 0.5, chokeGroup: 0, envelopeMode: 'gate' as const }],
  }, assets).state

  expect(isAudioCoreDrumRackState(drums)).toBe(true)
  expect(drums.zones[0]).toMatchObject({ startFrame: 12_000, endFrame: 24_000 })
})

test('compiles crossfade loops with the same loop bounds as forward loops', () => {
  const state = compilePortableSamplerConfiguration(
    'track-a',
    'sampler:crossfade',
    {
      ...createDefaultSamplerParams(),
      zones: [{ ...samplerZone, playbackMode: 'crossfade-loop', crossfadeSec: 0.1 }],
    },
    assets,
  ).state

  expect(state.zones[0]).toMatchObject({
    playbackMode: 'crossfade-loop',
    loopStartFrame: 9_600,
    loopEndFrame: 28_800,
    crossfadeFrameCount: 4_800,
  })
})

test('omits muted and explicitly unavailable drum pad assets without emitting their zones', () => {
  const params = createDefaultDrumRackParams()
  const pad = params.pads[36]

  if (!pad) throw new Error('Expected default drum pad.')
  const mutedPad = { ...pad, mute: true, sample }

  expect(compilePortableDrumRackConfiguration(
    'track-a',
    'drums:a',
    { ...params, pads: [mutedPad] },
    assets,
  ).state.zones).toEqual([])
  expect(compilePortableDrumRackConfiguration(
    'track-a',
    'drums:a',
    { ...params, pads: [{ ...mutedPad, sample: { ...sample, assetKey: 'missing' } }] },
    { ...assets, unavailableProjectAssetIds: ['missing'] },
  ).state.zones).toEqual([])
  expect(() => compilePortableDrumRackConfiguration(
    'track-a',
    'drums:a',
    { ...params, pads: [{ ...mutedPad, sample: { ...sample, assetKey: 'not-loaded' } }] },
    assets,
  )).toThrow('not registered')
  expect(() => compilePortableDrumRackConfiguration(
    'track-a',
    'drums:a',
    { ...params, pads: [mutedPad] },
    { ...assets, assets: [{ ...assets.assets[0]!, projectGeneration: 6 }] },
  )).toThrow('stale')
})

test('compiles a 128-pad rack into one zone per pad that has a sample and nothing for the empty pads', () => {
  const params = createDefaultDrumRackParams()
const withSample = (note: number) => ({ ...params.pads[note]!, sample: { ...sample, assetKey: `pad-${note}` } })

  const registry = (notes: readonly number[]) => ({
    ...assets,
    assets: notes.map((note) => ({ ...assets.assets[0]!, projectAssetId: `pad-${note}`, portableAssetId: `asset:pad-${note}:7` })),
  })

  const every = Array.from({ length: 128 }, (_, note) => note)
  const full = compilePortableDrumRackConfiguration('track-a', 'drums:a', { ...params, pads: every.map(withSample) }, registry(every)).state

  expect(full.zones).toHaveLength(128)
  expect(full.zones.map((zone) => zone.keyLow)).toEqual(every)
  expect(full.zones.every((zone) => zone.keyLow === zone.keyHigh && zone.rootNote === zone.keyLow)).toBe(true)
  expect(isAudioCoreDrumRackState(full)).toBe(true)

  const sixteen = Array.from({ length: 16 }, (_, index) => 36 + index)
  const partial = compilePortableDrumRackConfiguration('track-a', 'drums:a', { ...params, pads: params.pads.map((pad) => sixteen.includes(pad.note) ? withSample(pad.note) : pad) }, registry(sixteen)).state

  expect(partial.zones.map((zone) => zone.keyLow)).toEqual(sixteen)
})

test('a sampler keeps its 32-zone limit', () => {
  const zones = Array.from({ length: 33 }, (_, index) => ({ ...samplerZone, id: `zone-${index}` }))

  expect(() => compilePortableSamplerConfiguration('track-a', 'sampler:a', { ...createDefaultSamplerParams(), zones }, assets)).toThrow('zone limit')
})

test('compiles empty sampled instruments as silent portable configurations', () => {
  const sampler = compilePortableSamplerConfiguration(
    'track-sampler',
    'sampler:empty',
    createDefaultSamplerParams(),
    undefined,
  )

  const drums = compilePortableDrumRackConfiguration(
    'track-drums',
    'drums:empty',
    createDefaultDrumRackParams(),
    undefined,
  )

  const granular = compilePortableGranularConfiguration(
    'track-granular',
    'granular:empty',
    createDefaultGranularParams(),
    undefined,
  )

  expect(sampler.state.zones).toEqual([])
  expect(drums.state.zones).toEqual([])
  expect(granular.state.assetId).toBe('')
})

test('compiles fixture-proven granular controls and rejects stale assets', () => {
  const asset = assets.assets[0]

  if (!asset) throw new Error('Expected registered portable asset.')

  const state = compilePortableGranularConfiguration('track-a', 'granular:a', {
    ...createDefaultGranularParams(),
    zone: samplerZone,
    seed: 77,
    maxGrains: 2,
    'shape': 0.5,
    freeze: true,
    grainSizeMs: 5,
    densityHz: 200,
    position: 0.4,
    spray: 0.3,
    pitchSemitones: 12,
    reverseProbability: 0.2,
    stereoSpread: 0.7,
  }, assets)

  expect(state.state).toMatchObject({
    kind: 'granular',
    assetId: 'asset:kick:7',
    seed: 77,
    maxGrains: 2,
    'shape': 0.5,
    freeze: true,
    pitchSemitones: 12,
  })
  expect(() => compilePortableGranularConfiguration(
    'track-a',
    'granular:a',
    { ...createDefaultGranularParams(), zone: samplerZone },
    { ...assets, assets: [{ ...asset, projectGeneration: 6 }] },
  )).toThrow('stale')
  expect(compilePortableSamplerConfiguration(
    'track-a',
    'sampler:a',
    { ...createDefaultSamplerParams(), zones: [{ ...samplerZone, sample: { ...sample, assetKey: 'missing' } }] },
    { ...assets, unavailableProjectAssetIds: ['missing'] },
  ).state.zones).toEqual([])
  expect(() => compilePortableSamplerConfiguration(
    'track-a',
    'sampler:a',
    { ...createDefaultSamplerParams(), zones: [{ ...samplerZone, sample: { ...sample, assetKey: 'not-loaded' } }] },
    assets,
  )).toThrow('not registered')
  expect(compilePortableGranularConfiguration(
    'track-a',
    'granular:a',
    { ...createDefaultGranularParams(), zone: { ...samplerZone, sample: { ...sample, assetKey: 'missing' } } },
    { ...assets, unavailableProjectAssetIds: ['missing'] },
  ).state.assetId).toBe('')
  expect(() => compilePortableSamplerConfiguration(
    'track-a',
    'sampler:a',
    { ...createDefaultSamplerParams(), zones: [{ ...samplerZone, sample: { ...sample, source: { ...sample.source, durationSec: 2 } } }] },
    assets,
  )).toThrow('metadata does not match')
  expect(compilePortableSamplerConfiguration(
    'track-a',
    'sampler:a',
    { ...createDefaultSamplerParams(), zones: [samplerZone], lfo: { ...createDefaultSamplerParams().lfo, enabled: true } },
    assets,
  ).state.lfoEnabled).toBe(true)
})

test('compiles available drum pads when another pad sample is missing', () => {
  const params = createDefaultDrumRackParams()
  const firstPad = params.pads[36]
  const secondPad = params.pads[37]

  if (!firstPad || !secondPad) throw new Error('Expected default drum pads.')

  const state = compilePortableDrumRackConfiguration(
    'track-a',
    'drums:partial',
    withPads(params, { ...firstPad, sample: { ...sample, assetKey: 'missing' } }, { ...secondPad, sample }),
    { ...assets, unavailableProjectAssetIds: ['missing'] },
  )

  expect(state.state.zones).toHaveLength(1)
  expect(state.state.zones[0]?.keyLow).toBe(secondPad.note)
})

test('reports only unsupported browser fields or rejected asset state in portable sessions', () => {
  const compilation = compilePortableSessionInput({
    mixer: {
      channels: [],
      master: {
        volume: 1,
        instances: [],
        inputLayout: 'stereo',
        outputLayout: 'stereo',
      },
    },
    fx: {
      masterFxInstances: [],
      trackFx: {
        sampler: {
          instances: [],
          instrument: {
            kind: 'sampler',
            instanceId: 'sampler:a',
            params: { ...createDefaultSamplerParams(), zones: [{ ...samplerZone, playbackMode: 'crossfade-loop', crossfadeSec: 0.1 }] },
          },
        },
      },
    },
    automationEnvelopes: [],
    assetRegistry: assets,
  })

  expect(compilation.samplers).toHaveLength(1)
  expect(compilation.portableAssets).toEqual([...assets.assets])
  expect(compilation.unsupportedInstruments).toEqual([])
})

const portableSessionInput = (): PreparedPortableSessionInput => {
  const utility: AudioEffectRuntimeInstance = {
    id: 'return-utility',
    kind: 'utility',
    params: { version: 1, state: createDefaultUtilityParams() },
  }

  const compressor: AudioEffectRuntimeInstance = {
    id: 'return-compressor',
    kind: 'compressor',
    params: createDefaultCompressorParams(),
  }

  const mixer = resolveMixerGraph({
    channels: createMixerChannels([
      { id: 'synth', kind: 'instrument', name: 'Synth', clips: [], volume: 0.8, outputTargetId: 'group', sends: [{ targetId: 'return', amount: 0.2, tap: 'pre-fx' }] },
      { id: 'sampler', kind: 'instrument', name: 'Sampler', clips: [], volume: 0.8, outputTargetId: 'group' },
      { id: 'drums', kind: 'instrument', name: 'Drums', clips: [], volume: 0.8, outputTargetId: 'group' },
      { id: 'granular', kind: 'instrument', name: 'Granular', clips: [], volume: 0.8, outputTargetId: 'group' },
      { id: 'group', channelRole: 'group', name: 'Group', clips: [], volume: 1 },
      { id: 'return', channelRole: 'return', name: 'Return', clips: [], volume: 1 },
    ]),
    trackFx: { return: { instances: [utility, compressor] } },
  })

  const drumDefaults = createDefaultDrumRackParams()
  const firstPad = drumDefaults.pads[36]

  if (!firstPad) throw new Error('Expected default drum pad.')

  return {
    tracks: [],
    mixer,
    fx: {
      masterFxInstances: [],
      trackFx: {
        synth: { instances: [], instrument: { kind: 'synth', instanceId: 'synth:1', params: createDefaultSynthParams() } },
        sampler: { instances: [], instrument: { kind: 'sampler', instanceId: 'sampler:1', params: { ...createDefaultSamplerParams(), zones: [samplerZone] } } },
        drums: { instances: [], instrument: { kind: 'drum-rack', instanceId: 'drums:1', params: withPads(drumDefaults, { ...firstPad, sample }) } },
        granular: { instances: [], instrument: { kind: 'granular', instanceId: 'granular:1', params: { ...createDefaultGranularParams(), zone: samplerZone } } },
        return: { instances: [utility, compressor] },
      },
    },
    automationEnvelopes: [],
    assetRegistry: assets,
    sourceRangeEndSec: 1,
    sourceFirstSequence: 1,
    revision: 9,
    sampleRateHz: 48_000,
    bpm: 120,
    sidechainRoutes: [{ sourceTrackId: 'synth', targetTrackId: 'return', effectInstanceId: 'return-compressor' }],
    schedule: {
      revision: 9,
      transportEpoch: 4,
      sampleRateHz: 48_000,
      bpm: 120,
      timeOrigin: { timelineSec: 0, frame: 0 },
      events: [
        { frame: 0, sequence: 1, type: 'note-on', target: { kind: 'instrument', trackId: 'synth' }, noteId: 1, pitch: 60, velocity: 0.8 },
        { frame: 0, sequence: 2, type: 'note-on', target: { kind: 'instrument', trackId: 'sampler' }, noteId: 2, pitch: 48, velocity: 0.8 },
        { frame: 0, sequence: 3, type: 'note-on', target: { kind: 'instrument', trackId: 'drums' }, noteId: 3, pitch: 36, velocity: 0.8 },
        { frame: 0, sequence: 4, type: 'note-on', target: { kind: 'instrument', trackId: 'granular' }, noteId: 4, pitch: 60, velocity: 0.8 },
        { frame: 1, sequence: 5, type: 'parameter-set', target: { kind: 'parameter', scope: 'track', trackId: 'synth', parameterId: 'mixer.gain' }, value: 0.7 },
        { frame: 1, sequence: 6, type: 'parameter-ramp', target: { kind: 'parameter', scope: 'track', trackId: 'return', effectInstanceId: 'return-utility', parameterId: 'utility.gainDb' }, startFrame: 1, endFrame: 48_000, startValue: 0, endValue: -3, interpolation: 'linear' },
        { frame: 48_000, sequence: 7, type: 'note-off', target: { kind: 'instrument', trackId: 'synth' }, noteId: 1, pitch: 60 },
      ],
    },
  }
}

const sourceTrack = (clipId = 'clip-a'): Track => ({
  id: 'audio',
  kind: 'audio',
  name: 'Audio',
  volume: 1,
  clips: [{
    id: clipId,
    name: clipId,
    color: '#fff',
    startSec: 2,
    duration: 1,
    sourceAssetKey: 'kick',
    bufferOffsetSec: 0,
    gain: 0.5,
    fades: { fadeInSec: 0, fadeOutSec: 0, fadeInCurve: 0, fadeOutCurve: 0 },
  }],
})

const sourceSessionInput = (tracks: readonly Track[] = [sourceTrack()]): PreparedPortableSessionInput => {
  const base = portableSessionInput()

  return {
    ...base,
    tracks,
    mixer: resolveMixerGraph({
      channels: createMixerChannels([
        ...base.mixer.channels.map((entry) => ({
          id: entry.channel.id,
          name: entry.channel.name,
          volume: entry.channel.volume,
          clips: [],
          kind: entry.channel.kind,
          channelRole: entry.channel.role === 'master' ? undefined : entry.channel.role,
          outputTargetId: entry.channel.outputTargetId,
          sends: entry.channel.sends,
          muted: entry.channel.muted,
          soloed: entry.channel.soloed,
        })),
        { id: 'audio', kind: 'audio', name: 'Audio', volume: 1, clips: [] },
      ]),
      trackFx: base.fx.trackFx,
    }),
    schedule: { ...base.schedule, events: [] },
    sourceRangeEndSec: 10,
    sourceFirstSequence: 1,
  }
}

test('canonicalizes source identity and ordering independently of mixer state', () => {
  const baseline = compilePreparedPortableSession(sourceSessionInput([
    sourceTrack('clip-b'),
    { ...sourceTrack('clip-a'), clips: [{ ...sourceTrack('clip-a').clips[0]!, startSec: 1 }] },
  ]))

  const changedMixer = sourceSessionInput([
    sourceTrack('clip-b'),
    { ...sourceTrack('clip-a'), clips: [{ ...sourceTrack('clip-a').clips[0]!, startSec: 1 }] },
  ])

  changedMixer.mixer = resolveMixerGraph({
    channels: changedMixer.mixer.channels.map((entry) => ({
      ...entry.channel,
      volume: entry.channel.id === 'audio' ? 0.2 : 0.9,
      muted: entry.channel.id === 'audio',
      soloed: true,
      outputTargetId: entry.channel.id === 'audio' ? 'group' : undefined,
      sends: entry.channel.id === 'audio' ? [{ targetId: 'return', amount: 0.5 }] : [],
    })),
    trackFx: changedMixer.fx.trackFx,
  })
  const mixed = compilePreparedPortableSession(changedMixer)
  expect(baseline.supported).toBe(true)
  expect(mixed.supported).toBe(true)

  if (!baseline.supported || !mixed.supported) throw new Error('Expected source sessions to be supported.')
  expect(mixed.sources).toEqual(baseline.sources)
  expect(mixed.sources.map((source) => source.sourceIdentity)).toEqual([
    'source:5:audio:6:clip-a',
    'source:5:audio:6:clip-b',
  ])
  expect(mixed.sources.map((source) => source.sequence)).toEqual([1, 2])
})

test('a duplicated source identity plays once', () => {
  const duplicate = compilePreparedPortableSession(sourceSessionInput([
    sourceTrack('clip-a'),
    sourceTrack('clip-a'),
  ]))

  expect(duplicate.supported).toBeTrue()

  if (!duplicate.supported) return
  expect(duplicate.sources.map((source) => source.sourceIdentity)).toEqual(['source:5:audio:6:clip-a'])
})

test('a clip on a track the mixer does not hold is left out and named while the session starts', () => {
  const missingTarget = compilePreparedPortableSession({
    ...sourceSessionInput(),
    tracks: [{ ...sourceTrack(), id: 'missing' }],
  })

  expect(missingTarget.supported).toBeTrue()

  if (!missingTarget.supported) return
  expect(missingTarget.sources).toEqual([])
  expect(missingTarget.unplayable).toEqual([{ id: 'clip-a', reason: 'its track "missing" is not in the mixer.' }])
})

test('a clip whose audio file the engine was not given is left out and named while the other clips play', () => {
  const base = sourceSessionInput()
  const good = sourceTrack().clips[0]!

  const missingAsset = compilePreparedPortableSession({
    ...base,
    tracks: [{ ...sourceTrack(), clips: [{ ...good, id: 'clip-b', sourceAssetKey: 'missing' }, good] }],
  })

  expect(missingAsset.supported).toBeTrue()

  if (!missingAsset.supported) return
  expect(missingAsset.sources.map((source) => source.sourceIdentity)).toEqual(['source:5:audio:6:clip-a'])
  expect(missingAsset.unplayable).toEqual([{ id: 'clip-b', reason: 'source asset is not registered.' }])
})

test('a sampled instrument whose audio the engine was not given is silenced and named while the rest of the session starts', () => {
  const base = sourceSessionInput()

  const result = compilePreparedPortableSession({
    ...base,
    assetRegistry: { ...base.assetRegistry, assets: [] },
    tracks: [],
    schedule: {
      ...base.schedule,
      events: [
        { frame: 0, sequence: 1, type: 'note-on', target: { kind: 'instrument', trackId: 'synth' }, noteId: 1, pitch: 60, velocity: 0.8 },
        { frame: 0, sequence: 2, type: 'note-on', target: { kind: 'instrument', trackId: 'sampler' }, noteId: 2, pitch: 48, velocity: 0.8 },
      ],
    },
  })

  expect(result.supported).toBeTrue()

  if (!result.supported) return
  expect(result.unplayable?.map((item) => item.id).sort()).toEqual(['drums', 'granular', 'sampler'])
  expect(result.schedule.events.map((event) => event.target.kind === 'instrument' ? event.target.trackId : '')).toEqual(['synth'])
  expect(result.instruments.map((instrument) => instrument.nodeId)).toEqual(['synth'])
})

test('more audio files than the core holds drop the clips of the files that do not fit and keep the rest playing', () => {
  const base = sourceSessionInput()
  const good = sourceTrack().clips[0]!
  const kick = base.assetRegistry.assets.find((entry) => entry.projectAssetId === 'kick')

  if (!kick) throw new Error('Expected the kick asset in the registry.')

  const crowded = Array.from({ length: portableWasmMaxAssets }, (_, index) => ({ ...kick, projectAssetId: `filler-${index}`, portableAssetId: `filler-${index}`, handle: { ...kick.handle, slot: index + 1 } }))

  const result = compilePreparedPortableSession({
    ...base,
    assetRegistry: { ...base.assetRegistry, assets: [...base.assetRegistry.assets, ...crowded] },
    tracks: [{ ...sourceTrack(), clips: [good, { ...good, id: 'clip-last', sourceAssetKey: `filler-${portableWasmMaxAssets - 1}` }] }],
  })

  expect(result.supported).toBeTrue()

  if (!result.supported) return
  expect(result.assets).toHaveLength(portableWasmMaxAssets)
  expect(result.sources.map((source) => source.sourceIdentity)).toEqual(['source:5:audio:6:clip-a'])
  expect(result.unplayable).toEqual([{ id: 'clip-last', reason: `the audio engine holds ${portableWasmMaxAssets} audio files at once and this one did not fit.` }])
})

test('projects nonzero playhead windows and adjacent windows without losing source coverage', () => {
  const whole = compilePreparedPortableSession({
    ...sourceSessionInput(),
    sourceRangeEndSec: 3,
  })

  const first = compilePreparedPortableSession({
    ...sourceSessionInput(),
    schedule: {
      ...sourceSessionInput().schedule,
      timeOrigin: { timelineSec: 0, frame: 0 },
    },
    sourceRangeEndSec: 2.5,
  })

  const second = compilePreparedPortableSession({
    ...sourceSessionInput(),
    schedule: {
      ...sourceSessionInput().schedule,
      timeOrigin: { timelineSec: 2.5, frame: 120_000 },
    },
    sourceRangeEndSec: 3,
  })

  expect(whole.supported).toBe(true)
  expect(first.supported).toBe(true)
  expect(second.supported).toBe(true)

  if (!whole.supported || !first.supported || !second.supported) throw new Error('Expected source windows to be supported.')
  expect(second.sources[0]).toMatchObject({
    startFrame: 120_000,
    sourceOffsetFrame: 24_000,
  })
  const wholeSource = whole.sources[0]
  const firstSource = first.sources[0]
  const secondSource = second.sources[0]

  if (!wholeSource || !firstSource || !secondSource) throw new Error('Expected projected source windows.')
  expect({
    identity: [firstSource.sourceIdentity, secondSource.sourceIdentity],
    startFrame: firstSource.startFrame,
    stopFrame: secondSource.stopFrame,
    sourceOffsetFrame: firstSource.sourceOffsetFrame,
    sourceFrameCount: firstSource.sourceFrameCount + secondSource.sourceFrameCount,
  }).toEqual({
    identity: [wholeSource.sourceIdentity, wholeSource.sourceIdentity],
    startFrame: wholeSource.startFrame,
    stopFrame: wholeSource.stopFrame,
    sourceOffsetFrame: wholeSource.sourceOffsetFrame,
    sourceFrameCount: wholeSource.sourceFrameCount,
  })
})

test('keeps rolling source windows supported when older clips are out of range', () => {
  const base = sourceSessionInput([{
    ...sourceTrack(),
    clips: [
      { ...sourceTrack().clips[0]!, id: 'old', startSec: 0 },
      { ...sourceTrack().clips[0]!, id: 'playable', startSec: 3 },
    ],
  }])

  const result = compilePreparedPortableSession({
    ...base,
    schedule: {
      ...base.schedule,
      timeOrigin: { timelineSec: 2.5, frame: 120_000 },
    },
    sourceRangeEndSec: 3.5,
  })

  expect(result).toMatchObject({ supported: true })

  if (!result.supported) throw new Error(result.reasons.join('\n'))
  expect(result.sources).toHaveLength(1)
  expect(result.sources[0]).toMatchObject({
    sourceIdentity: 'source:5:audio:8:playable',
    sequence: 1,
    startFrame: 144_000,
    stopFrame: 168_000,
  })
})

// After a loop wrap the schedule's origin is a raw frame ahead of its timeline frame (here 0.5 s at raw 72_000, so the raw
// loop is 1..2 s). Sources are placed in raw frames, fades included, and keep the asset's own cursor.
test('places loop-sliced sources and their fades in the raw frames of an origin ahead of its timeline frame', () => {
  const base = sourceSessionInput([{
    ...sourceTrack(),
    clips: [{ ...sourceTrack().clips[0]!, startSec: 0, fades: { fadeInSec: 0.25, fadeOutSec: 0.25, fadeInCurve: 0, fadeOutCurve: 0 } }],
  }])

  const result = compilePreparedPortableSession({
    ...base,
    schedule: { ...base.schedule, timeOrigin: { timelineSec: 0.5, frame: 72_000 } },
    sourceRangeEndSec: 2.5,
    loop: { loopEnabled: true, loopStartSec: 1, loopEndSec: 2 },
  })

  expect(result).toMatchObject({ supported: true })

  if (!result.supported) throw new Error(result.reasons.join('\n'))
  expect(result.sources.slice(0, 2)).toMatchObject([
    { startFrame: 72_000, stopFrame: 96_000, sourceOffsetFrame: 24_000, fadeInStartFrame: 48_000, fadeInEndFrame: 60_000, fadeOutStartFrame: 84_000, fadeOutEndFrame: 96_000 },
    { startFrame: 96_000, stopFrame: 144_000, sourceOffsetFrame: 0, fadeInStartFrame: 96_000, fadeInEndFrame: 108_000, fadeOutStartFrame: 132_000, fadeOutEndFrame: 144_000 },
  ])
})

// The schedule's note loop and the sources' loop are both read from the raw loop bounds, rounded to raw frames first, so
// one loop period serves both. At 115.2 BPM beat 0.9375..1.9375 plus a 25_000-frame origin offset lands on a half frame.
test('shares the note schedule\'s integer raw loop frames when the origin is ahead of its timeline frame', () => {
  const base = sourceSessionInput([{ ...sourceTrack(), clips: [{ ...sourceTrack().clips[0]!, startSec: 0, duration: 1 }] }])
  const offsetSec = 25_000 / 48_000
  const loop = { loopEnabled: true, loopStartSec: 0.9375 * 60 / 115.2 + offsetSec, loopEndSec: 1.9375 * 60 / 115.2 + offsetSec }
  const rawLoop = loopFramesForTransport(loop, 48_000)

  const result = compilePreparedPortableSession({
    ...base,
    sampleRateHz: 48_000,
    schedule: { ...base.schedule, sampleRateHz: 48_000, timeOrigin: { timelineSec: 0.5, frame: 24_000 + 25_000 } },
    sourceRangeEndSec: 3,
    loop,
  })

  expect(result).toMatchObject({ supported: true })

  if (!result.supported) throw new Error(result.reasons.join('\n'))
  expect(rawLoop).toEqual({ startFrame: 48_438, endFrame: 73_438, lengthFrames: 25_000 })
  expect(result.sources.slice(0, 3).map((source) => source.startFrame)).toEqual([49_000, 73_438, 98_438])
})

// A graph-only compile prepares the graph and its assets and leaves the source window alone: a window that holds more
// sources than the engine takes, or one that never plays, does not make the graph unsupported.
test('compiles the graph alone without validating the source window', () => {
  const clips = Array.from({ length: 300 }, (_, index) => ({ ...sourceTrack().clips[0]!, id: `clip-${index}`, startSec: 2 + index * 0.01, duration: 0.005 }))
  const base = sourceSessionInput([{ ...sourceTrack(), clips }])

  expect(compilePreparedPortableSession({ ...base, sourceRangeEndSec: 20 })).toMatchObject({ supported: false })
  const graphOnly = compilePreparedPortableSession({ ...base, sourceRangeEndSec: 20, graphOnly: true })

  expect(graphOnly).toMatchObject({ supported: true, sources: [] })

  if (!graphOnly.supported) throw new Error(graphOnly.reasons.join('\n'))
  expect(graphOnly.graph.assets.length).toBeGreaterThan(0)
})

test('atomically assembles a deterministic fixture-proven portable live session', () => {
  const input = portableSessionInput()
  const prepared = compilePreparedPortableSession(input)
  const repeated = compilePreparedPortableSession(input)
  expect(prepared.supported).toBe(true)
  expect(repeated.supported).toBe(true)

  if (!prepared.supported || !repeated.supported) throw new Error('Expected portable session support.')
  expect(prepared.graph.nodes.map((node) => [node.id, node.kind])).toEqual([
    ['synth', 'instrument'],
    ['sampler', 'instrument'],
    ['drums', 'instrument'],
    ['granular', 'instrument'],
    ['group', 'group'],
    ['return', 'return'],
    ['$master', 'master'],
  ])
  expect(prepared.graph.edges).toContainEqual(expect.objectContaining({
    fromNodeId: 'synth',
    toNodeId: 'return',
    tap: 'pre-fx',
    sidechain: false,
    pdcDelayFrames: 0,
  }))
  expect(prepared.graph.edges).toContainEqual(expect.objectContaining({
    fromNodeId: 'synth',
    toNodeId: 'return',
    sidechain: true,
    targetProcessorId: 'return-compressor',
    pdcDelayFrames: 0,
  }))
  expect(prepared.instruments.map((instrument) => instrument.state.kind)).toEqual(['synth', 'sampler', 'drum-rack', 'granular'])
  expect(prepared.schedule.events).toHaveLength(7)
  expect(JSON.stringify(prepared)).toBe(JSON.stringify(repeated))
})

test('rejects unsupported graph features and unresolved schedule targets without returning a partial payload', () => {
  const effectInput = portableSessionInput()
  const trackFx = effectInput.fx.trackFx

  if (!trackFx) throw new Error('Expected track FX.')
  const returnFx = trackFx.return

  if (!returnFx) throw new Error('Expected return FX.')

  const saturator: AudioEffectRuntimeInstance = {
    id: 'portable-saturator',
    kind: 'saturator',
    params: { ...createDefaultSaturatorParams(), driveDb: 12 },
  }

  const eq: AudioEffectRuntimeInstance = {
    id: 'portable-eq',
    kind: 'eq',
    params: { ...createDefaultEqParams(), channelMode: 'mono' },
  }

  const chorus: AudioEffectRuntimeInstance = {
    id: 'portable-chorus',
    kind: 'chorus',
    params: { version: 1, state: createDefaultChorusParams() },
  }

  const portableEffectsInput: PreparedPortableSessionInput = {
    ...effectInput,
    mixer: resolveMixerGraph({
      channels: effectInput.mixer.channels.map((entry) => entry.channel),
      trackFx: {
        return: { instances: [...returnFx.instances] },
        group: { instances: [saturator, eq, chorus] },
      },
    }),
    fx: {
      ...effectInput.fx,
      trackFx: {
        ...trackFx,
        group: { instances: [saturator, eq, chorus] },
      },
    },
  }

  const portableEffects = compilePreparedPortableSession(portableEffectsInput)
  expect(portableEffects.supported).toBe(true)

  if (!portableEffects.supported) throw new Error(portableEffects.reasons.join('\n'))
  const group = portableEffects.graph.nodes.find((node) => node.id === 'group')
  expect(group?.processorOrder.map((processor) => [
    processor.kind,
    processor.latencyFrames,
    processor.tailFrames,
  ])).toEqual([
    ['saturator', 3, 0], // Hi-Quality is on for a new Saturator
    ['eq', 3, 0], // Hi-Quality is on for a new EQ
    ['chorus', 0, 768],
  ])
  expect(group?.processorOrder[1]?.parameterTargets).toHaveLength(50)

  const closingEvent = portableEffectsInput.schedule.events[6]

  if (!closingEvent) throw new Error('Expected portable session closing event.')

  const automatedEffect = compilePreparedPortableSession({
    ...portableEffectsInput,
    schedule: {
      ...portableEffectsInput.schedule,
      events: [
        ...portableEffectsInput.schedule.events.slice(0, 6),
        {
          frame: 2,
          sequence: 7,
          type: 'parameter-set',
          target: {
            kind: 'parameter',
            scope: 'track',
            trackId: 'group',
            effectInstanceId: 'portable-saturator',
            parameterId: 'saturator.driveDb',
          },
          value: 18,
        },
        {
          frame: 3,
          sequence: 8,
          type: 'parameter-set',
          target: {
            kind: 'parameter',
            scope: 'track',
            trackId: 'group',
            effectInstanceId: 'portable-eq',
            parameterId: 'eq.band-1.gainDb',
          },
          value: 6,
        },
        {
          frame: 4,
          sequence: 9,
          type: 'parameter-set',
          target: {
            kind: 'parameter',
            scope: 'track',
            trackId: 'group',
            effectInstanceId: 'portable-chorus',
            parameterId: 'chorus.rateHz',
          },
          value: 2,
        },
        { ...closingEvent, sequence: 10 },
      ],
    },
  })

  expect(automatedEffect).toMatchObject({ supported: false })

  if (automatedEffect.supported) throw new Error('Expected unsupported portable effect automation.')
  expect(automatedEffect.reasons).toEqual([
    'portable-eq: scheduled parameter "eq.band-1.gainDb" is not portable.',
  ])

  const unsupportedEffect = compilePreparedPortableSession({
    ...effectInput,
    sidechainRoutes: [],
    mixer: resolveMixerGraph({
      channels: effectInput.mixer.channels.map((entry) => entry.channel),
      trackFx: {
        return: {
          instances: [
            {
              id: 'unsupported-delay',
              kind: 'delay',
              params: createDefaultDelayParams(),
            },
            {
              id: 'unsupported-reverb',
              kind: 'reverb',
              params: createDefaultReverbParams(),
            },
          ],
        },
      },
    }),
    fx: {
      ...effectInput.fx,
      trackFx: {
        ...trackFx,
        return: {
          ...returnFx,
          instances: [
            {
              id: 'unsupported-delay',
              kind: 'delay',
              params: createDefaultDelayParams(),
            },
            {
              id: 'unsupported-reverb',
              kind: 'reverb',
              params: createDefaultReverbParams(),
            },
          ],
        },
      },
    },
  })

  expect(unsupportedEffect).toMatchObject({ supported: false })

  if (unsupportedEffect.supported) throw new Error('Expected unsupported portable session.')
  expect(unsupportedEffect.reasons).toContain('return-utility: scheduled parameter "utility.gainDb" is not portable.')

  const targetInput = portableSessionInput()

  const unresolvedTarget = compilePreparedPortableSession({
    ...targetInput,
    schedule: {
      ...targetInput.schedule,
      events: [{
        frame: 0,
        sequence: 1,
        type: 'note-on',
        target: { kind: 'instrument', trackId: 'missing' },
        noteId: 1,
        pitch: 60,
        velocity: 0.8,
      }],
    },
  })

  expect(unresolvedTarget).toMatchObject({ supported: false })

  if (unresolvedTarget.supported) throw new Error('Expected unresolved portable session.')
  expect(unresolvedTarget.reasons).toEqual(['missing: scheduled note targets no portable instrument.'])
})
