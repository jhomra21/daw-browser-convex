import { clamp } from './numeric'
import { synthResonanceForOldQ } from './synth-filter'
import { isJsonBoolean, isJsonNumber, isJsonObject, type JsonObject, type JsonValue } from './json-value'

export const SYNTH_STATE_VERSION = 4

export const SYNTH_PARAMETER_LIMITS = {
  envelopeSeconds: { min: 0, max: 60 },
  sustain: { min: 0, max: 1 },
  oscillatorOctave: { min: -3, max: 3 },
  oscillatorSemitone: { min: -12, max: 12 },
  oscillatorDetuneCents: { min: -100, max: 100 },
  oscillatorLevel: { min: 0, max: 1 },
  oscillatorMorph: { min: 0, max: 1 }, // 0 is the classic wave
  filterFrequencyHz: { min: 20, max: 20_000 },
  filterResonance: { min: 0, max: 1 },
  filterHighpassHz: { min: 20, max: 20_000 }, // 20 Hz is off
  filterKeyTracking: { min: 0, max: 1 },
  filterEnvelopeAmountOctaves: { min: -6, max: 6 },
  lfoFrequencyHz: { min: 0.01, max: 100 },
  lfoPitchCents: { min: -1200, max: 1200 },
  lfoFilterOctaves: { min: -6, max: 6 },
  lfoAmp: { min: 0, max: 1 },
  lfoPan: { min: 0, max: 1 },
  noiseLevel: { min: 0, max: 1 },
  gain: { min: 0, max: 1.5 },
  pan: { min: -1, max: 1 },
  polyphony: { min: 1, max: 32 }, // the audio core holds 32 voices per instrument
}

export type SynthWave = 'sine' | 'square' | 'sawtooth' | 'triangle'

export type SynthFilterMode = 'lowpass' | 'highpass' | 'bandpass' | 'notch'

export type SynthFilterSlope = 12 | 24

export type SynthOscillatorParams = {
  enabled: boolean
  wave: SynthWave
  octave: number
  semitone: number
  detuneCents: number
  level: number
  morph: number
}

export type SynthEnvelopeParams = {
  attackSec: number
  decaySec: number
  sustain: number
  releaseSec: number
}

export type SynthFilterParams = {
  enabled: boolean
  mode: SynthFilterMode
  slope: SynthFilterSlope
  frequencyHz: number
  resonance: number
  highpassHz: number
  keyTracking: number
  envelopeAmountOctaves: number
  envelope: SynthEnvelopeParams
}

export type SynthLfoParams = {
  enabled: boolean
  wave: SynthWave
  frequencyHz: number
  pitchCents: number
  filterOctaves: number
  amp: number
  pan: number
}

export type SynthNoiseParams = {
  enabled: boolean
  level: number
}

export type SynthParams = {
  version: typeof SYNTH_STATE_VERSION
  oscillators: [SynthOscillatorParams, SynthOscillatorParams]
  ampEnvelope: SynthEnvelopeParams
  filter: SynthFilterParams
  lfo: SynthLfoParams
  noise: SynthNoiseParams
  gain: number
  pan: number
  polyphony: number
  retrigger: boolean
  hiQuality: boolean // renders the oscillators at twice the sample rate
}

export type SynthParamsInput = JsonValue

export type SynthParamsUpdate = {
  oscillators?: readonly [
    Partial<SynthOscillatorParams>?,
    Partial<SynthOscillatorParams>?,
  ]
  ampEnvelope?: Partial<SynthEnvelopeParams>
  filter?: Partial<Omit<SynthFilterParams, 'envelope'>> & { envelope?: Partial<SynthEnvelopeParams> }
  lfo?: Partial<SynthLfoParams>
  noise?: Partial<SynthNoiseParams>
  gain?: number
  pan?: number
  polyphony?: number
  retrigger?: boolean
  hiQuality?: boolean
}

type LegacySynthParams = {
  wave1?: SynthWave
  wave2?: SynthWave
  gain?: number
  attackMs?: number
  releaseMs?: number
}

const finiteNumber = (value: JsonValue | undefined) => (
  isJsonNumber(value) && Number.isFinite(value) ? value : undefined
)

const integer = (value: JsonValue | undefined, fallback: number, min: number, max: number) => {
  const number = finiteNumber(value)

  return number === undefined ? fallback : clamp(Math.round(number), min, max)
}

const number = (value: JsonValue | undefined, fallback: number, min: number, max: number) => {
  const input = finiteNumber(value)

  return input === undefined ? fallback : clamp(input, min, max)
}

const isFiniteNumber = (value: JsonValue | undefined): value is number => (
  isJsonNumber(value) && Number.isFinite(value)
)

export const isSynthWave = (value: JsonValue): value is SynthWave => (
  value === 'sine' || value === 'square' || value === 'sawtooth' || value === 'triangle'
)

export const isSynthFilterMode = (value: JsonValue): value is SynthFilterMode => (
  value === 'lowpass' || value === 'highpass' || value === 'bandpass' || value === 'notch'
)

export const createDefaultSynthParams = (): SynthParams => ({
  version: SYNTH_STATE_VERSION,
  oscillators: [
    { enabled: true, wave: 'sawtooth', octave: 0, semitone: 0, detuneCents: -7, level: 0.7, morph: 0 },
    { enabled: true, wave: 'sawtooth', octave: 0, semitone: 0, detuneCents: 7, level: 0.45, morph: 0 },
  ],
  ampEnvelope: { attackSec: 0.005, decaySec: 0.1, sustain: 0.8, releaseSec: 0.12 },
  filter: {
    enabled: true,
    mode: 'lowpass',
    slope: 12,
    frequencyHz: 12000,
    resonance: 0,
    highpassHz: 20,
    keyTracking: 0,
    envelopeAmountOctaves: 0,
    envelope: { attackSec: 0.005, decaySec: 0.15, sustain: 0, releaseSec: 0.15 },
  },
  lfo: { enabled: false, wave: 'sine', frequencyHz: 5, pitchCents: 0, filterOctaves: 0, amp: 0, pan: 0 },
  noise: { enabled: false, level: 0.25 },
  gain: 0.8,
  pan: 0,
  polyphony: 16,
  retrigger: true,
  hiQuality: true,
})

const normalizeEnvelope = (input: JsonValue | undefined, defaults: SynthEnvelopeParams): SynthEnvelopeParams => {
  const value = isJsonObject(input) ? input : {}

  return {
    attackSec: number(value.attackSec, defaults.attackSec, SYNTH_PARAMETER_LIMITS.envelopeSeconds.min, SYNTH_PARAMETER_LIMITS.envelopeSeconds.max),
    decaySec: number(value.decaySec, defaults.decaySec, SYNTH_PARAMETER_LIMITS.envelopeSeconds.min, SYNTH_PARAMETER_LIMITS.envelopeSeconds.max),
    sustain: number(value.sustain, defaults.sustain, SYNTH_PARAMETER_LIMITS.sustain.min, SYNTH_PARAMETER_LIMITS.sustain.max),
    releaseSec: number(value.releaseSec, defaults.releaseSec, SYNTH_PARAMETER_LIMITS.envelopeSeconds.min, SYNTH_PARAMETER_LIMITS.envelopeSeconds.max),
  }
}

const normalizeOscillator = (input: JsonValue | undefined, defaults: SynthOscillatorParams): SynthOscillatorParams => {
  const value = isJsonObject(input) ? input : {}

  return {
    enabled: isJsonBoolean(value.enabled) ? value.enabled : defaults.enabled,
    wave: isSynthWave(value.wave) ? value.wave : defaults.wave,
    octave: integer(value.octave, defaults.octave, SYNTH_PARAMETER_LIMITS.oscillatorOctave.min, SYNTH_PARAMETER_LIMITS.oscillatorOctave.max),
    semitone: integer(value.semitone, defaults.semitone, SYNTH_PARAMETER_LIMITS.oscillatorSemitone.min, SYNTH_PARAMETER_LIMITS.oscillatorSemitone.max),
    detuneCents: number(value.detuneCents, defaults.detuneCents, SYNTH_PARAMETER_LIMITS.oscillatorDetuneCents.min, SYNTH_PARAMETER_LIMITS.oscillatorDetuneCents.max),
    level: number(value.level, defaults.level, SYNTH_PARAMETER_LIMITS.oscillatorLevel.min, SYNTH_PARAMETER_LIMITS.oscillatorLevel.max),
    morph: number(value.morph, defaults.morph, SYNTH_PARAMETER_LIMITS.oscillatorMorph.min, SYNTH_PARAMETER_LIMITS.oscillatorMorph.max),
  }
}

const normalizeV2SynthParams = (input: JsonObject): SynthParams => {
  const defaults = createDefaultSynthParams()
  const oscillators = Array.isArray(input.oscillators) ? input.oscillators : []
  const filterInput = isJsonObject(input.filter) ? input.filter : {}
  const lfoInput = isJsonObject(input.lfo) ? input.lfo : {}
  const noiseInput = isJsonObject(input.noise) ? input.noise : {}

  return {
    version: SYNTH_STATE_VERSION,
    oscillators: [
      normalizeOscillator(oscillators[0], defaults.oscillators[0]),
      normalizeOscillator(oscillators[1], defaults.oscillators[1]),
    ],
    ampEnvelope: normalizeEnvelope(input.ampEnvelope, defaults.ampEnvelope),
    filter: {
      enabled: isJsonBoolean(filterInput.enabled) ? filterInput.enabled : defaults.filter.enabled,
      mode: isSynthFilterMode(filterInput.mode) ? filterInput.mode : defaults.filter.mode,
      slope: filterInput.slope === 24 ? 24 : 12,
      frequencyHz: number(filterInput.frequencyHz, defaults.filter.frequencyHz, SYNTH_PARAMETER_LIMITS.filterFrequencyHz.min, SYNTH_PARAMETER_LIMITS.filterFrequencyHz.max),
      resonance: number(filterInput.resonance, defaults.filter.resonance, SYNTH_PARAMETER_LIMITS.filterResonance.min, SYNTH_PARAMETER_LIMITS.filterResonance.max),
      highpassHz: number(filterInput.highpassHz, defaults.filter.highpassHz, SYNTH_PARAMETER_LIMITS.filterHighpassHz.min, SYNTH_PARAMETER_LIMITS.filterHighpassHz.max),
      keyTracking: number(filterInput.keyTracking, defaults.filter.keyTracking, SYNTH_PARAMETER_LIMITS.filterKeyTracking.min, SYNTH_PARAMETER_LIMITS.filterKeyTracking.max),
      envelopeAmountOctaves: number(filterInput.envelopeAmountOctaves, defaults.filter.envelopeAmountOctaves, SYNTH_PARAMETER_LIMITS.filterEnvelopeAmountOctaves.min, SYNTH_PARAMETER_LIMITS.filterEnvelopeAmountOctaves.max),
      envelope: normalizeEnvelope(filterInput.envelope, defaults.filter.envelope),
    },
    lfo: {
      enabled: isJsonBoolean(lfoInput.enabled) ? lfoInput.enabled : defaults.lfo.enabled,
      wave: isSynthWave(lfoInput.wave) ? lfoInput.wave : defaults.lfo.wave,
      frequencyHz: number(lfoInput.frequencyHz, defaults.lfo.frequencyHz, SYNTH_PARAMETER_LIMITS.lfoFrequencyHz.min, SYNTH_PARAMETER_LIMITS.lfoFrequencyHz.max),
      pitchCents: number(lfoInput.pitchCents, defaults.lfo.pitchCents, SYNTH_PARAMETER_LIMITS.lfoPitchCents.min, SYNTH_PARAMETER_LIMITS.lfoPitchCents.max),
      filterOctaves: number(lfoInput.filterOctaves, defaults.lfo.filterOctaves, SYNTH_PARAMETER_LIMITS.lfoFilterOctaves.min, SYNTH_PARAMETER_LIMITS.lfoFilterOctaves.max),
      amp: number(lfoInput.amp, defaults.lfo.amp, SYNTH_PARAMETER_LIMITS.lfoAmp.min, SYNTH_PARAMETER_LIMITS.lfoAmp.max),
      pan: number(lfoInput.pan, defaults.lfo.pan, SYNTH_PARAMETER_LIMITS.lfoPan.min, SYNTH_PARAMETER_LIMITS.lfoPan.max),
    },
    noise: {
      enabled: isJsonBoolean(noiseInput.enabled) ? noiseInput.enabled : defaults.noise.enabled,
      level: number(noiseInput.level, defaults.noise.level, SYNTH_PARAMETER_LIMITS.noiseLevel.min, SYNTH_PARAMETER_LIMITS.noiseLevel.max),
    },
    gain: number(input.gain, defaults.gain, SYNTH_PARAMETER_LIMITS.gain.min, SYNTH_PARAMETER_LIMITS.gain.max),
    pan: number(input.pan, defaults.pan, SYNTH_PARAMETER_LIMITS.pan.min, SYNTH_PARAMETER_LIMITS.pan.max),
    polyphony: integer(input.polyphony, defaults.polyphony, SYNTH_PARAMETER_LIMITS.polyphony.min, SYNTH_PARAMETER_LIMITS.polyphony.max),
    retrigger: isJsonBoolean(input.retrigger) ? input.retrigger : defaults.retrigger,
    hiQuality: isJsonBoolean(input.hiQuality) ? input.hiQuality : defaults.hiQuality,
  }
}

const isLegacySynthParams = (value: JsonObject) => (
  'wave1' in value || 'wave2' in value || 'attackMs' in value || 'releaseMs' in value
)

const isCompleteSynthEnvelope = (value: JsonValue | undefined): boolean => (
  isJsonObject(value)
  && isFiniteNumber(value.attackSec)
  && isFiniteNumber(value.decaySec)
  && isFiniteNumber(value.sustain)
  && isFiniteNumber(value.releaseSec)
)

const isCompleteSynthOscillator = (value: JsonValue | undefined): boolean => (
  isJsonObject(value)
  && (value.enabled === undefined || isJsonBoolean(value.enabled))
  && isSynthWave(value.wave)
  && isFiniteNumber(value.octave)
  && isFiniteNumber(value.semitone)
  && isFiniteNumber(value.detuneCents)
  && isFiniteNumber(value.level)
  && (value.morph === undefined || isFiniteNumber(value.morph))
)

const isCompleteSynthNoise = (value: JsonValue | undefined): boolean => (
  isJsonObject(value)
  && isJsonBoolean(value.enabled)
  && isFiniteNumber(value.level)
)

const isCompleteSynthParams = (value: JsonObject): boolean => (
  value.version === SYNTH_STATE_VERSION
  && Array.isArray(value.oscillators)
  && value.oscillators.length === 2
  && isCompleteSynthOscillator(value.oscillators[0])
  && isCompleteSynthOscillator(value.oscillators[1])
  && isCompleteSynthEnvelope(value.ampEnvelope)
  && isJsonObject(value.filter)
  && isJsonBoolean(value.filter.enabled)
  && isSynthFilterMode(value.filter.mode)
  && isFiniteNumber(value.filter.frequencyHz)
  && isFiniteNumber(value.filter.resonance)
  && isFiniteNumber(value.filter.highpassHz)
  && (value.filter.slope === 12 || value.filter.slope === 24)
  && isFiniteNumber(value.filter.keyTracking)
  && isFiniteNumber(value.filter.envelopeAmountOctaves)
  && isCompleteSynthEnvelope(value.filter.envelope)
  && isJsonObject(value.lfo)
  && isJsonBoolean(value.lfo.enabled)
  && isSynthWave(value.lfo.wave)
  && isFiniteNumber(value.lfo.frequencyHz)
  && isFiniteNumber(value.lfo.pitchCents)
  && isFiniteNumber(value.lfo.filterOctaves)
  && isFiniteNumber(value.lfo.amp)
  && isFiniteNumber(value.lfo.pan)
  && (value.noise === undefined || isCompleteSynthNoise(value.noise))
  && isFiniteNumber(value.gain)
  && isFiniteNumber(value.pan)
  && isFiniteNumber(value.polyphony)
  && isJsonBoolean(value.retrigger)
  && (value.hiQuality === undefined || isJsonBoolean(value.hiQuality))
)

const isCompleteLegacySynthParams = (value: JsonObject): boolean => (
  isSynthWave(value.wave1)
  && isSynthWave(value.wave2)
  && (value.gain === undefined || isFiniteNumber(value.gain))
  && (value.attackMs === undefined || isFiniteNumber(value.attackMs))
  && (value.releaseMs === undefined || isFiniteNumber(value.releaseMs))
)

export const parseStrictSynthParams = (input: JsonValue): SynthParams | undefined => {
  return isJsonObject(input) && (isCompleteSynthParams(input) || isCompleteLegacySynthParams(input))
    ? normalizeSynthParams(input)
    : undefined
}

const migrateLegacySynthParams = (legacy: LegacySynthParams): SynthParams => {
  const defaults = createDefaultSynthParams()

  return normalizeV2SynthParams({
    ...defaults,
    oscillators: [
      { ...defaults.oscillators[0], wave: legacy.wave1 ?? defaults.oscillators[0].wave, detuneCents: 0, level: 0.5 },
      { ...defaults.oscillators[1], wave: legacy.wave2 ?? defaults.oscillators[1].wave, detuneCents: 0, level: 0.5 },
    ],
    gain: legacy.gain ?? defaults.gain,
    ampEnvelope: {
      ...defaults.ampEnvelope,
      attackSec: isJsonNumber(legacy.attackMs) ? legacy.attackMs / 1000 : defaults.ampEnvelope.attackSec,
      decaySec: 0,
      sustain: 1,
      releaseSec: isJsonNumber(legacy.releaseMs) ? legacy.releaseMs / 1000 : defaults.ampEnvelope.releaseSec,
    },
  })
}

export const normalizeSynthParams = (input: SynthParamsInput): SynthParams => {
  if (!isJsonObject(input)) return createDefaultSynthParams()

  if (isLegacySynthParams(input)) {
    return migrateLegacySynthParams({
      wave1: isSynthWave(input.wave1) ? input.wave1 : undefined,
      wave2: isSynthWave(input.wave2) ? input.wave2 : undefined,
      gain: finiteNumber(input.gain),
      attackMs: finiteNumber(input.attackMs),
      releaseMs: finiteNumber(input.releaseMs),
    })
  }

  return normalizeV2SynthParams(input)
}

/** The v1 -> v2 step: legacy params (wave1, attackMs, ...) become the current morph; params already in a v2 morph pass through. */
export const migrateSynthParamsV1 = (params: JsonValue): JsonValue => (
  isJsonObject(params) && isLegacySynthParams(params) ? normalizeSynthParams(params) : params
)

/** The v2 -> v3 step: the linear Q becomes the Resonance with the same peak at the cutoff; the type is 12 dB and the high-pass off. */
export const migrateSynthParamsV2 = (params: JsonValue): JsonValue => {
  if (!isJsonObject(params) || !isJsonObject(params.filter) || !isJsonNumber(params.filter.q)) return params
  const { q, ...filter } = params.filter

  return { ...params, version: 3, filter: { ...filter, slope: 12, resonance: synthResonanceForOldQ(q), highpassHz: 20 } }
}

/** The v3 -> v4 step: every oscillator keeps its classic wave (Shape 0) and Hi-Quality is on. */
export const migrateSynthParamsV3 = (params: JsonValue): JsonValue => (
  isJsonObject(params) && Array.isArray(params.oscillators)
    ? {
      hiQuality: true,
      ...params,
      version: SYNTH_STATE_VERSION,
      oscillators: params.oscillators.map((oscillator) => isJsonObject(oscillator) ? { morph: 0, ...oscillator } : oscillator),
    }
    : params
)

export const mergeSynthParams = (current: SynthParams, update: SynthParamsUpdate): SynthParams => {
  const base = normalizeSynthParams(current)

  return normalizeV2SynthParams({
    ...base,
    oscillators: [
      { ...base.oscillators[0], ...update.oscillators?.[0] },
      { ...base.oscillators[1], ...update.oscillators?.[1] },
    ],
    ampEnvelope: { ...base.ampEnvelope, ...update.ampEnvelope },
    filter: {
      ...base.filter,
      ...update.filter,
      envelope: { ...base.filter.envelope, ...update.filter?.envelope },
    },
    lfo: { ...base.lfo, ...update.lfo },
    noise: { ...base.noise, ...update.noise },
    gain: update.gain ?? base.gain,
    pan: update.pan ?? base.pan,
    polyphony: update.polyphony ?? base.polyphony,
    retrigger: update.retrigger ?? base.retrigger,
    hiQuality: update.hiQuality ?? base.hiQuality,
  })
}

export const serializeSynthParams = (params: SynthParams): string => JSON.stringify(normalizeSynthParams(params))
