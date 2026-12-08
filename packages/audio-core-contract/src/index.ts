import { processorRegistry } from './generated/processor-contract-metadata'

export const audioCoreContractVersion = 1

/** The schema version a processor kind's state is encoded with, from the generated registry. */
export const processorSchemaVersion = (kind: string): number => {
  const entry = processorRegistry.find((candidate) => candidate.name === kind)

  if (entry === undefined) throw new Error(`Unknown processor kind ${kind}.`)

  return entry.schemaVersion
}

export type UtilityProcessorState = {
  enabled: boolean
  gainDb: number
  phaseLeft: boolean
  phaseRight: boolean
  inputMode: 'stereo' | 'mono-sum'
  balance: number
  width: number
  matrix: 'stereo' | 'mid-side-encode' | 'mid-side-decode'
  channelMode: 'both' | 'left' | 'right' | 'swap'
  dcBlock: boolean
  mute: boolean
  widthMode: 'stereo' | 'mid-side'
  midSide: number
  bassMono: boolean
  bassMonoHz: number
  bassMonoAudition: boolean
}

export type UtilityProcessorContract = {
  version: typeof audioCoreContractVersion
  kind: 'utility'
  state: UtilityProcessorState
}

export type AutoFilterProcessorState = {
  enabled: boolean
  mode: 'lowpass' | 'highpass' | 'bandpass' | 'notch' | 'peak'
  slope: 12 | 24
  hiQuality: boolean
  frequencyHz: number
  resonance: number
  driveDb: number
  mix: number
  outputDb: number
  clip: boolean
  envelope: { amountOctaves: number; attackMs: number; releaseMs: number; hold: boolean; link: boolean }
  lfo: {
    waveform: 'sine' | 'triangle' | 'sawDown' | 'sawUp' | 'square' | 'sampleHold'
    sync: boolean
    division: number
    rateHz: number
    depthOctaves: number
    phaseOffset: number
    stereoMode: 'phase' | 'spin'
    stereoPhase: number
  }
}

const autoFilterWaveforms = ['sine', 'triangle', 'sawDown', 'sawUp', 'square', 'sampleHold'] as const

export type LoFiProcessorState = {
  enabled: boolean
  bitDepth: number
  sampleRateHz: number
  jitter: number
  noiseDb: number
  quantization: 'round' | 'floor' | 'truncate'
  dither: 'off' | 'rectangular' | 'triangular'
  mix: number
  seed: number
  preFilter: boolean
  postFilter: boolean
  dcCorrection: boolean
  subSampleClock: boolean
}

export type SaturatorProcessorState = {
  enabled: boolean
  hiQuality: boolean
  curve: 'soft' | 'medium' | 'hard' | 'clip' | 'analog' | 'sine' | 'bass' | 'fold' | 'warp'
  color: boolean
  postClip: 'off' | 'soft' | 'hard'
  driveDb: number
  outputDb: number
  dryWet: number
  colorFrequencyHz: number
  colorWidth: number
  colorLowDb: number
  colorHighDb: number
  bassThresholdDb: number
  warpDepth: number
  warpPeriod: number
}

export type EqProcessorBandState = {
  enabled: boolean
  type: 'lowpass' | 'highpass' | 'bandpass' | 'lowshelf' | 'highshelf' | 'peaking' | 'notch' | 'allpass' | 'lowpass48' | 'highpass48'
  frequency: number
  gainDb: number
  q: number
}

/**
 * Portable EQ (EQ Eight): two curves of eight bands. Curve A (bands 0-7) is the only curve in stereo and mono and the
 * left (mid) curve in leftRight (midSide); curve B (bands 8-15) is the right (side) curve. 'mono' sums to mono and is
 * kept for devices saved before EQ Eight. With highQuality the bands run at twice the sample rate.
 */
export type EqProcessorState = {
  enabled: boolean
  channelMode: 'stereo' | 'mono' | 'leftRight' | 'midSide'
  adaptiveQ: boolean
  highQuality: boolean
  scale: number
  outputDb: number
  bands: readonly EqProcessorBandState[]
}

export type ModulationWaveform = 'sine' | 'triangle' | 'sawDown' | 'sawUp' | 'square' | 'sampleHold' | 'wander'

const modulationWaveforms: readonly ModulationWaveform[] = ['sine', 'triangle', 'sawDown', 'sawUp', 'square', 'sampleHold', 'wander']

const modulationWaveformId = (waveform: ModulationWaveform): number => Math.max(0, modulationWaveforms.indexOf(waveform))

/** Chorus modes are chorus, vibrato and vintage; Flanger modes are flanger and throughZero (it declares the dry-path delay as latency). */
export type DelayModulationProcessorState = {
  enabled: boolean
  mode: 'chorus' | 'vibrato' | 'vintage' | 'flanger' | 'throughZero'
  waveform: ModulationWaveform
  safeBass: boolean
  delayMs: number
  depthMs: number
  rateHz: number
  feedback: number
  stereoPhase: number
  mix: number
  safeBassHz: number
  width: number
  outputDb: number
}

export type PhaserProcessorState = {
  enabled: boolean
  stages: 4 | 6 | 8 | 12
  waveform: ModulationWaveform
  safeBass: boolean
  centerHz: number
  depthOctaves: number
  rateHz: number
  feedback: number
  stereoPhase: number
  mix: number
  spreadOctaves: number
  blend: number
  safeBassHz: number
  outputDb: number
}

export type AmplitudeModulationProcessorState = {
  enabled: boolean
  waveform: ModulationWaveform
  sync: boolean
  division: number
  invert: boolean
  rateHz: number
  depth: number
  'shape': number
  phase: number
  stereoPhase: number
}

export type EnsembleProcessorState = {
  enabled: boolean
  voices: 3
  waveform: ModulationWaveform
  safeBass: boolean
  delayMs: number
  depthMs: number
  rateHz: number
  spread: number
  mix: number
  fastDepthMs: number
  fastRateHz: number
  safeBassHz: number
  width: number
  outputDb: number
}

export type GateProcessorState = {
  enabled: boolean
  mode: 'gate' | 'expander'
  thresholdDb: number
  ratio: number
  attackMs: number
  holdMs: number
  releaseMs: number
  hysteresisDb: number
  rangeDb: number
  lookaheadMs: 0 | 1 | 10
  detector: 'peak' | 'rms'
  link: number
  flip: boolean
  sidechain: { enabled: boolean; filterType: 'lowpass' | 'highpass' | 'bandpass'; frequencyHz: number; q: number; gainDb: number; mix: number }
}

export type CompressorProcessorState = {
  enabled: boolean
  thresholdDb: number
  ratio: number
  attackMs: number
  releaseMs: number
  autoRelease: boolean
  makeupDb: number
  outputDb: number
  dryWet: number
  kneeDb: number
  lookaheadMs: 0 | 1 | 10
  autoMakeup: boolean
  detectorMode: 'peak' | 'rms'
  dynamicsMode: 'compress' | 'expand'
  envelopeCurve: 'log' | 'linear'
  sidechain: { enabled: boolean; filterType: 'lowpass' | 'highpass' | 'bandpass'; frequencyHz: number; q: number }
}

export type LimiterProcessorState = {
  enabled: boolean
  gainDb: number
  ceilingDbtp: number
  releaseMs: number
  autoRelease: boolean
  lookaheadMs: 1.5 | 3 | 6
  link: number
}

export type DelaySmoothing = 'repitch' | 'fade' | 'jump'

export type DelayDivision = '1/32' | '1/16' | '1/8' | '1/4' | '1/2' | '1/1'

export type DelayFeel = 'straight' | 'dotted' | 'triplet'

export type DelayProcessorState = {
  enabled: boolean
  link: boolean
  pingPong: boolean
  freeze: boolean
  filterEnabled: boolean
  smoothing: DelaySmoothing
  syncLeft: boolean
  syncRight: boolean
  divisionLeft: DelayDivision
  divisionRight: DelayDivision
  feelLeft: DelayFeel
  feelRight: DelayFeel
  timeLeftMs: number
  timeRightMs: number
  offsetLeftPercent: number
  offsetRightPercent: number
  feedback: number
  dryWet: number
  filterHz: number
  filterWidth: number
}

const delayDivisions: readonly DelayDivision[] = ['1/32', '1/16', '1/8', '1/4', '1/2', '1/1']

/**
 * Reverb uses the deterministic bounded feedback-delay profile shared by
 * native, Wasm, and browser AudioWorklet processing.
 */
export type ReverbProcessorState = {
  enabled: boolean
  wet: number
  decaySec: number
  preDelayMs: number
  reflections: number
  reflectionSpin: boolean
  reflectionModAmountMs: number
  reflectionModRateHz: number
  'reflectionShape': number
  diffuse: number
  size: number
  diffusion: number
  density: 'sparse' | 'low' | 'mid' | 'high'
  lowCutHz: number
  highCutHz: number
  lowShelfHz: number
  highShelfHz: number
  /** The Stereo angle in degrees: 0 is mono, 120 is two independent channels. */
  stereoWidth: number
  smooth: 'none' | 'slow' | 'fast'
  freeze: boolean
  flat: boolean
  cut: boolean
  chorus: boolean
  chorusAmountMs: number
  chorusRateHz: number
  lowShelfOn: boolean
  highShelfOn: boolean
  lowShelfDb: number
  highShelfDb: number
  lowCutOn: boolean
  highCutOn: boolean
}

export type SpectralProcessorState = {
  enabled: boolean
  fftSize: 512 | 1024 | 2048 | 4096
  overlap: 2 | 4
  mode: 'freeze' | 'gate' | 'morph' | 'shift-blur' | 'hpss' | 'noise-reduce'
  freeze: number
  gateThresholdDb: number
  gateAttackMs: number
  gateReleaseMs: number
  morph: number
  binShift: number
  blur: number
  harmonicPercussiveBalance: number
  noiseReduction: number
  profileLearn: number
  mix: number
  noiseFloorDb: number
}

export type AudioCoreGraphNodeDto = {
  version: typeof audioCoreContractVersion
  id: string
  processor: UtilityProcessorContract
}

export type AudioCoreGraphLayout = 'mono' | 'stereo'

export type AudioCoreGraphNodeKind = 'source' | 'instrument' | 'mixer' | 'return' | 'group' | 'master'

export type AudioCoreGraphTap = 'pre-fx' | 'pre-fader' | 'post-fader'

const audioCoreMaxInstrumentVoices = 32
export const audioCoreMaxInstrumentParameterTargets = 32

/**
 * Stable per-node mixer targets. A parameter event at frame N applies before
 * node N is rendered, so it affects that sample and every following sample in
 * the block. Equal-offset events retain caller order; the last value wins.
 */
export const mixerParameterRegistry = [
  { id: 'mixer.gain', target: 26, minValue: 0, maxValue: 4 },
  { id: 'mixer.pan', target: 27, minValue: -1, maxValue: 1 },
  { id: 'mixer.mute', target: 28, minValue: 0, maxValue: 1 },
  { id: 'mixer.solo', target: 29, minValue: 0, maxValue: 1 },
] as const

export type AudioCoreMixerParameterTarget = typeof mixerParameterRegistry[number]

export type AudioCoreMixerState = {
  instanceId: number
  gain: number
  pan: number
  muted: boolean
  soloed: boolean
  parameterTargets: readonly AudioCoreMixerParameterTarget[]
}

export const synthParameterRegistry = [
  { id: 'synth.outputGain', target: 1, minValue: 0, maxValue: 1.5, tombstone: false },
  { id: 'synth.outputPan', target: 2, minValue: -1, maxValue: 1, tombstone: false },
  { id: 'synth.filterCutoffHz', target: 3, minValue: 20, maxValue: 20_000, tombstone: false },
  { id: 'synth.filterResonance', target: 4, minValue: 0, maxValue: 1, tombstone: false },
  { id: 'synth.ampAttackMs', target: 5, minValue: 0, maxValue: 60_000, tombstone: false },
  { id: 'synth.ampDecayMs', target: 6, minValue: 0, maxValue: 60_000, tombstone: false },
  { id: 'synth.ampSustain', target: 7, minValue: 0, maxValue: 1, tombstone: false },
  { id: 'synth.ampReleaseMs', target: 8, minValue: 0, maxValue: 60_000, tombstone: false },
  { id: 'synth.reserved', target: 9, minValue: 0, maxValue: 0, tombstone: true },
  { id: 'synth.osc1Level', target: 10, minValue: 0, maxValue: 1, tombstone: false },
  { id: 'synth.osc1DetuneCents', target: 11, minValue: -100, maxValue: 100, tombstone: false },
  { id: 'synth.osc2Level', target: 12, minValue: 0, maxValue: 1, tombstone: false },
  { id: 'synth.osc2DetuneCents', target: 13, minValue: -100, maxValue: 100, tombstone: false },
  { id: 'synth.noiseLevel', target: 14, minValue: 0, maxValue: 1, tombstone: false },
  { id: 'synth.filterEnvelopeAmountOctaves', target: 15, minValue: -6, maxValue: 6, tombstone: false },
  { id: 'synth.filterAttackMs', target: 16, minValue: 0, maxValue: 60_000, tombstone: false },
  { id: 'synth.filterDecayMs', target: 17, minValue: 0, maxValue: 60_000, tombstone: false },
  { id: 'synth.filterSustain', target: 18, minValue: 0, maxValue: 1, tombstone: false },
  { id: 'synth.filterReleaseMs', target: 19, minValue: 0, maxValue: 60_000, tombstone: false },
  { id: 'synth.lfoRateHz', target: 20, minValue: 0.01, maxValue: 100, tombstone: false },
  { id: 'synth.lfoPitchCents', target: 21, minValue: -1_200, maxValue: 1_200, tombstone: false },
  { id: 'synth.lfoFilterOctaves', target: 22, minValue: -6, maxValue: 6, tombstone: false },
  { id: 'synth.lfoAmplitude', target: 23, minValue: 0, maxValue: 1, tombstone: false },
  { id: 'synth.lfoPan', target: 24, minValue: 0, maxValue: 1, tombstone: false },
] as const

export type AudioCoreSynthParameterTarget = typeof synthParameterRegistry[number]

// A sampler's output gain multiplies every zone and its output pan moves every zone; the resonance is the filter's Q.
export const samplerParameterRegistry = [
  { id: 'sampler.outputGain', target: 1, minValue: 0, maxValue: 4, tombstone: false },
  { id: 'sampler.outputPan', target: 2, minValue: -1, maxValue: 1, tombstone: false },
  { id: 'sampler.ampAttackMs', target: 3, minValue: 0, maxValue: 60_000, tombstone: false },
  { id: 'sampler.ampDecayMs', target: 4, minValue: 0, maxValue: 60_000, tombstone: false },
  { id: 'sampler.ampSustain', target: 5, minValue: 0, maxValue: 1, tombstone: false },
  { id: 'sampler.ampReleaseMs', target: 6, minValue: 0, maxValue: 60_000, tombstone: false },
  { id: 'sampler.filterCutoffHz', target: 7, minValue: 20, maxValue: 20_000, tombstone: false },
  { id: 'sampler.filterResonance', target: 8, minValue: 0.0001, maxValue: 30, tombstone: false },
  { id: 'sampler.filterEnvelopeAmount', target: 9, minValue: -1, maxValue: 1, tombstone: false },
  { id: 'sampler.lfoRateHz', target: 10, minValue: 0.01, maxValue: 100, tombstone: false },
  { id: 'sampler.lfoPitchCents', target: 11, minValue: -2_400, maxValue: 2_400, tombstone: false },
  { id: 'sampler.lfoFilterHz', target: 12, minValue: -20_000, maxValue: 20_000, tombstone: false },
  { id: 'sampler.lfoAmplitude', target: 13, minValue: 0, maxValue: 1, tombstone: false },
  { id: 'sampler.lfoPan', target: 14, minValue: 0, maxValue: 1, tombstone: false },
] as const

export const granularParameterRegistry = [
  { id: 'granular.grainSizeMs', target: 1, minValue: 5, maxValue: 1_000, tombstone: false },
  { id: 'granular.densityHz', target: 2, minValue: 0.25, maxValue: 200, tombstone: false },
  { id: 'granular.position', target: 3, minValue: 0, maxValue: 1, tombstone: false },
  { id: 'granular.spray', target: 4, minValue: 0, maxValue: 2, tombstone: false },
  { id: 'granular.pitchSemitones', target: 5, minValue: -48, maxValue: 48, tombstone: false },
  { id: 'granular.reverseProbability', target: 6, minValue: 0, maxValue: 1, tombstone: false },
  { id: 'granular.stereoSpread', target: 7, minValue: 0, maxValue: 1, tombstone: false },
  { id: 'granular.volumeDb', target: 8, minValue: -60, maxValue: 12, tombstone: false },
  { id: 'granular.ampAttackMs', target: 9, minValue: 0, maxValue: 60_000, tombstone: false },
  { id: 'granular.ampDecayMs', target: 10, minValue: 0, maxValue: 60_000, tombstone: false },
  { id: 'granular.ampSustain', target: 11, minValue: 0, maxValue: 1, tombstone: false },
  { id: 'granular.ampReleaseMs', target: 12, minValue: 0, maxValue: 60_000, tombstone: false },
  { id: 'granular.keyFollow', target: 13, minValue: 0, maxValue: 1, tombstone: false },
  { id: 'granular.velocityToVolume', target: 14, minValue: 0, maxValue: 1, tombstone: false },
  { id: 'granular.jitter', target: 15, minValue: 0, maxValue: 1, tombstone: false },
  { id: 'granular.scanSpeed', target: 16, minValue: 0, maxValue: 4, tombstone: false },
  { id: 'granular.scanDistance', target: 17, minValue: 0, maxValue: 1, tombstone: false },
  { id: 'granular.shape', target: 18, minValue: 0, maxValue: 1, tombstone: false },
] as const

type AudioCoreInstrumentParameterRegistry = readonly { id: string; target: number; tombstone: boolean }[]

// Every lane a kind declares; a tombstoned id is retired and never declared.
export const declaredInstrumentParameterTargets = (registry: AudioCoreInstrumentParameterRegistry): AudioCoreProcessorParameterTarget[] =>
  registry.filter((entry) => !entry.tombstone).map(({ id, target }) => ({ id, target }))

const isInstrumentParameterTargets = <Value>(value: Value, registry: AudioCoreInstrumentParameterRegistry): boolean => {
  if (!Array.isArray(value) || value.length > audioCoreMaxInstrumentParameterTargets) return false
  const ids = new Set<string>()
  const targets = new Set<number>()

  return value.every((parameter) => {
    if (!isRecord(parameter) || !isJsonString(parameter.id) || !isPositiveSafeInteger(parameter.target)
      || ids.has(parameter.id) || targets.has(parameter.target)) return false
    const entry = registry.find((candidate) => candidate.id === parameter.id && candidate.target === parameter.target)

    if (entry === undefined || entry.tombstone) return false
    ids.add(parameter.id)
    targets.add(parameter.target)

    return true
  })
}

export type AudioCoreSynthState = {
  version: typeof audioCoreContractVersion
  kind: 'synth'
  voiceCapacity: number
  outputLayout: 'stereo'
  parameterTargets: readonly AudioCoreProcessorParameterTarget[]
  oscillators?: readonly {
    enabled: boolean
    waveform: 0 | 1 | 2 | 3
    level: number
    octave: number
    semitone: number
    detuneCents: number
    morph: number
  }[]
  hiQuality?: boolean
  voiceMode?: 0 | 1 | 2 | 3 // Poly, Mono, Stereo, Unison
  legato?: boolean
  retrigger?: boolean // off: the oscillators start at a phase taken from the seed and the note
  glideMs?: number
  thickness?: number
  spread?: number
  strength?: number
  drift?: number
  noiseEnabled?: boolean
  noiseLevel?: number
  filterEnabled?: boolean
  filterMode?: 0 | 1 | 2 | 3
  filterSlope?: 0 | 1 // 12 dB, 24 dB
  filterCutoffHz?: number
  filterResonance?: number
  filterHighpassHz?: number
  filterKeyTracking?: number
  filterEnvelopeAmountOctaves?: number
  filterAttackMs?: number
  filterDecayMs?: number
  filterSustain?: number
  filterReleaseMs?: number
  ampAttackMs?: number
  ampDecayMs?: number
  ampSustain?: number
  ampReleaseMs?: number
  lfoEnabled?: boolean
  lfoWaveform?: 0 | 1 | 2 | 3 | 4 | 5 | 6 // Sine, Square, Saw Up, Triangle, Saw Down, Sample & Hold, Wander
  lfoSync?: boolean // a division of the transport tempo instead of lfoRateHz
  lfoDivision?: number // 0 to 15
  lfoRetrigger?: boolean // off: one LFO per instrument that runs on
  velocityToVolume?: number // Vel > Vol, 0 to 1; 1 is the linear response
  modulation?: readonly { source: number; destination: number; amount: number }[] // sources 0 to 6 (Env 2, LFO, Key, Velocity, Modwheel, Pressure, Slide), destinations 0 (none) to 10, in the core's order
  pitchBendRange?: number // PB Range, whole semitones 0 to 48
  notePitchBend?: boolean // Note PB: a note's own (MPE) bend moves it
  transpose?: number // whole semitones -48 to 48
  lfoRateHz?: number
  lfoPitchCents?: number
  lfoFilterOctaves?: number
  lfoAmplitude?: number
  lfoPan?: number
  outputGain?: number
  outputPan?: number
}

/**
 * Fixed granular ABI state. `assetId` is an immutable decoded-asset identity;
 * the empty string explicitly represents an unassigned silent instrument.
 * Native and Wasm allocate their own bounded grain storage from this state.
 */
export type AudioCoreGranularState = {
  version: typeof audioCoreContractVersion
  kind: 'granular'
  voiceCapacity: number
  outputLayout: 'stereo'
  parameterTargets: readonly AudioCoreProcessorParameterTarget[]
  assetId: string
  seed: number
  maxGrains: number
  // The grain window, 0 to 1: 0 a sharp attack with an exponential decay, 0.5 a symmetric crossfade (Hann), 1 an exponential attack with an abrupt end.
  'shape': number
  freeze: boolean
  grainSizeMs: number
  densityHz: number
  position: number
  spray: number
  pitchSemitones: number
  reverseProbability: number
  stereoSpread: number
  // Spray is seconds of the source. Jitter is 0 to 1 of a period. Scan moves the position at `scanSpeed` seconds per second over `scanDistance` of the source.
  jitter?: number
  scan?: boolean
  scanSpeed?: number
  scanDistance?: number
  scanLoop?: boolean
  // Band-limits a grain that reads faster than the source (a pitch up) before the Hermite read; off, it is read with the Hermite only.
  hiQuality?: boolean
  // A note's pitch is measured from the root note by Key; the level is the volume, the note's envelope and, by Vel > Vol, its velocity.
  rootNote?: number
  volumeDb?: number
  ampAttackMs?: number
  ampDecayMs?: number
  ampSustain?: number
  ampReleaseMs?: number
  keyFollow?: number
  velocityToVolume?: number
}

const audioCoreMaxGranularGrains = 128

// A Drum Rack holds a zone per pad (128 notes); a Sampler holds fewer.
export const audioCoreMaxSamplerZones = 32
export const audioCoreMaxDrumRackZones = 128

export type AudioCoreSampleZone = {
  assetId: string
  keyLow: number
  keyHigh: number
  velocityLow: number
  velocityHigh: number
  rootNote: number
  tuneCents: number
  gain: number
  pan: number
  roundRobinGroup: number
  roundRobinIndex: number
  playbackMode: 'one-shot' | 'forward-loop' | 'crossfade-loop'
  startFrame: number
  endFrame: number
  loopStartFrame: number
  loopEndFrame: number
  crossfadeFrameCount: number
  chokeGroup: number
  envelopeMode: 'trigger' | 'gate'
  // A Drum Rack pad's own envelope in place of the instrument's amp envelope; a null Hold is infinite.
  padEnvelope?: { attackMs: number; holdMs: number | null; decayMs: number }
  // The share of the gain that does not follow velocity (1 minus Vel > Vol).
  velocityFloor?: number
  reverse?: boolean
}

export type AudioCoreSamplerState = {
  version: typeof audioCoreContractVersion
  kind: 'sampler'
  voiceCapacity: number
  outputLayout: 'stereo'
  parameterTargets: readonly AudioCoreProcessorParameterTarget[]
  ampAttackMs: number
  ampDecayMs: number
  ampSustain: number
  ampReleaseMs: number
  filterEnabled: boolean
  filterMode: 'lowpass' | 'highpass' | 'bandpass' | 'notch'
  filterCutoffHz: number
  filterResonance: number
  filterEnvelopeAmount: number
  filterAttackMs: number
  filterDecayMs: number
  filterSustain: number
  filterReleaseMs: number
  lfoEnabled: boolean
  lfoRateHz: number
  lfoPitchCents: number
  lfoFilterHz: number
  lfoAmplitude: number
  lfoPan: number
  retrigger: boolean
  interpolation: 'normal' | 'good' | 'best'
  zones: readonly AudioCoreSampleZone[]
}

export type AudioCoreDrumRackState = Omit<AudioCoreSamplerState, 'kind' | 'parameterTargets'> & {
  kind: 'drum-rack'
}

const isBoundedFloat = (value: JsonValue, minimum: number, maximum: number) =>
  isFiniteNumber(value) && value >= minimum && value <= maximum

const isNonnegativeSafeInteger = (value: JsonValue): value is number =>
  isJsonNumber(value) && Number.isSafeInteger(value) && value >= 0

const isAudioCoreSampleZone = <Value>(value: Value, drumRack: boolean): value is Value & AudioCoreSampleZone =>
  isRecord(value)
  && hasOnlyKeys(value, ['assetId', 'keyLow', 'keyHigh', 'velocityLow', 'velocityHigh', 'rootNote', 'tuneCents', 'gain', 'pan', 'roundRobinGroup', 'roundRobinIndex', 'playbackMode', 'startFrame', 'endFrame', 'loopStartFrame', 'loopEndFrame', 'crossfadeFrameCount', 'chokeGroup', 'envelopeMode', 'padEnvelope', 'velocityFloor', 'reverse'])
  && isJsonString(value.assetId) && value.assetId.length > 0
  && isFiniteNumber(value.keyLow) && Number.isInteger(value.keyLow) && value.keyLow >= 0 && value.keyLow <= 127
  && isFiniteNumber(value.keyHigh) && Number.isInteger(value.keyHigh) && value.keyHigh >= value.keyLow && value.keyHigh <= 127
  && isFiniteNumber(value.velocityLow) && Number.isInteger(value.velocityLow) && value.velocityLow >= 1 && value.velocityLow <= 127
  && isFiniteNumber(value.velocityHigh) && Number.isInteger(value.velocityHigh) && value.velocityHigh >= value.velocityLow && value.velocityHigh <= 127
  && isFiniteNumber(value.rootNote) && Number.isInteger(value.rootNote) && value.rootNote >= 0 && value.rootNote <= 127
  && isBoundedFloat(value.tuneCents, -4850, 4850) && isBoundedFloat(value.gain, 0, 16) && isBoundedFloat(value.pan, -1, 1)
  && isNonnegativeSafeInteger(value.roundRobinGroup)
  && isNonnegativeSafeInteger(value.roundRobinIndex)
  && (value.playbackMode === 'one-shot' || value.playbackMode === 'forward-loop' || value.playbackMode === 'crossfade-loop')
  && isNonnegativeSafeInteger(value.startFrame)
  && isNonnegativeSafeInteger(value.endFrame) && value.endFrame > value.startFrame
  && isNonnegativeSafeInteger(value.loopStartFrame) && value.loopStartFrame >= value.startFrame
  && isNonnegativeSafeInteger(value.loopEndFrame) && value.loopEndFrame >= value.loopStartFrame && value.loopEndFrame <= value.endFrame
  && isNonnegativeSafeInteger(value.crossfadeFrameCount)
  && value.crossfadeFrameCount <= Math.floor((value.loopEndFrame - value.loopStartFrame) / 2)
  && isNonnegativeSafeInteger(value.chokeGroup)
  && (value.envelopeMode === 'gate' || (value.envelopeMode === 'trigger' && value.playbackMode === 'one-shot'))
  && (value.padEnvelope === undefined || (isRecord(value.padEnvelope) && hasOnlyKeys(value.padEnvelope, ['attackMs', 'holdMs', 'decayMs'])
    && isBoundedFloat(value.padEnvelope.attackMs, 0, 60_000) && isBoundedFloat(value.padEnvelope.decayMs, 0, 60_000)
    && (value.padEnvelope.holdMs === null || (isFiniteNumber(value.padEnvelope.holdMs) && value.padEnvelope.holdMs >= 0))))
  && (value.velocityFloor === undefined || isBoundedFloat(value.velocityFloor, 0, 1))
  && (value.reverse === undefined || (isJsonBoolean(value.reverse) && (!value.reverse || value.playbackMode === 'one-shot')))
  && (!drumRack || (value.keyLow === value.keyHigh && value.roundRobinGroup === 0))

const isAudioCoreSamplerState = <Value>(
  value: Value,
  kind: 'sampler' | 'drum-rack',
): value is Value & (AudioCoreSamplerState | AudioCoreDrumRackState) =>
  isRecord(value)
  && hasOnlyKeys(value, ['version', 'kind', 'voiceCapacity', 'outputLayout', ...(kind === 'sampler' ? ['parameterTargets'] : []), 'ampAttackMs', 'ampDecayMs', 'ampSustain', 'ampReleaseMs', 'filterEnabled', 'filterMode', 'filterCutoffHz', 'filterResonance', 'filterEnvelopeAmount', 'filterAttackMs', 'filterDecayMs', 'filterSustain', 'filterReleaseMs', 'lfoEnabled', 'lfoRateHz', 'lfoPitchCents', 'lfoFilterHz', 'lfoAmplitude', 'lfoPan', 'retrigger', 'interpolation', 'zones'])
  && value.version === audioCoreContractVersion && value.kind === kind
  && (kind === 'drum-rack' || isInstrumentParameterTargets(value.parameterTargets, samplerParameterRegistry))
  && isPositiveSafeInteger(value.voiceCapacity) && value.voiceCapacity <= audioCoreMaxInstrumentVoices
  && value.outputLayout === 'stereo'
  && isBoundedFloat(value.ampAttackMs, 0, 60000) && isBoundedFloat(value.ampDecayMs, 0, 60000)
  && isBoundedFloat(value.ampSustain, 0, 1) && isBoundedFloat(value.ampReleaseMs, 0, 60000)
  && isJsonBoolean(value.filterEnabled) && (value.filterMode === 'lowpass' || value.filterMode === 'highpass' || value.filterMode === 'bandpass' || value.filterMode === 'notch')
  && isBoundedFloat(value.filterCutoffHz, 20, 20000) && isBoundedFloat(value.filterResonance, 0.0001, 30)
  && isBoundedFloat(value.filterEnvelopeAmount, -1, 1)
  && isBoundedFloat(value.filterAttackMs, 0, 60000)
  && isBoundedFloat(value.filterDecayMs, 0, 60000)
  && isBoundedFloat(value.filterSustain, 0, 1)
  && isBoundedFloat(value.filterReleaseMs, 0, 60000)
  && isJsonBoolean(value.lfoEnabled)
  && isBoundedFloat(value.lfoRateHz, 0.01, 100)
  && isBoundedFloat(value.lfoPitchCents, -2400, 2400)
  && isBoundedFloat(value.lfoFilterHz, -20000, 20000)
  && isBoundedFloat(value.lfoAmplitude, 0, 1)
  && isBoundedFloat(value.lfoPan, 0, 1)
  && isJsonBoolean(value.retrigger) && (value.interpolation === 'normal' || value.interpolation === 'good' || value.interpolation === 'best')
  && Array.isArray(value.zones)
  && value.zones.length <= (kind === 'drum-rack' ? audioCoreMaxDrumRackZones : audioCoreMaxSamplerZones) && value.zones.every((zone) => isAudioCoreSampleZone(zone, kind === 'drum-rack'))

export const isAudioCoreSamplerInstrumentState = <Value>(value: Value): value is Value & AudioCoreSamplerState =>
  isAudioCoreSamplerState(value, 'sampler')

export const isAudioCoreDrumRackState = <Value>(value: Value): value is Value & AudioCoreDrumRackState =>
  isAudioCoreSamplerState(value, 'drum-rack')

export type AudioCoreInstrumentState =
  | AudioCoreSynthState
  | AudioCoreSamplerState
  | AudioCoreDrumRackState
  | AudioCoreGranularState

export const isAudioCoreInstrumentState = <Value>(value: Value): value is Value & AudioCoreInstrumentState =>
  isAudioCoreSynthState(value)
  || isAudioCoreSamplerInstrumentState(value)
  || isAudioCoreDrumRackState(value)
  || isAudioCoreGranularState(value)

export type AudioCoreInstrumentBinaryState = {
  state: Uint8Array
  zones?: Uint8Array
}

export const encodeAudioCoreInstrumentState = (
  state: AudioCoreInstrumentState,
  resolveAssetHandle: (assetId: string) => bigint,
): AudioCoreInstrumentBinaryState => {
  if (!isAudioCoreInstrumentState(state)) throw new Error('Invalid audio-core instrument state.')

  if (state.kind === 'synth') {
    const oscillators = state.oscillators ?? [
      { enabled: true, waveform: 0, level: 0.5, octave: 0, semitone: 0, detuneCents: 0, morph: 0 },
      { enabled: true, waveform: 0, level: 0.5, octave: 0, semitone: 0, detuneCents: 0, morph: 0 },
    ]

    const output = new Uint8Array(272)
    const view = new DataView(output.buffer)
    view.setUint32(0, state.version, true)
    view.setUint32(4, 0xA341316C, true)
    view.setUint32(8, 1, true)
    view.setUint32(12, 2, true)
    oscillators.slice(0, 2).forEach((oscillator, index) => {
      const offset = 8 + index * 24
      view.setUint32(offset, oscillator.enabled ? 1 : 0, true)
      view.setUint32(offset + 4, oscillator.waveform, true)
      view.setFloat32(offset + 8, oscillator.level, true)
      view.setInt32(offset + 12, oscillator.octave, true)
      view.setInt32(offset + 16, oscillator.semitone, true)
      view.setFloat32(offset + 20, oscillator.detuneCents, true)
    })
    view.setUint32(56, state.noiseEnabled ? 1 : 0, true)
    view.setFloat32(60, state.noiseLevel ?? 0, true)
    view.setUint32(64, state.filterEnabled === false ? 0 : 1, true)
    view.setUint32(68, state.filterMode ?? 0, true)
    view.setFloat32(72, state.filterCutoffHz ?? 20_000, true)
    view.setFloat32(76, state.filterResonance ?? 0, true)
    view.setFloat32(80, state.filterKeyTracking ?? 0, true)
    view.setFloat32(84, state.filterEnvelopeAmountOctaves ?? 0, true)
    view.setFloat32(88, state.filterAttackMs ?? 1, true)
    view.setFloat32(92, state.filterDecayMs ?? 1, true)
    view.setFloat32(96, state.filterSustain ?? 1, true)
    view.setFloat32(100, state.filterReleaseMs ?? 10, true)
    view.setFloat32(104, state.ampAttackMs ?? 1, true)
    view.setFloat32(108, state.ampDecayMs ?? 1, true)
    view.setFloat32(112, state.ampSustain ?? 1, true)
    view.setFloat32(116, state.ampReleaseMs ?? 10, true)
    view.setUint32(120, state.lfoEnabled ? 1 : 0, true)
    view.setUint32(124, state.lfoWaveform ?? 0, true)
    view.setFloat32(128, state.lfoRateHz ?? 1, true)
    view.setFloat32(132, state.lfoPitchCents ?? 0, true)
    view.setFloat32(136, state.lfoFilterOctaves ?? 0, true)
    view.setFloat32(140, state.lfoAmplitude ?? 0, true)
    view.setFloat32(144, state.lfoPan ?? 0, true)
    view.setFloat32(148, state.outputGain ?? 1, true)
    view.setFloat32(152, state.outputPan ?? 0, true)
    view.setUint32(156, state.filterSlope ?? 0, true)
    view.setFloat32(160, state.filterHighpassHz ?? 20, true)
    oscillators.slice(0, 2).forEach((oscillator, index) => view.setFloat32(164 + index * 4, oscillator.morph, true))
    view.setUint32(172, state.hiQuality ? 1 : 0, true)
    view.setUint32(176, state.voiceMode ?? 0, true)
    view.setUint32(180, state.legato ? 1 : 0, true)
    view.setUint32(184, state.retrigger === false ? 1 : 0, true) // the core's word says free running
    view.setFloat32(188, state.glideMs ?? 0, true)
    view.setFloat32(192, state.thickness ?? 0, true)
    view.setFloat32(196, state.spread ?? 0, true)
    view.setFloat32(200, state.strength ?? 0, true)
    view.setFloat32(204, state.drift ?? 0, true)
    view.setUint32(208, state.lfoSync ? 1 : 0, true)
    view.setUint32(212, state.lfoDivision ?? 0, true)
    view.setUint32(216, state.lfoRetrigger === false ? 1 : 0, true) // the core's word says free running
    view.setFloat32(220, 1 - (state.velocityToVolume ?? 1), true) // the core's word is the part of the level velocity does not move
    state.modulation?.slice(0, 3).forEach((slot, index) => {
      view.setUint32(224 + index * 4, slot.source, true)
      view.setUint32(236 + index * 4, slot.destination, true)
      view.setFloat32(248 + index * 4, slot.amount, true)
    })
    view.setFloat32(260, state.pitchBendRange ?? 2, true)
    view.setUint32(264, state.notePitchBend === false ? 0 : 1, true)
    view.setFloat32(268, state.transpose ?? 0, true)

    return { state: output }
  }

  if (state.kind === 'granular') {
    const output = new Uint8Array(112)
    const view = new DataView(output.buffer)
    view.setUint32(0, state.version, true)
    view.setBigUint64(4, state.assetId === '' ? 0n : resolveAssetHandle(state.assetId), true)
    view.setUint32(12, state.seed, true)
    view.setUint32(16, state.maxGrains, true)
    view.setFloat32(20, state['shape'], true)
    view.setUint32(24, state.freeze ? 1 : 0, true)
    const values = [state.grainSizeMs, state.densityHz, state.position, state.spray, state.pitchSemitones, state.reverseProbability, state.stereoSpread]
    values.forEach((value, index) => view.setFloat32(28 + index * 4, value, true))
    view.setUint32(56, state.rootNote ?? 60, true)
    const levels = [state.volumeDb ?? 0, state.ampAttackMs ?? 1, state.ampDecayMs ?? 0, state.ampSustain ?? 1, state.ampReleaseMs ?? 50, state.keyFollow ?? 1, state.velocityToVolume ?? 1]
    levels.forEach((value, index) => view.setFloat32(60 + index * 4, value, true))
    view.setFloat32(88, state.jitter ?? 0, true)
    view.setUint32(92, state.scan ? 1 : 0, true)
    view.setFloat32(96, state.scanSpeed ?? 1, true)
    view.setFloat32(100, state.scanDistance ?? 0.25, true)
    view.setUint32(104, state.scanLoop === false ? 0 : 1, true)
    view.setUint32(108, state.hiQuality === false ? 0 : 1, true)

    return { state: output }
  }

  const binaryState = new Uint8Array(92)
  const stateView = new DataView(binaryState.buffer)
  stateView.setUint32(0, state.version, true)
  stateView.setUint32(4, state.zones.length, true)
  ;[state.ampAttackMs, state.ampDecayMs, state.ampSustain, state.ampReleaseMs].forEach((value, index) => stateView.setFloat32(8 + index * 4, value, true))
  stateView.setUint32(24, state.filterEnabled ? 1 : 0, true)
  stateView.setUint32(28, state.filterMode === 'lowpass' ? 0 : state.filterMode === 'highpass' ? 1 : state.filterMode === 'bandpass' ? 2 : 3, true)
  stateView.setFloat32(32, state.filterCutoffHz, true)
  stateView.setFloat32(36, state.filterResonance, true)
  stateView.setFloat32(40, state.filterEnvelopeAmount, true)
  stateView.setFloat32(44, state.filterAttackMs, true)
  stateView.setFloat32(48, state.filterDecayMs, true)
  stateView.setFloat32(52, state.filterSustain, true)
  stateView.setFloat32(56, state.filterReleaseMs, true)
  stateView.setUint32(60, state.lfoEnabled ? 1 : 0, true)
  stateView.setFloat32(64, state.lfoRateHz, true)
  stateView.setFloat32(68, state.lfoPitchCents, true)
  stateView.setFloat32(72, state.lfoFilterHz, true)
  stateView.setFloat32(76, state.lfoAmplitude, true)
  stateView.setFloat32(80, state.lfoPan, true)
  stateView.setUint32(84, state.retrigger ? 1 : 0, true)
  stateView.setUint32(88, state.interpolation === 'normal' ? 0 : state.interpolation === 'good' ? 1 : 2, true)
  const zones = new Uint8Array(state.zones.length * 104)
  const zoneView = new DataView(zones.buffer)
  state.zones.forEach((zone, index) => {
    const offset = index * 104
    zoneView.setBigUint64(offset, resolveAssetHandle(zone.assetId), true)
    const integers = [zone.keyLow, zone.keyHigh, zone.velocityLow, zone.velocityHigh, zone.rootNote]
    integers.forEach((value, integerIndex) => zoneView.setUint32(offset + 8 + integerIndex * 4, value, true))
    zoneView.setFloat32(offset + 28, zone.tuneCents, true)
    zoneView.setFloat32(offset + 32, zone.gain, true)
    zoneView.setFloat32(offset + 36, zone.pan, true)
    const tail = [zone.roundRobinGroup, zone.roundRobinIndex, zone.playbackMode === 'one-shot' ? 0 : zone.playbackMode === 'forward-loop' ? 1 : 2, zone.startFrame, zone.endFrame, zone.loopStartFrame, zone.loopEndFrame, zone.crossfadeFrameCount, zone.chokeGroup]
    tail.forEach((value, integerIndex) => zoneView.setUint32(offset + 40 + integerIndex * 4, value, true))
    zoneView.setUint32(offset + 76, zone.envelopeMode === 'trigger' ? 1 : 0, true)
    // A pad's own envelope (an infinite Hold is +Infinity), then Vel > Vol as a floor, Reverse and the AHD flag.
    const envelope = zone.padEnvelope
    zoneView.setFloat32(offset + 80, envelope?.attackMs ?? 0, true)
    zoneView.setFloat32(offset + 84, envelope === undefined ? 0 : envelope.holdMs ?? Infinity, true)
    zoneView.setFloat32(offset + 88, envelope?.decayMs ?? 0, true)
    zoneView.setFloat32(offset + 92, zone.velocityFloor ?? 0, true)
    zoneView.setUint32(offset + 96, zone.reverse ? 1 : 0, true)
    zoneView.setUint32(offset + 100, envelope === undefined ? 0 : 1, true)
  })

  return { state: binaryState, zones }
}

export const isAudioCoreGranularState = <Value>(value: Value): value is Value & AudioCoreGranularState =>
  isRecord(value)
  && hasOnlyKeys(value, ['version', 'kind', 'voiceCapacity', 'outputLayout', 'parameterTargets', 'assetId', 'seed', 'maxGrains', 'shape', 'freeze', 'grainSizeMs', 'densityHz', 'position', 'spray', 'pitchSemitones', 'reverseProbability', 'stereoSpread', 'jitter', 'scan', 'scanSpeed', 'scanDistance', 'scanLoop', 'hiQuality', 'rootNote', 'volumeDb', 'ampAttackMs', 'ampDecayMs', 'ampSustain', 'ampReleaseMs', 'keyFollow', 'velocityToVolume'])
  && value.version === audioCoreContractVersion
  && value.kind === 'granular'
  && isInstrumentParameterTargets(value.parameterTargets, granularParameterRegistry)
  && isJsonNumber(value.voiceCapacity) && Number.isSafeInteger(value.voiceCapacity) && value.voiceCapacity >= 1 && value.voiceCapacity <= audioCoreMaxInstrumentVoices
  && value.outputLayout === 'stereo'
  && isJsonString(value.assetId)
  && isJsonNumber(value.seed) && Number.isSafeInteger(value.seed) && value.seed > 0 && value.seed <= 0xffffffff
  && isJsonNumber(value.maxGrains) && Number.isSafeInteger(value.maxGrains) && value.maxGrains >= 1 && value.maxGrains <= audioCoreMaxGranularGrains
  && isFiniteNumber(value['shape']) && value['shape'] >= 0 && value['shape'] <= 1
  && isJsonBoolean(value.freeze)
  && isFiniteNumber(value.grainSizeMs) && value.grainSizeMs >= 5 && value.grainSizeMs <= 1000
  && isFiniteNumber(value.densityHz) && value.densityHz >= 0.25 && value.densityHz <= 200
  && isFiniteNumber(value.position) && value.position >= 0 && value.position <= 1
  && isFiniteNumber(value.spray) && value.spray >= 0 && value.spray <= 2
  && isFiniteNumber(value.pitchSemitones) && value.pitchSemitones >= -48 && value.pitchSemitones <= 48
  && isFiniteNumber(value.reverseProbability) && value.reverseProbability >= 0 && value.reverseProbability <= 1
  && isFiniteNumber(value.stereoSpread) && value.stereoSpread >= 0 && value.stereoSpread <= 1
  && (value.jitter === undefined || isBoundedFloat(value.jitter, 0, 1))
  && (value.scan === undefined || isJsonBoolean(value.scan))
  && (value.scanSpeed === undefined || isBoundedFloat(value.scanSpeed, 0, 4))
  && (value.scanDistance === undefined || isBoundedFloat(value.scanDistance, 0, 1))
  && (value.scanLoop === undefined || isJsonBoolean(value.scanLoop))
  && (value.hiQuality === undefined || isJsonBoolean(value.hiQuality))
  && (value.rootNote === undefined || (isFiniteNumber(value.rootNote) && Number.isInteger(value.rootNote) && value.rootNote >= 0 && value.rootNote <= 127))
  && (value.volumeDb === undefined || isBoundedFloat(value.volumeDb, -60, 12))
  && (value.ampAttackMs === undefined || isBoundedFloat(value.ampAttackMs, 0, 60_000))
  && (value.ampDecayMs === undefined || isBoundedFloat(value.ampDecayMs, 0, 60_000))
  && (value.ampSustain === undefined || isBoundedFloat(value.ampSustain, 0, 1))
  && (value.ampReleaseMs === undefined || isBoundedFloat(value.ampReleaseMs, 0, 60_000))
  && (value.keyFollow === undefined || isBoundedFloat(value.keyFollow, 0, 1))
  && (value.velocityToVolume === undefined || isBoundedFloat(value.velocityToVolume, 0, 1))

const isAudioCoreSynthOscillator = <Value>(
  value: Value,
): value is Value & NonNullable<AudioCoreSynthState['oscillators']>[number] => (
  isRecord(value)
  && hasOnlyKeys(value, ['enabled', 'waveform', 'level', 'octave', 'semitone', 'detuneCents', 'morph'])
  && isJsonBoolean(value.enabled)
  && isJsonNumber(value.waveform) && [0, 1, 2, 3].includes(value.waveform)
  && isBoundedFloat(value.level, 0, 1)
  && isJsonNumber(value.octave) && Number.isInteger(value.octave) && value.octave >= -3 && value.octave <= 3
  && isJsonNumber(value.semitone) && Number.isInteger(value.semitone) && value.semitone >= -12 && value.semitone <= 12
  && isBoundedFloat(value.detuneCents, -100, 100)
  && isBoundedFloat(value.morph, 0, 1)
)

const isAudioCoreSynthModulationSlot = <Value>(value: Value): boolean => (
  isRecord(value) && hasOnlyKeys(value, ['source', 'destination', 'amount'])
  && isJsonNumber(value.source) && [0, 1, 2, 3, 4, 5, 6].includes(value.source)
  && isJsonNumber(value.destination) && Number.isInteger(value.destination) && value.destination >= 0 && value.destination <= 10
  && isBoundedFloat(value.amount, -1, 1)
)

export const isAudioCoreSynthState = <Value>(value: Value): value is Value & AudioCoreSynthState => {
  if (!isRecord(value) || !hasOnlyKeys(value, [
    'version', 'kind', 'voiceCapacity', 'outputLayout', 'parameterTargets', 'oscillators', 'hiQuality',
    'voiceMode', 'legato', 'retrigger', 'glideMs', 'thickness', 'spread', 'strength', 'drift', 'noiseEnabled', 'noiseLevel', 'filterEnabled', 'filterMode', 'filterSlope', 'filterCutoffHz',
    'filterResonance', 'filterHighpassHz', 'filterKeyTracking', 'filterEnvelopeAmountOctaves', 'filterAttackMs',
    'filterDecayMs', 'filterSustain', 'filterReleaseMs', 'ampAttackMs', 'ampDecayMs',
    'ampSustain', 'ampReleaseMs', 'lfoEnabled', 'lfoWaveform', 'lfoSync', 'lfoDivision', 'lfoRetrigger', 'velocityToVolume', 'modulation', 'pitchBendRange', 'notePitchBend', 'transpose', 'lfoRateHz', 'lfoPitchCents',
    'lfoFilterOctaves', 'lfoAmplitude', 'lfoPan', 'outputGain', 'outputPan',
  ])) return false
  const complete = value.oscillators !== undefined
  const oscillators = value.oscillators

  if (value.version !== audioCoreContractVersion || value.kind !== 'synth'
    || !isJsonNumber(value.voiceCapacity) || !Number.isSafeInteger(value.voiceCapacity)
    || value.voiceCapacity < 1 || value.voiceCapacity > audioCoreMaxInstrumentVoices
    || value.outputLayout !== 'stereo') return false

  if (complete && (
    !Array.isArray(value.oscillators) || value.oscillators.length !== 2
    || !isJsonBoolean(value.hiQuality)
    || !isJsonNumber(value.voiceMode) || ![0, 1, 2, 3].includes(value.voiceMode)
    || !isJsonBoolean(value.legato) || !isJsonBoolean(value.retrigger)
    || !isBoundedFloat(value.glideMs, 0, 5_000)
    || !isBoundedFloat(value.thickness, 0, 1) || !isBoundedFloat(value.spread, 0, 1)
    || !isBoundedFloat(value.strength, 0, 1) || !isBoundedFloat(value.drift, 0, 1)
    || !isJsonBoolean(value.noiseEnabled) || !isFiniteNumber(value.noiseLevel)
    || !isJsonBoolean(value.filterEnabled) || !isJsonNumber(value.filterMode) || ![0, 1, 2, 3].includes(value.filterMode)
    || !isJsonNumber(value.filterSlope) || ![0, 1].includes(value.filterSlope)
    || !isBoundedFloat(value.filterCutoffHz, 20, 20_000)
    || !isBoundedFloat(value.filterResonance, 0, 1)
    || !isBoundedFloat(value.filterHighpassHz, 20, 20_000)
    || !isBoundedFloat(value.filterKeyTracking, 0, 1)
    || !isBoundedFloat(value.filterEnvelopeAmountOctaves, -6, 6)
    || !isBoundedFloat(value.filterAttackMs, 0, 60_000)
    || !isBoundedFloat(value.filterDecayMs, 0, 60_000)
    || !isBoundedFloat(value.filterSustain, 0, 1)
    || !isBoundedFloat(value.filterReleaseMs, 0, 60_000)
    || !isBoundedFloat(value.ampAttackMs, 0, 60_000)
    || !isBoundedFloat(value.ampDecayMs, 0, 60_000)
    || !isBoundedFloat(value.ampSustain, 0, 1)
    || !isBoundedFloat(value.ampReleaseMs, 0, 60_000)
    || !isJsonBoolean(value.lfoEnabled)
    || !isJsonNumber(value.lfoWaveform) || ![0, 1, 2, 3, 4, 5, 6].includes(value.lfoWaveform)
    || !isJsonBoolean(value.lfoSync) || !isJsonBoolean(value.lfoRetrigger)
    || !isJsonNumber(value.lfoDivision) || !Number.isInteger(value.lfoDivision) || value.lfoDivision < 0 || value.lfoDivision > 15
    || !isBoundedFloat(value.velocityToVolume, 0, 1)
    || !isBoundedFloat(value.pitchBendRange, 0, 48) || !isBoundedFloat(value.transpose, -48, 48) || !isJsonBoolean(value.notePitchBend)
    || !Array.isArray(value.modulation) || value.modulation.length !== 3 || !value.modulation.every(isAudioCoreSynthModulationSlot)
    || !isBoundedFloat(value.lfoRateHz, 0.01, 100)
    || !isBoundedFloat(value.lfoPitchCents, -1_200, 1_200)
    || !isBoundedFloat(value.lfoFilterOctaves, -6, 6)
    || !isBoundedFloat(value.lfoAmplitude, 0, 1)
    || !isBoundedFloat(value.lfoPan, 0, 1)
    || !isBoundedFloat(value.outputGain, 0, 1.5)
    || !isBoundedFloat(value.outputPan, -1, 1))) return false

  if (complete && Array.isArray(oscillators) && !oscillators.every((oscillator) => (
    isAudioCoreSynthOscillator(oscillator)
  ))) return false

  return isInstrumentParameterTargets(value.parameterTargets, synthParameterRegistry)
}

/**
 * Versioned, portable graph metadata. Processor latency is declared by the
 * TypeScript routing authority during projection; backends consume this value
 * and never infer project effect timing themselves.
 */
export type AudioCoreGraphProcessorDto = {
  /** Stable control-plane identity; the audio ABI only consumes its mapping. */
  id: string
  /** Generated processor kind, never a user-facing display name. */
  kind: string
  /** Stable generated numeric kind id consumed by native and Wasm ABIs. */
  kindId: number
  instanceId: number
  /** The kind's schema version in the generated processor registry. */
  stateVersion: number
  /** Bounded canonical state payload; no JSON is decoded on the render path. */
  state: Uint8Array
  parameterTargets: readonly AudioCoreProcessorParameterTarget[]
  latencyFrames: number
  tailFrames: number
  /** Explicit continuation semantics; omitted means the legacy finite form. */
  tailKind?: 'finite' | 'unbounded'
  bypassed: boolean
}

export type AudioCoreProcessorParameterTarget = {
  id: string
  target: number
}

export const audioCoreMaxProcessorsPerNode = 32
export const audioCoreMaxGraphProcessors = 512
const audioCoreMaxProcessorStateBytes = 512
export const audioCoreMaxProcessorParameterTargets = 64
const audioCoreProcessorStateEnvelopeBytes = 40

export type AudioCoreProcessorStateEnvelope = {
  kindId: number
  schemaVersion: number
  state: Uint8Array
  instanceId: number
  bypassed: boolean
  inputLayout: AudioCoreGraphLayout
  outputLayout: AudioCoreGraphLayout
  latencyFrames: number
  tailFrames: number
  parameterTargets: readonly AudioCoreProcessorParameterTarget[]
}

export const encodeAudioCoreProcessorStateEnvelope = (envelope: AudioCoreProcessorStateEnvelope): Uint8Array => {
  if (!isAudioCoreProcessorStateEnvelope(envelope)) throw new Error('Invalid audio-core processor state envelope.')
  const output = new Uint8Array(audioCoreProcessorStateEnvelopeBytes + envelope.state.byteLength + envelope.parameterTargets.length * 4)
  const view = new DataView(output.buffer)
  view.setUint32(0, envelope.kindId, true)
  view.setUint32(4, envelope.schemaVersion, true)
  view.setUint32(8, envelope.state.byteLength, true)
  view.setUint32(12, envelope.instanceId, true)
  view.setUint32(16, envelope.bypassed ? 1 : 0, true)
  view.setUint32(20, envelope.inputLayout === 'mono' ? 1 : 2, true)
  view.setUint32(24, envelope.outputLayout === 'mono' ? 1 : 2, true)
  view.setUint32(28, envelope.parameterTargets.length, true)
  view.setUint32(32, envelope.latencyFrames, true)
  view.setUint32(36, envelope.tailFrames, true)
  output.set(envelope.state, audioCoreProcessorStateEnvelopeBytes)
  envelope.parameterTargets.forEach((target, index) => view.setUint32(audioCoreProcessorStateEnvelopeBytes + envelope.state.byteLength + index * 4, target.target, true))

  return output
}

export const decodeAudioCoreProcessorStateEnvelope = (input: Uint8Array): AudioCoreProcessorStateEnvelope => {
  if (input.byteLength < audioCoreProcessorStateEnvelopeBytes) throw new Error('Audio-core processor state envelope is truncated.')
  const view = new DataView(input.buffer, input.byteOffset, input.byteLength)
  const stateBytes = view.getUint32(8, true)
  const parameterCount = view.getUint32(28, true)

  if (stateBytes > audioCoreMaxProcessorStateBytes || parameterCount > audioCoreMaxProcessorParameterTargets
    || input.byteLength !== audioCoreProcessorStateEnvelopeBytes + stateBytes + parameterCount * 4) throw new Error('Audio-core processor state envelope has invalid bounds.')

  const envelope: AudioCoreProcessorStateEnvelope = {
    kindId: view.getUint32(0, true),
    schemaVersion: view.getUint32(4, true),
    state: input.slice(audioCoreProcessorStateEnvelopeBytes, audioCoreProcessorStateEnvelopeBytes + stateBytes),
    instanceId: view.getUint32(12, true),
    bypassed: view.getUint32(16, true) === 1,
    inputLayout: view.getUint32(20, true) === 1 ? 'mono' : 'stereo',
    outputLayout: view.getUint32(24, true) === 1 ? 'mono' : 'stereo',
    latencyFrames: view.getUint32(32, true),
    tailFrames: view.getUint32(36, true),
    parameterTargets: Array.from({ length: parameterCount }, (_, index) => ({
      id: '',
      target: view.getUint32(audioCoreProcessorStateEnvelopeBytes + stateBytes + index * 4, true),
    })),
  }

  if (!isAudioCoreProcessorStateEnvelope(envelope)) throw new Error('Audio-core processor state envelope is invalid.')

  return envelope
}

export const encodeUtilityProcessorState = (state: UtilityProcessorState): Uint8Array => {
  const output = new Uint8Array(64)
  const view = new DataView(output.buffer)
  view.setUint32(0, state.enabled ? 1 : 0, true)
  view.setFloat32(4, state.gainDb, true)
  view.setUint32(8, state.phaseLeft ? 1 : 0, true)
  view.setUint32(12, state.phaseRight ? 1 : 0, true)
  view.setUint32(16, state.inputMode === 'mono-sum' ? 1 : 0, true)
  view.setFloat32(20, state.balance, true)
  view.setFloat32(24, state.width, true)
  view.setUint32(28, state.matrix === 'mid-side-encode' ? 1 : state.matrix === 'mid-side-decode' ? 2 : 0, true)
  view.setUint32(32, state.channelMode === 'left' ? 1 : state.channelMode === 'right' ? 2 : state.channelMode === 'swap' ? 3 : 0, true)
  view.setUint32(36, state.dcBlock ? 1 : 0, true)
  view.setUint32(40, state.mute ? 1 : 0, true)
  view.setUint32(44, state.widthMode === 'mid-side' ? 1 : 0, true)
  view.setFloat32(48, state.midSide, true)
  view.setUint32(52, state.bassMono ? 1 : 0, true)
  view.setFloat32(56, state.bassMonoHz, true)
  view.setUint32(60, state.bassMonoAudition ? 1 : 0, true)

  return output
}

export const encodeAutoFilterProcessorState = (state: AutoFilterProcessorState): Uint8Array => {
  const output = new Uint8Array(92)
  const view = new DataView(output.buffer)
  view.setUint32(0, state.enabled ? 1 : 0, true)
  view.setUint32(4, state.mode === 'highpass' ? 1 : state.mode === 'bandpass' ? 2 : state.mode === 'notch' ? 3 : state.mode === 'peak' ? 4 : 0, true)
  view.setUint32(8, state.hiQuality ? 1 : 0, true)
  view.setFloat32(12, state.frequencyHz, true)
  view.setFloat32(16, state.resonance, true)
  view.setFloat32(20, state.driveDb, true)
  view.setFloat32(24, state.mix, true)
  view.setFloat32(28, state.envelope.amountOctaves, true)
  view.setFloat32(32, state.envelope.attackMs, true)
  view.setFloat32(36, state.envelope.releaseMs, true)
  view.setUint32(40, Math.max(0, autoFilterWaveforms.indexOf(state.lfo.waveform)), true)
  view.setFloat32(44, state.lfo.rateHz, true)
  view.setFloat32(48, state.lfo.depthOctaves, true)
  view.setFloat32(52, state.lfo.phaseOffset, true)
  view.setFloat32(56, state.lfo.stereoPhase, true)
  view.setUint32(60, state.slope === 24 ? 1 : 0, true)
  view.setFloat32(64, state.outputDb, true)
  view.setUint32(68, state.clip ? 1 : 0, true)
  view.setUint32(72, state.envelope.hold ? 1 : 0, true)
  view.setUint32(76, state.envelope.link ? 1 : 0, true)
  view.setUint32(80, state.lfo.sync ? 1 : 0, true)
  view.setUint32(84, state.lfo.division, true)
  view.setUint32(88, state.lfo.stereoMode === 'spin' ? 1 : 0, true)

  return output
}

export const encodeLoFiProcessorState = (state: LoFiProcessorState): Uint8Array => {
  const output = new Uint8Array(52)
  const view = new DataView(output.buffer)
  view.setUint32(0, state.enabled ? 1 : 0, true)
  view.setUint32(4, Math.round(state.bitDepth), true)
  view.setFloat32(8, state.sampleRateHz, true)
  view.setFloat32(12, state.jitter, true)
  view.setFloat32(16, state.noiseDb, true)
  view.setUint32(20, state.quantization === 'floor' ? 1 : state.quantization === 'truncate' ? 2 : 0, true)
  view.setUint32(24, state.dither === 'rectangular' ? 1 : state.dither === 'triangular' ? 2 : 0, true)
  view.setFloat32(28, state.mix, true)
  view.setUint32(32, Math.max(1, Math.round(state.seed)) >>> 0, true)
  view.setUint32(36, state.preFilter ? 1 : 0, true)
  view.setUint32(40, state.postFilter ? 1 : 0, true)
  view.setUint32(44, state.dcCorrection ? 1 : 0, true)
  view.setUint32(48, state.subSampleClock ? 1 : 0, true)

  return output
}

const saturatorCurveIds: Readonly<Record<SaturatorProcessorState['curve'], number>> = {
  soft: 0, medium: 1, hard: 2, clip: 3, analog: 4, sine: 5, bass: 6, fold: 7, warp: 8,
}

export const encodeSaturatorProcessorState = (state: SaturatorProcessorState): Uint8Array => {
  const output = new Uint8Array(60)
  const view = new DataView(output.buffer)
  view.setUint32(0, state.enabled ? 1 : 0, true)
  view.setUint32(4, state.hiQuality ? 1 : 0, true)
  view.setUint32(8, saturatorCurveIds[state.curve], true)
  view.setUint32(12, state.color ? 1 : 0, true)
  view.setUint32(16, state.postClip === 'soft' ? 1 : state.postClip === 'hard' ? 2 : 0, true)
  view.setFloat32(20, state.driveDb, true)
  view.setFloat32(24, state.outputDb, true)
  view.setFloat32(28, state.dryWet, true)
  view.setFloat32(32, state.colorFrequencyHz, true)
  view.setFloat32(36, state.colorWidth, true)
  view.setFloat32(40, state.colorLowDb, true)
  view.setFloat32(44, state.colorHighDb, true)
  view.setFloat32(48, state.bassThresholdDb, true)
  view.setFloat32(52, state.warpDepth, true)
  view.setFloat32(56, state.warpPeriod, true)

  return output
}

export const encodeEqProcessorState = (state: EqProcessorState): Uint8Array => {
  if (state.bands.length !== 16) throw new Error('Portable EQ requires exactly sixteen bands.')
  const output = new Uint8Array(408)
  const view = new DataView(output.buffer)
  view.setUint32(0, state.enabled ? 1 : 0, true)
  view.setUint32(4, eqChannelModeId(state.channelMode), true)
  view.setUint32(8, state.adaptiveQ ? 1 : 0, true)
  view.setUint32(12, state.highQuality ? 1 : 0, true)
  view.setFloat32(16, state.scale, true)
  view.setFloat32(20, state.outputDb, true)
  state.bands.forEach((band, index) => {
    const offset = 24 + index * 24
    view.setUint32(offset, band.enabled ? 1 : 0, true)
    view.setUint32(offset + 4, eqBandTypeId(band.type), true)
    view.setFloat32(offset + 8, band.frequency, true)
    view.setFloat32(offset + 12, band.gainDb, true)
    view.setFloat32(offset + 16, band.q, true)
  })

  return output
}

const encodeDelayModulationProcessorState = (state: DelayModulationProcessorState, modeId: number): Uint8Array => {
  const output = new Uint8Array(52)
  const view = new DataView(output.buffer)
  view.setUint32(0, state.enabled ? 1 : 0, true)
  view.setFloat32(4, state.delayMs, true)
  view.setFloat32(8, state.depthMs, true)
  view.setFloat32(12, state.rateHz, true)
  view.setFloat32(16, state.feedback, true)
  view.setFloat32(20, state.stereoPhase, true)
  view.setFloat32(24, state.mix, true)
  view.setUint32(28, modeId, true)
  view.setUint32(32, modulationWaveformId(state.waveform), true)
  view.setUint32(36, state.safeBass ? 1 : 0, true)
  view.setFloat32(40, state.safeBassHz, true)
  view.setFloat32(44, state.width, true)
  view.setFloat32(48, state.outputDb, true)

  return output
}

export const encodeChorusProcessorState = (state: DelayModulationProcessorState): Uint8Array =>
  encodeDelayModulationProcessorState(state, state.mode === 'vibrato' ? 1 : state.mode === 'vintage' ? 2 : 0)

export const encodeFlangerProcessorState = (state: DelayModulationProcessorState): Uint8Array =>
  encodeDelayModulationProcessorState(state, state.mode === 'throughZero' ? 1 : 0)

export const encodePhaserProcessorState = (state: PhaserProcessorState): Uint8Array => {
  const output = new Uint8Array(56)
  const view = new DataView(output.buffer)
  view.setUint32(0, state.enabled ? 1 : 0, true)
  view.setUint32(4, state.stages, true)
  view.setFloat32(8, state.centerHz, true)
  view.setFloat32(12, state.depthOctaves, true)
  view.setFloat32(16, state.rateHz, true)
  view.setFloat32(20, state.feedback, true)
  view.setFloat32(24, state.stereoPhase, true)
  view.setFloat32(28, state.mix, true)
  view.setUint32(32, modulationWaveformId(state.waveform), true)
  view.setUint32(36, state.safeBass ? 1 : 0, true)
  view.setFloat32(40, state.spreadOctaves, true)
  view.setFloat32(44, state.blend, true)
  view.setFloat32(48, state.safeBassHz, true)
  view.setFloat32(52, state.outputDb, true)

  return output
}

const encodeAmplitudeModulationProcessorState = (state: AmplitudeModulationProcessorState): Uint8Array => {
  const output = new Uint8Array(40)
  const view = new DataView(output.buffer)
  view.setUint32(0, state.enabled ? 1 : 0, true)
  view.setUint32(4, modulationWaveformId(state.waveform), true)
  view.setFloat32(8, state.rateHz, true)
  view.setFloat32(12, state.depth, true)
  view.setFloat32(16, state['shape'], true)
  view.setFloat32(20, state.phase, true)
  view.setUint32(24, state.sync ? 1 : 0, true)
  view.setUint32(28, state.division, true)
  view.setUint32(32, state.invert ? 1 : 0, true)
  view.setFloat32(36, state.stereoPhase, true)

  return output
}

export const encodeTremoloProcessorState = encodeAmplitudeModulationProcessorState
export const encodeAutoPanProcessorState = encodeAmplitudeModulationProcessorState

export const encodeEnsembleProcessorState = (state: EnsembleProcessorState): Uint8Array => {
  const output = new Uint8Array(56)
  const view = new DataView(output.buffer)
  view.setUint32(0, state.enabled ? 1 : 0, true)
  view.setUint32(4, state.voices, true)
  view.setFloat32(8, state.delayMs, true)
  view.setFloat32(12, state.depthMs, true)
  view.setFloat32(16, state.rateHz, true)
  view.setFloat32(20, state.spread, true)
  view.setFloat32(24, state.mix, true)
  view.setUint32(28, modulationWaveformId(state.waveform), true)
  view.setUint32(32, state.safeBass ? 1 : 0, true)
  view.setFloat32(36, state.fastDepthMs, true)
  view.setFloat32(40, state.fastRateHz, true)
  view.setFloat32(44, state.safeBassHz, true)
  view.setFloat32(48, state.width, true)
  view.setFloat32(52, state.outputDb, true)

  return output
}

export const encodeGateProcessorState = (state: GateProcessorState): Uint8Array => {
  const output = new Uint8Array(76)
  const view = new DataView(output.buffer)
  view.setUint32(0, state.enabled ? 1 : 0, true)
  view.setUint32(4, state.mode === 'expander' ? 1 : 0, true)
  view.setFloat32(8, state.thresholdDb, true)
  view.setFloat32(12, state.ratio, true)
  view.setFloat32(16, state.attackMs, true)
  view.setFloat32(20, state.holdMs, true)
  view.setFloat32(24, state.releaseMs, true)
  view.setFloat32(28, state.hysteresisDb, true)
  view.setFloat32(32, state.rangeDb, true)
  view.setFloat32(36, state.lookaheadMs, true)
  view.setUint32(40, state.detector === 'rms' ? 1 : 0, true)
  view.setFloat32(44, state.link, true)
  view.setUint32(48, state.sidechain.enabled ? 1 : 0, true)
  view.setFloat32(52, state.sidechain.frequencyHz, true)
  view.setFloat32(56, state.sidechain.q, true)
  view.setUint32(60, state.flip ? 1 : 0, true)
  view.setUint32(64, state.sidechain.filterType === 'lowpass' ? 1 : state.sidechain.filterType === 'bandpass' ? 2 : 0, true)
  view.setFloat32(68, state.sidechain.gainDb, true)
  view.setFloat32(72, state.sidechain.mix, true)

  return output
}

export const encodeCompressorProcessorState = (state: CompressorProcessorState): Uint8Array => {
  const output = new Uint8Array(76)
  const view = new DataView(output.buffer)
  view.setUint32(0, state.enabled ? 1 : 0, true)
  view.setFloat32(4, state.thresholdDb, true)
  view.setFloat32(8, state.ratio, true)
  view.setFloat32(12, state.attackMs, true)
  view.setFloat32(16, state.releaseMs, true)
  view.setUint32(20, state.autoRelease ? 1 : 0, true)
  view.setFloat32(24, state.makeupDb, true)
  view.setFloat32(28, state.outputDb, true)
  view.setFloat32(32, state.dryWet, true)
  view.setFloat32(36, state.kneeDb, true)
  view.setFloat32(40, state.lookaheadMs, true)
  view.setUint32(44, state.detectorMode === 'rms' ? 1 : 0, true)
  view.setUint32(48, state.dynamicsMode === 'expand' ? 1 : 0, true)
  view.setUint32(52, state.envelopeCurve === 'linear' ? 1 : 0, true)
  view.setUint32(56, state.sidechain.enabled ? 1 : 0, true)
  view.setUint32(60, state.sidechain.filterType === 'lowpass' ? 1 : state.sidechain.filterType === 'bandpass' ? 2 : 0, true)
  view.setFloat32(64, state.sidechain.frequencyHz, true)
  view.setFloat32(68, state.sidechain.q, true)
  view.setUint32(72, state.autoMakeup ? 1 : 0, true)

  return output
}

export const encodeLimiterProcessorState = (state: LimiterProcessorState): Uint8Array => {
  const output = new Uint8Array(28)
  const view = new DataView(output.buffer)
  view.setUint32(0, state.enabled ? 1 : 0, true)
  view.setFloat32(4, state.ceilingDbtp, true)
  view.setFloat32(8, state.releaseMs, true)
  view.setFloat32(12, state.lookaheadMs, true)
  view.setFloat32(16, state.link, true)
  view.setUint32(20, state.autoRelease ? 1 : 0, true)
  view.setFloat32(24, state.gainDb, true)

  return output
}

export const encodeDelayProcessorState = (state: DelayProcessorState): Uint8Array => {
  const output = new Uint8Array(80)
  const view = new DataView(output.buffer)
  const feel = (value: DelayFeel) => (value === 'dotted' ? 1 : value === 'triplet' ? 2 : 0)
  view.setUint32(0, state.enabled ? 1 : 0, true)
  view.setUint32(4, state.link ? 1 : 0, true)
  view.setUint32(8, state.pingPong ? 1 : 0, true)
  view.setUint32(12, state.freeze ? 1 : 0, true)
  view.setUint32(16, state.filterEnabled ? 1 : 0, true)
  view.setUint32(20, state.smoothing === 'fade' ? 1 : state.smoothing === 'jump' ? 2 : 0, true)
  view.setUint32(24, state.syncLeft ? 1 : 0, true)
  view.setUint32(28, state.syncRight ? 1 : 0, true)
  view.setUint32(32, delayDivisions.indexOf(state.divisionLeft), true)
  view.setUint32(36, delayDivisions.indexOf(state.divisionRight), true)
  view.setUint32(40, feel(state.feelLeft), true)
  view.setUint32(44, feel(state.feelRight), true)
  view.setFloat32(48, state.timeLeftMs, true)
  view.setFloat32(52, state.timeRightMs, true)
  view.setFloat32(56, state.offsetLeftPercent, true)
  view.setFloat32(60, state.offsetRightPercent, true)
  view.setFloat32(64, state.feedback, true)
  view.setFloat32(68, state.dryWet, true)
  view.setFloat32(72, state.filterHz, true)
  view.setFloat32(76, state.filterWidth, true)

  return output
}

export const encodeReverbProcessorState = (state: ReverbProcessorState): Uint8Array => {
  const output = new Uint8Array(124)
  const view = new DataView(output.buffer)
  view.setUint32(0, state.enabled ? 1 : 0, true)
  view.setFloat32(4, state.wet, true)
  view.setFloat32(8, state.decaySec, true)
  view.setFloat32(12, state.preDelayMs, true)
  view.setFloat32(16, state.reflections, true)
  view.setUint32(20, state.reflectionSpin ? 1 : 0, true)
  view.setFloat32(24, state.reflectionModAmountMs, true)
  view.setFloat32(28, state.reflectionModRateHz, true)
  view.setFloat32(32, state['reflectionShape'], true)
  view.setFloat32(36, state.diffuse, true)
  view.setFloat32(40, state.size, true)
  view.setFloat32(44, state.diffusion, true)
  view.setUint32(48, state.density === 'low' ? 1 : state.density === 'mid' ? 2 : state.density === 'high' ? 3 : 0, true)
  view.setFloat32(52, state.lowCutHz, true)
  view.setFloat32(56, state.highCutHz, true)
  view.setFloat32(60, state.lowShelfHz, true)
  view.setFloat32(64, state.highShelfHz, true)
  view.setFloat32(68, state.stereoWidth, true)
  view.setUint32(72, state.smooth === 'slow' ? 1 : state.smooth === 'fast' ? 2 : 0, true)
  view.setUint32(76, state.freeze ? 1 : 0, true)
  view.setUint32(80, state.flat ? 1 : 0, true)
  view.setUint32(84, state.cut ? 1 : 0, true)
  view.setUint32(88, state.chorus ? 1 : 0, true)
  view.setFloat32(92, state.chorusAmountMs, true)
  view.setFloat32(96, state.chorusRateHz, true)
  view.setUint32(100, state.lowShelfOn ? 1 : 0, true)
  view.setUint32(104, state.highShelfOn ? 1 : 0, true)
  view.setFloat32(108, state.lowShelfDb, true)
  view.setFloat32(112, state.highShelfDb, true)
  view.setUint32(116, state.lowCutOn ? 1 : 0, true)
  view.setUint32(120, state.highCutOn ? 1 : 0, true)

  return output
}

export const encodeSpectralProcessorState = (state: SpectralProcessorState): Uint8Array => {
  const output = new Uint8Array(64)
  const view = new DataView(output.buffer)
  view.setUint32(0, state.enabled ? 1 : 0, true)
  view.setUint32(4, state.fftSize, true)
  view.setUint32(8, state.overlap, true)
  view.setUint32(12, state.mode === 'gate' ? 1 : state.mode === 'morph' ? 2 : state.mode === 'shift-blur' ? 3 : state.mode === 'hpss' ? 4 : state.mode === 'noise-reduce' ? 5 : 0, true)
  view.setFloat32(16, state.freeze, true)
  view.setFloat32(20, state.gateThresholdDb, true)
  view.setFloat32(24, state.gateAttackMs, true)
  view.setFloat32(28, state.gateReleaseMs, true)
  view.setFloat32(32, state.morph, true)
  view.setFloat32(36, state.binShift, true)
  view.setFloat32(40, state.blur, true)
  view.setFloat32(44, state.harmonicPercussiveBalance, true)
  view.setFloat32(48, state.noiseReduction, true)
  view.setFloat32(52, state.profileLearn, true)
  view.setFloat32(56, state.mix, true)
  view.setFloat32(60, state.noiseFloorDb, true)

  return output
}

export type AudioCoreGraphTopologyNodeDto = {
  id: string
  kind: AudioCoreGraphNodeKind
  inputLayout: AudioCoreGraphLayout
  outputLayout: AudioCoreGraphLayout
  processorOrder: readonly AudioCoreGraphProcessorDto[]
  /** Native-only external hook latency; built-in processor latency stays separate. */
  externalLatencyFrames?: number
  latencyFrames: number
  assetId?: string
  instrument?: AudioCoreInstrumentState
  mixer?: AudioCoreMixerState
}

export type AudioCoreGraphEdgeDto = {
  version: typeof audioCoreContractVersion
  id: string
  fromNodeId: string
  toNodeId: string
  gain: number
  kind: 'output' | 'send'
  tap: AudioCoreGraphTap
  sidechain: boolean
  targetProcessorId?: string
  pdcDelayFrames: number
}

export type AudioCoreGraphSnapshot = {
  version: typeof audioCoreContractVersion
  revision: number
  contractHash: string
  nodes: readonly AudioCoreGraphTopologyNodeDto[]
  edges: readonly AudioCoreGraphEdgeDto[]
  masterNodeId: string
  assets: readonly AudioAssetRef[]
}

/** @deprecated Use AudioCoreGraphSnapshot for routable portable graphs. */
export type AudioCoreGraphDto = AudioCoreGraphSnapshot

export type AudioCoreEventDto = {
  version: typeof audioCoreContractVersion
  frameOffset: number
  type: 'note-on' | 'note-off' | 'parameter'
  targetNodeId: string
  data: readonly number[]
}

/** The core rejects a source event whose playbackRate is outside this range (native/audio-core kMinimumPlaybackRate/kMaximumPlaybackRate). */
export const audioCoreMinimumPlaybackRate = 1 / 16
export const audioCoreMaximumPlaybackRate = 16

/**
 * Asset frames a sample source's resampling kernel reads beyond its region on each side (native/audio-core kResamplerHalfTaps
 * at the widest scale 4, plus the frame of the position's fraction). A host that pages or maps an asset hydrates this margin
 * around every source; a frame outside what it hydrated reads as silence.
 */
export const audioCoreResamplerMarginFrames = 16 * 4 + 1

export type AudioCoreSampleSourceEventDto = {
  version: typeof audioCoreContractVersion
  epoch: number
  sequence: number
  sourceNodeId: string
  assetId: string
  startFrame: number
  stopFrame: number
  sourceOffsetFrame: number
  sourceOffsetFraction?: number
  sourceFrameCount: number
  /** Source frames consumed per output frame; absent plays at 1. Re-Pitch shifts pitch by this ratio. */
  playbackRate?: number
  gain: number
  fadeInStartFrame: number
  fadeInEndFrame: number
  fadeOutStartFrame: number
  fadeOutEndFrame: number
  fadeInCurve?: number
  fadeInCurvePosition?: number
  fadeOutCurve?: number
  fadeOutCurvePosition?: number
}

export type AudioCoreAssetDto = {
  version: typeof audioCoreContractVersion
  id: string
  revision: number
  contentHash: string
  byteLength: number
  format: 'pcm-f32-planar' | 'opaque'
}

/**
 * A portable identity for decoded audio. It intentionally excludes every
 * runtime-specific representation (URLs, paths, browser buffers, Wasm
 * pointers, and native handles).
 */
export type AudioAssetRef = {
  version: typeof audioCoreContractVersion
  assetId: string
  frameCount: number
  sampleRateHz: number
  channelCount: number
}

export type PlanarPcm = {
  frameCount: number
  planes: readonly Float32Array[]
}

const isPositiveSafeInteger = (value: JsonValue): value is number =>
  isJsonNumber(value) && Number.isSafeInteger(value) && value > 0

export const isAudioAssetRef = (value: JsonValue): value is AudioAssetRef =>
  isRecord(value)
  && hasOnlyKeys(value, ['version', 'assetId', 'frameCount', 'sampleRateHz', 'channelCount'])
  && value.version === audioCoreContractVersion
  && isJsonString(value.assetId)
  && value.assetId.length > 0
  && isPositiveSafeInteger(value.frameCount)
  && isPositiveSafeInteger(value.sampleRateHz)
  && isPositiveSafeInteger(value.channelCount)

export const isPlanarPcmForAsset = (
  asset: AudioAssetRef,
  pcm: PlanarPcm,
): boolean => (
  pcm.frameCount === asset.frameCount
  && pcm.planes.length === asset.channelCount
  && pcm.planes.every((plane) => plane instanceof Float32Array && plane.length === asset.frameCount)
)

type JsonValue = string | number | boolean | null | readonly JsonValue[] | JsonRecord

type JsonRecord = { [key: string]: JsonValue }

const isJsonString = <Value>(value: Value): value is Value & string => typeof value === 'string'
const isJsonNumber = <Value>(value: Value): value is Value & number => typeof value === 'number'
const isJsonBoolean = <Value>(value: Value): value is Value & boolean => typeof value === 'boolean'

const isRecord = <Value>(value: Value): value is Value & JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const hasOnlyKeys = (value: JsonRecord, keys: readonly string[]) =>
  Object.keys(value).every((key) => keys.includes(key))

const isFiniteNumber = <Value>(value: Value): value is Value & number =>
  isJsonNumber(value) && Number.isFinite(value)

const eqBandTypeId = (type: EqProcessorBandState['type']) =>
  type === 'highpass' ? 1
    : type === 'bandpass' ? 2
      : type === 'lowshelf' ? 3
        : type === 'highshelf' ? 4
          : type === 'peaking' ? 5
            : type === 'notch' ? 6
              : type === 'allpass' ? 7
                : type === 'lowpass48' ? 8
                  : type === 'highpass48' ? 9
                    : 0

const eqChannelModeId = (mode: EqProcessorState['channelMode']) => (
  mode === 'mono' ? 1 : mode === 'leftRight' ? 2 : mode === 'midSide' ? 3 : 0
)

const isUtilityState = (value: JsonValue): value is UtilityProcessorState => {
  if (!isRecord(value) || !hasOnlyKeys(value, ['enabled', 'gainDb', 'phaseLeft', 'phaseRight', 'inputMode', 'balance', 'width', 'matrix', 'channelMode', 'dcBlock', 'mute', 'widthMode', 'midSide', 'bassMono', 'bassMonoHz', 'bassMonoAudition'])) return false

  return isJsonBoolean(value.enabled)
    && isFiniteNumber(value.gainDb)
    && isJsonBoolean(value.phaseLeft)
    && isJsonBoolean(value.phaseRight)
    && (value.inputMode === 'stereo' || value.inputMode === 'mono-sum')
    && isFiniteNumber(value.balance)
    && isFiniteNumber(value.width)
    && (value.matrix === 'stereo' || value.matrix === 'mid-side-encode' || value.matrix === 'mid-side-decode')
    && (value.channelMode === 'both' || value.channelMode === 'left' || value.channelMode === 'right' || value.channelMode === 'swap')
    && isJsonBoolean(value.dcBlock)
    && isJsonBoolean(value.mute)
    && (value.widthMode === 'stereo' || value.widthMode === 'mid-side')
    && isFiniteNumber(value.midSide)
    && isJsonBoolean(value.bassMono)
    && isFiniteNumber(value.bassMonoHz)
    && isJsonBoolean(value.bassMonoAudition)
}

export const isUtilityProcessorContract = (value: JsonValue): value is UtilityProcessorContract =>
  isRecord(value)
  && hasOnlyKeys(value, ['version', 'kind', 'state'])
  && value.version === audioCoreContractVersion
  && value.kind === 'utility'
  && isUtilityState(value.state)

export const isAudioCoreGraphProcessor = <Value>(value: Value): value is Value & AudioCoreGraphProcessorDto => {
  if (!isRecord(value) || !hasOnlyKeys(value, ['id', 'kind', 'kindId', 'instanceId', 'stateVersion', 'state', 'parameterTargets', 'latencyFrames', 'tailFrames', 'tailKind', 'bypassed'])) return false
  const registryEntry = processorRegistry.find((entry) => entry.name === value.kind && entry.id === value.kindId)

  return isJsonString(value.id)
    && value.id.length > 0
    && isJsonString(value.kind)
    && registryEntry !== undefined
    && !registryEntry.tombstone
    && Number.isSafeInteger(value.kindId)
    && isPositiveSafeInteger(value.instanceId)
    && value.state instanceof Uint8Array
    && value.state.byteLength === registryEntry.stateBytes
    && value.stateVersion === registryEntry.schemaVersion
    && value.state.byteLength <= audioCoreMaxProcessorStateBytes
    && Array.isArray(value.parameterTargets)
    && value.parameterTargets.length <= audioCoreMaxProcessorParameterTargets
    && value.parameterTargets.every((target) => isRecord(target)
      && isJsonString(target.id)
      && (registryEntry.parameters.length === 0
        ? target.id.startsWith(`${registryEntry.name}.`)
        : registryEntry.parameters.some((parameter) => `${registryEntry.name}.${parameter.id}` === target.id))
      && isPositiveSafeInteger(target.target))
    && isJsonNumber(value.latencyFrames)
    && Number.isSafeInteger(value.latencyFrames)
    && value.latencyFrames >= 0
    && isJsonNumber(value.tailFrames)
    && Number.isSafeInteger(value.tailFrames)
    && value.tailFrames >= 0
    && (value.tailKind === undefined || value.tailKind === 'finite' || value.tailKind === 'unbounded')
    && isJsonBoolean(value.bypassed)
}

const isAudioCoreProcessorStateEnvelope = <Value>(
  value: Value,
): value is Value & AudioCoreProcessorStateEnvelope =>
  isRecord(value)
  && isJsonNumber(value.kindId)
  && Number.isSafeInteger(value.kindId)
  && value.kindId > 0
  && isJsonNumber(value.schemaVersion)
  && Number.isSafeInteger(value.schemaVersion)
  && value.schemaVersion > 0
  && value.state instanceof Uint8Array
  && value.state.byteLength <= audioCoreMaxProcessorStateBytes
  && isPositiveSafeInteger(value.instanceId)
  && isJsonBoolean(value.bypassed)
  && (value.inputLayout === 'mono' || value.inputLayout === 'stereo')
  && (value.outputLayout === 'mono' || value.outputLayout === 'stereo')
  && isJsonNumber(value.latencyFrames)
  && Number.isSafeInteger(value.latencyFrames)
  && value.latencyFrames >= 0
  && isJsonNumber(value.tailFrames)
  && Number.isSafeInteger(value.tailFrames)
  && value.tailFrames >= 0
  && Array.isArray(value.parameterTargets)
  && value.parameterTargets.length <= audioCoreMaxProcessorParameterTargets
  && value.parameterTargets.every((target) => isJsonString(target.id) && isPositiveSafeInteger(target.target))

export type AudioCoreWireEnvelope = {
  version: typeof audioCoreContractVersion
  payload: string
}

const wireHeaderBytes = 5

export const encodeAudioCoreWireEnvelope = (payload: string): Uint8Array => {
  const payloadBytes = new TextEncoder().encode(payload)
  const output = new Uint8Array(wireHeaderBytes + payloadBytes.byteLength)
  output[0] = audioCoreContractVersion
  new DataView(output.buffer).setUint32(1, payloadBytes.byteLength, true)
  output.set(payloadBytes, wireHeaderBytes)

  return output
}

export const decodeAudioCoreWireEnvelope = (input: Uint8Array): AudioCoreWireEnvelope => {
  if (input.byteLength < wireHeaderBytes) throw new Error('Audio-core wire envelope is truncated.')

  if (input[0] !== audioCoreContractVersion) throw new Error('Audio-core wire envelope has an unsupported version.')
  const payloadBytes = new DataView(input.buffer, input.byteOffset, input.byteLength).getUint32(1, true)

  if (payloadBytes !== input.byteLength - wireHeaderBytes) throw new Error('Audio-core wire envelope has an invalid payload length.')

  return { version: audioCoreContractVersion, payload: new TextDecoder().decode(input.subarray(wireHeaderBytes)) }
}
