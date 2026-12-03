import { clamp } from './numeric'
import { synthResonanceForOldQ } from './synth-filter'
import { isJsonBoolean, isJsonNumber, isJsonObject, type JsonObject, type JsonValue } from './json-value'

export const SYNTH_STATE_VERSION = 7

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
  polyphony: { min: 1, max: 32 }, // Voices: the audio core holds 32 voices per instrument, and a Stereo, Unison or Mono note takes 2 or 4 of them
  lfoDivision: { min: 0, max: 15 }, // 2 bars down to a triplet 1/32 (AUTO_FILTER_LFO_DIVISIONS)
  modulationAmount: { min: -1, max: 1 },
  velocityToVolume: { min: 0, max: 1 },
  transpose: { min: -48, max: 48 }, // semitones, Drift's Transpose
  pitchBendRange: { min: 0, max: 48 }, // semitones a full pitch bend moves
  glideMs: { min: 0, max: 5000 },
  unit: { min: 0, max: 1 }, // Thickness, Spread, Strength and Drift
}

export type SynthWave = 'sine' | 'square' | 'sawtooth' | 'triangle'

// The LFO's waves in Drift's order; a rising saw is Saw Up.
export const SYNTH_LFO_WAVES = ['sine', 'triangle', 'sawUp', 'sawDown', 'square', 'sampleHold', 'wander'] as const

export type SynthLfoWave = typeof SYNTH_LFO_WAVES[number]

// The core's order (daw_audio_synth_mod_source). Modwheel is CC1; Pressure and Slide are channel plus per-note (MPE) values.
export const SYNTH_MODULATION_SOURCES = ['env2', 'lfo', 'key', 'velocity', 'modwheel', 'pressure', 'slide'] as const

export type SynthModulationSource = typeof SYNTH_MODULATION_SOURCES[number]

// Cyc Env Rate is Drift's other destination: this synth has no cycling envelope.
export const SYNTH_MODULATION_DESTINATIONS = [
  'none', 'osc1Gain', 'osc1Shape', 'osc2Gain', 'osc2Detune', 'noiseGain', 'lpFrequency', 'lpResonance', 'hpFrequency', 'lfoRate', 'mainVolume',
] as const

export type SynthModulationDestination = typeof SYNTH_MODULATION_DESTINATIONS[number]

export type SynthModulationSlot = {
  source: SynthModulationSource
  destination: SynthModulationDestination
  amount: number // -1 to 1 (Drift's -100% to 100%)
}

export type SynthFilterMode = 'lowpass' | 'highpass' | 'bandpass' | 'notch'

export type SynthFilterSlope = 12 | 24

export type SynthVoiceMode = 'poly' | 'mono' | 'stereo' | 'unison'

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
  wave: SynthLfoWave
  frequencyHz: number
  sync: boolean // on: a division of the transport tempo instead of Rate
  division: number
  retrigger: boolean // on: every note starts the LFO at the same place; off: one LFO per instrument that runs on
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
  polyphony: number // Voices, counted in sub-voices
  retrigger: boolean // off: oscillators start at a phase taken from the seed and the note instead of 0
  hiQuality: boolean // renders the oscillators at twice the sample rate
  voiceMode: SynthVoiceMode
  legato: boolean // Mono: a note over a held one changes its pitch and keeps the envelopes
  glideMs: number // Mono with Legato: the slide to the new pitch, a constant time
  thickness: number // Mono: level of the three extra voices of a note
  spread: number // Stereo: how far the two voices of a note pan apart
  strength: number // Unison: how far the four voices of a note detune apart
  drift: number // how far each voice's pitch and filter cutoff wander
  modulation: [SynthModulationSlot, SynthModulationSlot, SynthModulationSlot]
  velocityToVolume: number // Vel > Vol: 1 plays velocity linearly, 0 ignores it
  transpose: number // semitones, whole
  notePitchBend: boolean // Note PB: a note's own (MPE) bend moves it, as well as the instrument's
  pitchBendRange: number // PB Range: semitones a full bend moves, whole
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
  voiceMode?: SynthVoiceMode
  legato?: boolean
  glideMs?: number
  thickness?: number
  spread?: number
  strength?: number
  drift?: number
  modulation?: readonly [Partial<SynthModulationSlot>?, Partial<SynthModulationSlot>?, Partial<SynthModulationSlot>?]
  velocityToVolume?: number
  transpose?: number
  notePitchBend?: boolean
  pitchBendRange?: number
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

export const isSynthLfoWave = (value: JsonValue | undefined): value is SynthLfoWave => (
  SYNTH_LFO_WAVES.some((wave) => wave === value)
)

const isModulationSource = (value: JsonValue | undefined): value is SynthModulationSource => SYNTH_MODULATION_SOURCES.some((source) => source === value)

const isModulationDestination = (value: JsonValue | undefined): value is SynthModulationDestination => SYNTH_MODULATION_DESTINATIONS.some((destination) => destination === value)

export const isSynthFilterMode = (value: JsonValue): value is SynthFilterMode => (
  value === 'lowpass' || value === 'highpass' || value === 'bandpass' || value === 'notch'
)

export const isSynthVoiceMode = (value: JsonValue | undefined): value is SynthVoiceMode => (
  value === 'poly' || value === 'mono' || value === 'stereo' || value === 'unison'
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
  lfo: { enabled: false, wave: 'sine', frequencyHz: 5, sync: false, division: 5, retrigger: true, pitchCents: 0, filterOctaves: 0, amp: 0, pan: 0 },
  noise: { enabled: false, level: 0.25 },
  gain: 0.8,
  pan: 0,
  polyphony: 16,
  retrigger: true,
  hiQuality: true,
  voiceMode: 'poly',
  legato: false,
  glideMs: 0,
  thickness: 0.5,
  spread: 0.5,
  strength: 0.5,
  drift: 0,
  modulation: [
    { source: 'env2', destination: 'none', amount: 0 },
    { source: 'env2', destination: 'none', amount: 0 },
    { source: 'env2', destination: 'none', amount: 0 },
  ],
  velocityToVolume: 1,
  transpose: 0,
  notePitchBend: true,
  pitchBendRange: 2,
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

const normalizeModulationSlot = (input: JsonValue | undefined, defaults: SynthModulationSlot): SynthModulationSlot => {
  const value = isJsonObject(input) ? input : {}

  return {
    source: isModulationSource(value.source) ? value.source : defaults.source,
    destination: isModulationDestination(value.destination) ? value.destination : defaults.destination,
    amount: number(value.amount, defaults.amount, SYNTH_PARAMETER_LIMITS.modulationAmount.min, SYNTH_PARAMETER_LIMITS.modulationAmount.max),
  }
}

const normalizeV2SynthParams = (input: JsonObject): SynthParams => {
  const defaults = createDefaultSynthParams()
  const oscillators = Array.isArray(input.oscillators) ? input.oscillators : []
  const filterInput = isJsonObject(input.filter) ? input.filter : {}
  const lfoInput = isJsonObject(input.lfo) ? input.lfo : {}
  const noiseInput = isJsonObject(input.noise) ? input.noise : {}
  const modulation = Array.isArray(input.modulation) ? input.modulation : []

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
      wave: isSynthLfoWave(lfoInput.wave) ? lfoInput.wave : defaults.lfo.wave,
      frequencyHz: number(lfoInput.frequencyHz, defaults.lfo.frequencyHz, SYNTH_PARAMETER_LIMITS.lfoFrequencyHz.min, SYNTH_PARAMETER_LIMITS.lfoFrequencyHz.max),
      sync: isJsonBoolean(lfoInput.sync) ? lfoInput.sync : defaults.lfo.sync,
      division: integer(lfoInput.division, defaults.lfo.division, SYNTH_PARAMETER_LIMITS.lfoDivision.min, SYNTH_PARAMETER_LIMITS.lfoDivision.max),
      retrigger: isJsonBoolean(lfoInput.retrigger) ? lfoInput.retrigger : defaults.lfo.retrigger,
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
    voiceMode: isSynthVoiceMode(input.voiceMode) ? input.voiceMode : defaults.voiceMode,
    legato: isJsonBoolean(input.legato) ? input.legato : defaults.legato,
    glideMs: number(input.glideMs, defaults.glideMs, SYNTH_PARAMETER_LIMITS.glideMs.min, SYNTH_PARAMETER_LIMITS.glideMs.max),
    thickness: number(input.thickness, defaults.thickness, SYNTH_PARAMETER_LIMITS.unit.min, SYNTH_PARAMETER_LIMITS.unit.max),
    spread: number(input.spread, defaults.spread, SYNTH_PARAMETER_LIMITS.unit.min, SYNTH_PARAMETER_LIMITS.unit.max),
    strength: number(input.strength, defaults.strength, SYNTH_PARAMETER_LIMITS.unit.min, SYNTH_PARAMETER_LIMITS.unit.max),
    drift: number(input.drift, defaults.drift, SYNTH_PARAMETER_LIMITS.unit.min, SYNTH_PARAMETER_LIMITS.unit.max),
    modulation: [
      normalizeModulationSlot(modulation[0], defaults.modulation[0]),
      normalizeModulationSlot(modulation[1], defaults.modulation[1]),
      normalizeModulationSlot(modulation[2], defaults.modulation[2]),
    ],
    velocityToVolume: number(input.velocityToVolume, defaults.velocityToVolume, SYNTH_PARAMETER_LIMITS.velocityToVolume.min, SYNTH_PARAMETER_LIMITS.velocityToVolume.max),
    transpose: integer(input.transpose, defaults.transpose, SYNTH_PARAMETER_LIMITS.transpose.min, SYNTH_PARAMETER_LIMITS.transpose.max),
    notePitchBend: isJsonBoolean(input.notePitchBend) ? input.notePitchBend : defaults.notePitchBend,
    pitchBendRange: integer(input.pitchBendRange, defaults.pitchBendRange, SYNTH_PARAMETER_LIMITS.pitchBendRange.min, SYNTH_PARAMETER_LIMITS.pitchBendRange.max),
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
  && isSynthLfoWave(value.lfo.wave)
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
  && (value.voiceMode === undefined || isSynthVoiceMode(value.voiceMode))
  && (value.legato === undefined || isJsonBoolean(value.legato))
  && [value.glideMs, value.thickness, value.spread, value.strength, value.drift, value.velocityToVolume, value.transpose, value.pitchBendRange].every((field) => field === undefined || isFiniteNumber(field))
  && (value.modulation === undefined || Array.isArray(value.modulation))
  && (value.notePitchBend === undefined || isJsonBoolean(value.notePitchBend))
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
      version: 4,
      oscillators: params.oscillators.map((oscillator) => isJsonObject(oscillator) ? { morph: 0, ...oscillator } : oscillator),
    }
    : params
)

/** The v4 -> v5 step: Poly, no glide, no drift, so a stored project sounds as it did; the mode controls start at the defaults. */
export const migrateSynthParamsV4 = (params: JsonValue): JsonValue => (
  isJsonObject(params)
    ? {
      voiceMode: 'poly', legato: false, glideMs: 0, thickness: 0.5, spread: 0.5, strength: 0.5, drift: 0,
      ...params,
      version: 5,
    }
    : params
)

/**
 * The v5 -> v6 step. Everything keeps its sound but one thing: the amp LFO is now a tremolo, 1 - amount x (0.5 + 0.5 x lfo), where it
 * used to swing the level between 1 - amount and 1 + amount. A patch with LFO Amp > 0 therefore plays quieter (its peaks lose up to 6 dB
 * and its mean level falls by half the amount); the owner chose to give no compensation. The LFO's rising saw is named Saw Up, and the
 * LFO restarts per note at its Rate, as before; the matrix is empty and Vel > Vol stays at 100% (linear).
 */
export const migrateSynthParamsV5 = (params: JsonValue): JsonValue => (
  isJsonObject(params)
    ? {
      velocityToVolume: 1,
      modulation: [0, 1, 2].map(() => ({ source: 'env2', destination: 'none', amount: 0 })),
      ...params,
      version: 6,
      lfo: isJsonObject(params.lfo)
        ? { sync: false, division: 5, retrigger: true, ...params.lfo, wave: params.lfo.wave === 'sawtooth' ? 'sawUp' : params.lfo.wave }
        : params.lfo,
    }
    : params
)

/** The v6 -> v7 step: no transposition, a 2 st PB Range with Note PB on, which is what a note without bend events always sounded like. */
export const migrateSynthParamsV6 = (params: JsonValue): JsonValue => (
  isJsonObject(params) ? { transpose: 0, notePitchBend: true, pitchBendRange: 2, ...params, version: SYNTH_STATE_VERSION } : params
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
    voiceMode: update.voiceMode ?? base.voiceMode,
    legato: update.legato ?? base.legato,
    glideMs: update.glideMs ?? base.glideMs,
    thickness: update.thickness ?? base.thickness,
    spread: update.spread ?? base.spread,
    strength: update.strength ?? base.strength,
    drift: update.drift ?? base.drift,
    modulation: base.modulation.map((slot, index) => ({ ...slot, ...update.modulation?.[index] })),
    velocityToVolume: update.velocityToVolume ?? base.velocityToVolume,
    transpose: update.transpose ?? base.transpose,
    notePitchBend: update.notePitchBend ?? base.notePitchBend,
    pitchBendRange: update.pitchBendRange ?? base.pitchBendRange,
  })
}

export const serializeSynthParams = (params: SynthParams): string => JSON.stringify(normalizeSynthParams(params))
