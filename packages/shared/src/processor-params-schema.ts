import { z } from 'zod'
import { SYNTH_LFO_WAVES, SYNTH_MODULATION_DESTINATIONS, SYNTH_MODULATION_SOURCES } from './synth-params'

const finiteNumber = z.number().finite()
const identifier = z.string().min(1)

const envelope = <State extends z.ZodObject>(state: State) => z.object({
  version: z.literal(1),
  state,
}).strict()

const eqBand = z.object({
  id: identifier,
  frequency: finiteNumber,
  gainDb: finiteNumber,
  q: finiteNumber,
  enabled: z.boolean(),
  type: z.enum(['lowpass', 'highpass', 'bandpass', 'lowshelf', 'highshelf', 'peaking', 'notch', 'allpass', 'lowpass48', 'highpass48']),
}).strict()

// EQ Eight: bands holds two curves of eight; the device-level fields a caller leaves out keep their defaults.
const eq = z.object({
  bands: z.array(eqBand),
  enabled: z.boolean(),
  channelMode: z.enum(['stereo', 'mono', 'leftRight', 'midSide']),
  adaptiveQ: z.boolean().optional(),
  scale: finiteNumber.min(0).max(2).optional(),
  outputDb: finiteNumber.min(-12).max(12).optional(),
  highQuality: z.boolean().optional(),
}).strict()

const reverb = z.object({
  enabled: z.boolean(), wet: finiteNumber, decaySec: finiteNumber, preDelayMs: finiteNumber,
  reflections: finiteNumber, reflectionSpin: z.boolean(), reflectionModAmountMs: finiteNumber,
  reflectionModRateHz: finiteNumber, 'reflectionShape': finiteNumber, diffuse: finiteNumber,
  size: finiteNumber, diffusion: finiteNumber, density: z.enum(['sparse', 'low', 'mid', 'high']), lowCutHz: finiteNumber,
  highCutHz: finiteNumber, lowCutOn: z.boolean(), highCutOn: z.boolean(), lowShelfHz: finiteNumber, highShelfHz: finiteNumber, lowShelfOn: z.boolean(), highShelfOn: z.boolean(),
  lowShelfDb: finiteNumber, highShelfDb: finiteNumber, stereoWidth: finiteNumber, smooth: z.enum(['none', 'slow', 'fast']),
  freeze: z.boolean(), flat: z.boolean(), cut: z.boolean(), chorus: z.boolean(), chorusAmountMs: finiteNumber, chorusRateHz: finiteNumber,
}).strict()

const saturator = z.object({
  enabled: z.boolean(), hiQuality: z.boolean(), driveDb: finiteNumber,
  curve: z.enum(['soft', 'medium', 'hard', 'clip', 'analog', 'sine', 'bass', 'fold', 'warp']),
  color: z.boolean(), colorFrequencyHz: finiteNumber, colorWidth: finiteNumber, colorLowDb: finiteNumber, colorHighDb: finiteNumber,
  bassThresholdDb: finiteNumber, warpDepth: finiteNumber, warpPeriod: finiteNumber,
  postClip: z.enum(['off', 'soft', 'hard']), outputDb: finiteNumber, dryWet: finiteNumber,
}).strict()

const delayDivision = z.enum(['1/32', '1/16', '1/8', '1/4', '1/2', '1/1'])
const delayFeel = z.enum(['straight', 'dotted', 'triplet'])

const delay = z.object({
  enabled: z.boolean(), link: z.boolean(), pingPong: z.boolean(), freeze: z.boolean(), filterEnabled: z.boolean(),
  smoothing: z.enum(['repitch', 'fade', 'jump']),
  syncLeft: z.boolean(), syncRight: z.boolean(), divisionLeft: delayDivision, divisionRight: delayDivision,
  feelLeft: delayFeel, feelRight: delayFeel,
  timeLeftMs: finiteNumber, timeRightMs: finiteNumber, offsetLeftPercent: finiteNumber, offsetRightPercent: finiteNumber,
  feedback: finiteNumber, dryWet: finiteNumber, filterHz: finiteNumber, filterWidth: finiteNumber,
}).strict()

const compressor = z.object({
  enabled: z.boolean(), thresholdDb: finiteNumber, ratio: finiteNumber, attackMs: finiteNumber,
  releaseMs: finiteNumber, autoRelease: z.boolean(), makeupDb: finiteNumber, outputDb: finiteNumber,
  dryWet: finiteNumber, kneeDb: finiteNumber,
  lookaheadMs: z.union([z.literal(0), z.literal(1), z.literal(10)]), autoMakeup: z.boolean(),
  detectorMode: z.enum(['peak', 'rms']), dynamicsMode: z.enum(['compress', 'expand']),
  envelopeCurve: z.enum(['log', 'linear']),
  sidechain: z.object({
    enabled: z.boolean(), filterType: z.enum(['lowpass', 'highpass', 'bandpass']),
    frequencyHz: finiteNumber, q: finiteNumber,
  }).strict(),
}).strict()

const utility = envelope(z.object({
  enabled: z.boolean(), gainDb: finiteNumber, phaseLeft: z.boolean(), phaseRight: z.boolean(),
  inputMode: z.enum(['stereo', 'mono-sum']), balance: finiteNumber,
  width: finiteNumber, matrix: z.enum(['stereo', 'mid-side-encode', 'mid-side-decode']),
  channelMode: z.enum(['both', 'left', 'right', 'swap']), dcBlock: z.boolean(), mute: z.boolean(),
  widthMode: z.enum(['stereo', 'mid-side']), midSide: finiteNumber, bassMono: z.boolean(), bassMonoHz: finiteNumber,
  bassMonoAudition: z.boolean(),
}).strict())

const gate = envelope(z.object({
  enabled: z.boolean(), mode: z.enum(['gate', 'expander']), thresholdDb: finiteNumber,
  ratio: finiteNumber, attackMs: finiteNumber, holdMs: finiteNumber, releaseMs: finiteNumber,
  hysteresisDb: finiteNumber, rangeDb: finiteNumber,
  lookaheadMs: z.union([z.literal(0), z.literal(1), z.literal(10)]),
  detector: z.enum(['peak', 'rms']), link: finiteNumber, flip: z.boolean(),
  sidechain: z.object({
    enabled: z.boolean(), filterType: z.enum(['lowpass', 'highpass', 'bandpass']), frequencyHz: finiteNumber, q: finiteNumber,
    gainDb: finiteNumber, mix: finiteNumber,
  }).strict(),
}).strict())

const limiter = envelope(z.object({
  enabled: z.boolean(), gainDb: finiteNumber, ceilingDbtp: finiteNumber, releaseMs: finiteNumber, autoRelease: z.boolean(),
  lookaheadMs: z.union([z.literal(1.5), z.literal(3), z.literal(6)]), link: finiteNumber,
}).strict())

const autoFilter = envelope(z.object({
  enabled: z.boolean(), mode: z.enum(['lowpass', 'highpass', 'bandpass', 'notch', 'peak']),
  slope: z.union([z.literal(12), z.literal(24)]), hiQuality: z.boolean(),
  frequencyHz: finiteNumber, resonance: finiteNumber, driveDb: finiteNumber, mix: finiteNumber,
  outputDb: finiteNumber, clip: z.boolean(),
  envelope: z.object({
    amountOctaves: finiteNumber, attackMs: finiteNumber, releaseMs: finiteNumber, hold: z.boolean(), link: z.boolean(),
  }).strict(),
  lfo: z.object({
    waveform: z.enum(['sine', 'triangle', 'sawDown', 'sawUp', 'square', 'sampleHold']), sync: z.boolean(), division: finiteNumber,
    rateHz: finiteNumber, depthOctaves: finiteNumber, phaseOffset: finiteNumber,
    stereoMode: z.enum(['phase', 'spin']), stereoPhase: finiteNumber,
  }).strict(),
}).strict())

const modulationWaveform = z.enum(['sine', 'triangle', 'sawDown', 'sawUp', 'square', 'sampleHold', 'wander'])

const chorus = envelope(z.object({
  enabled: z.boolean(), mode: z.enum(['chorus', 'vibrato', 'vintage']), waveform: modulationWaveform, safeBass: z.boolean(),
  delayMs: finiteNumber, depthMs: finiteNumber, rateHz: finiteNumber, feedback: finiteNumber, stereoPhase: finiteNumber, mix: finiteNumber,
  safeBassHz: finiteNumber, width: finiteNumber, outputDb: finiteNumber,
}).strict())

const flanger = envelope(z.object({
  enabled: z.boolean(), mode: z.enum(['flanger', 'throughZero']), waveform: modulationWaveform, safeBass: z.boolean(),
  delayMs: finiteNumber, depthMs: finiteNumber, rateHz: finiteNumber, feedback: finiteNumber, stereoPhase: finiteNumber, mix: finiteNumber,
  safeBassHz: finiteNumber, width: finiteNumber, outputDb: finiteNumber,
}).strict())

const phaser = envelope(z.object({
  enabled: z.boolean(), stages: z.union([z.literal(4), z.literal(6), z.literal(8), z.literal(12)]),
  waveform: modulationWaveform, safeBass: z.boolean(),
  centerHz: finiteNumber, depthOctaves: finiteNumber, rateHz: finiteNumber,
  feedback: finiteNumber, stereoPhase: finiteNumber, mix: finiteNumber,
  spreadOctaves: finiteNumber, blend: finiteNumber, safeBassHz: finiteNumber, outputDb: finiteNumber,
}).strict())

const tremolo = envelope(z.object({
  enabled: z.boolean(), waveform: modulationWaveform, sync: z.boolean(), division: finiteNumber, invert: z.boolean(),
  rateHz: finiteNumber, depth: finiteNumber, 'shape': finiteNumber, phase: finiteNumber, stereoPhase: finiteNumber,
}).strict())

const ensemble = envelope(z.object({
  enabled: z.boolean(), voices: z.literal(3), waveform: modulationWaveform, safeBass: z.boolean(),
  delayMs: finiteNumber, depthMs: finiteNumber, rateHz: finiteNumber, spread: finiteNumber, mix: finiteNumber,
  fastDepthMs: finiteNumber, fastRateHz: finiteNumber, safeBassHz: finiteNumber, width: finiteNumber, outputDb: finiteNumber,
}).strict())

const spectrum = envelope(z.object({
  enabled: z.boolean(), view: z.enum(['spectrum', 'spectrogram', 'both']),
  block: z.union([z.literal(512), z.literal(1024), z.literal(2048), z.literal(4096), z.literal(8192), z.literal(16384)]).optional(),
  channel: z.enum(['both', 'left', 'right']).optional(), maxHold: z.boolean().optional(),
}).strict())

const lofi = envelope(z.object({
  enabled: z.boolean(), bitDepth: finiteNumber, sampleRateHz: finiteNumber, jitter: finiteNumber,
  noiseDb: finiteNumber, quantization: z.enum(['round', 'floor', 'truncate']),
  dither: z.enum(['off', 'rectangular', 'triangular']), mix: finiteNumber, seed: finiteNumber,
  preFilter: z.boolean(), postFilter: z.boolean(), dcCorrection: z.boolean(), subSampleClock: z.boolean(),
}).strict())

const spectral = envelope(z.object({
  enabled: z.boolean(), fftSize: z.union([z.literal(512), z.literal(1024), z.literal(2048), z.literal(4096)]),
  overlap: z.union([z.literal(2), z.literal(4)]),
  mode: z.enum(['freeze', 'gate', 'morph', 'shift-blur', 'hpss', 'noise-reduce']),
  freeze: finiteNumber, gateThresholdDb: finiteNumber, gateAttackMs: finiteNumber,
  gateReleaseMs: finiteNumber, morph: finiteNumber, binShift: finiteNumber, blur: finiteNumber,
  harmonicPercussiveBalance: finiteNumber, noiseReduction: finiteNumber, noiseFloorDb: finiteNumber, profileLearn: finiteNumber,
  mix: finiteNumber,
}).strict())

const synthEnvelope = z.object({
  attackSec: finiteNumber, decaySec: finiteNumber, sustain: finiteNumber, releaseSec: finiteNumber,
}).strict()

const synthModulationSlot = z.object({
  source: z.enum(SYNTH_MODULATION_SOURCES), destination: z.enum(SYNTH_MODULATION_DESTINATIONS), amount: finiteNumber,
}).strict()

const synth = z.object({
  version: z.literal(7),
  oscillators: z.tuple([
    z.object({ enabled: z.boolean(), wave: z.enum(['sine', 'square', 'sawtooth', 'triangle']), octave: finiteNumber, semitone: finiteNumber, detuneCents: finiteNumber, level: finiteNumber, morph: finiteNumber }).strict(),
    z.object({ enabled: z.boolean(), wave: z.enum(['sine', 'square', 'sawtooth', 'triangle']), octave: finiteNumber, semitone: finiteNumber, detuneCents: finiteNumber, level: finiteNumber, morph: finiteNumber }).strict(),
  ]),
  ampEnvelope: synthEnvelope,
  filter: z.object({
    enabled: z.boolean(), mode: z.enum(['lowpass', 'highpass', 'bandpass', 'notch']),
    slope: z.union([z.literal(12), z.literal(24)]), frequencyHz: finiteNumber, resonance: finiteNumber, highpassHz: finiteNumber, keyTracking: finiteNumber,
    envelopeAmountOctaves: finiteNumber, envelope: synthEnvelope,
  }).strict(),
  lfo: z.object({
    enabled: z.boolean(), wave: z.enum(SYNTH_LFO_WAVES),
    frequencyHz: finiteNumber, sync: z.boolean(), division: finiteNumber, retrigger: z.boolean(), pitchCents: finiteNumber, filterOctaves: finiteNumber,
    amp: finiteNumber, pan: finiteNumber,
  }).strict(),
  noise: z.object({ enabled: z.boolean(), level: finiteNumber }).strict(),
  gain: finiteNumber, pan: finiteNumber, polyphony: finiteNumber, retrigger: z.boolean(), hiQuality: z.boolean(),
  voiceMode: z.enum(['poly', 'mono', 'stereo', 'unison']), legato: z.boolean(), glideMs: finiteNumber,
  thickness: finiteNumber, spread: finiteNumber, strength: finiteNumber, drift: finiteNumber,
  modulation: z.tuple([synthModulationSlot, synthModulationSlot, synthModulationSlot]), velocityToVolume: finiteNumber,
  transpose: finiteNumber, notePitchBend: z.boolean(), pitchBendRange: finiteNumber,
}).strict()

const legacySynth = z.object({
  wave1: z.enum(['sine', 'square', 'sawtooth', 'triangle']),
  wave2: z.enum(['sine', 'square', 'sawtooth', 'triangle']),
  gain: finiteNumber.optional(),
  attackMs: finiteNumber.optional(),
  releaseMs: finiteNumber.optional(),
}).strict()

const sample = z.object({
  assetKey: identifier, url: identifier, name: z.string().optional(),
  sourceKind: z.enum(['upload', 'url', 'recording']),
  source: z.object({ durationSec: finiteNumber, sampleRate: finiteNumber, channelCount: finiteNumber }).strict(),
}).strict()

const samplerZone = z.object({
  id: identifier, sample, keyLow: finiteNumber, keyHigh: finiteNumber, velocityLow: finiteNumber,
  velocityHigh: finiteNumber, rootNote: finiteNumber, tuneCents: finiteNumber, gain: finiteNumber,
  pan: finiteNumber, roundRobinGroup: finiteNumber, roundRobinIndex: finiteNumber,
  playbackMode: z.enum(['one-shot', 'forward-loop', 'crossfade-loop']), startSec: finiteNumber,
  endSec: finiteNumber.optional(), loopStartSec: finiteNumber.optional(), loopEndSec: finiteNumber.optional(),
  crossfadeSec: finiteNumber, chokeGroup: finiteNumber, envelopeMode: z.enum(['trigger', 'gate']),
}).strict()

// A granular source zone predates the envelope mode and never uses it.
const granularZone = samplerZone.partial({ envelopeMode: true })

const samplerEnvelope = z.object({
  attackSec: finiteNumber, decaySec: finiteNumber, sustain: finiteNumber, releaseSec: finiteNumber, amount: finiteNumber,
}).strict()

const sampler = z.object({
  version: z.literal(4), playback: z.enum(['classic', 'one-shot']),
  zones: z.array(samplerZone), ampEnvelope: samplerEnvelope, filterEnvelope: samplerEnvelope,
  filterMode: z.enum(['lowpass', 'highpass', 'bandpass', 'notch']), filterFrequencyHz: finiteNumber,
  filterResonance: finiteNumber.min(0).max(1), filterEnabled: z.boolean(), lfo: z.object({
    enabled: z.boolean(), frequencyHz: finiteNumber, pitchCents: finiteNumber, filterHz: finiteNumber,
    amp: finiteNumber, pan: finiteNumber,
  }).strict(),
  polyphony: finiteNumber, retrigger: z.boolean(), interpolation: z.enum(['normal', 'good', 'best']),
  maxDecodedBytes: finiteNumber,
}).strict()

const granular = z.object({
  version: z.literal(3), zone: granularZone.optional(), grainSizeMs: finiteNumber, densityHz: finiteNumber,
  position: finiteNumber, spray: finiteNumber, jitter: finiteNumber, scan: z.boolean(), scanSpeed: finiteNumber, scanDistance: finiteNumber, scanLoop: z.boolean(), hiQuality: z.boolean(), pitchSemitones: finiteNumber, reverseProbability: finiteNumber,
  'shape': finiteNumber, stereoSpread: finiteNumber, freeze: z.boolean(),
  seed: finiteNumber, maxGrains: finiteNumber, maxDecodedBytes: finiteNumber, volumeDb: finiteNumber,
  ampEnvelope: z.object({ attackSec: finiteNumber, decaySec: finiteNumber, sustain: finiteNumber, releaseSec: finiteNumber }).strict(),
  keyFollow: finiteNumber, velocityToVolume: finiteNumber,
}).strict()

const drumRack = z.object({
  pads: z.array(z.object({
    id: identifier, note: finiteNumber, name: z.string().optional(), sample: sample.optional(), gainDb: finiteNumber,
    pan: finiteNumber, transpose: finiteNumber, detuneCents: finiteNumber, startSec: finiteNumber, endSec: finiteNumber.optional(),
    mute: z.boolean(), solo: z.boolean(), chokeGroup: finiteNumber, envelopeMode: z.enum(['trigger', 'gate']),
    attackMs: finiteNumber, holdMs: finiteNumber.optional(), decayMs: finiteNumber, reverse: z.boolean(), velocityToVolume: finiteNumber,
  }).strict()),
  interpolation: z.enum(['normal', 'good', 'best']),
  selectedPadId: identifier.optional(),
}).strict()

export const arpeggiatorParamsSchema = z.object({
  enabled: z.boolean(), pattern: z.enum(['up', 'down', 'updown', 'downup', 'up-and-down', 'down-and-up', 'converge', 'diverge', 'con-and-diverge', 'pinky-up', 'pinky-updown', 'thumb-up', 'thumb-updown', 'play-order', 'chord-trigger', 'random', 'random-other', 'random-once']),
  rate: z.enum(['1/1', '1/1d', '1/1t', '1/2', '1/2d', '1/2t', '1/4', '1/4d', '1/4t', '1/8', '1/8d', '1/8t', '1/16', '1/16d', '1/16t', '1/32', '1/32d', '1/32t', '1/64', '1/64d', '1/64t']),
  rateMode: z.enum(['sync', 'free']).optional(), freeMs: finiteNumber.optional(), distance: finiteNumber.optional(), steps: finiteNumber.optional(),
  patternOffset: finiteNumber.optional(), gate: finiteNumber, hold: z.boolean(), retrigger: z.enum(['off', 'note', 'beat']).optional(),
  interval: finiteNumber.optional(), repeats: finiteNumber.nullable().optional(), velocityEnabled: z.boolean().optional(), velocityDecay: finiteNumber.optional(), velocityTarget: finiteNumber.optional(),
  octaves: finiteNumber.optional(),
}).strict()

export const audioEffectAddPayloadSchema = z.discriminatedUnion('effectKind', [
  z.object({ effectKind: z.literal('utility'), params: utility.optional() }).strict(),
  z.object({ effectKind: z.literal('eq'), params: eq.optional() }).strict(),
  z.object({ effectKind: z.literal('autofilter'), params: autoFilter.optional() }).strict(),
  z.object({ effectKind: z.literal('gate'), params: gate.optional() }).strict(),
  z.object({ effectKind: z.literal('compressor'), params: compressor.optional() }).strict(),
  z.object({ effectKind: z.literal('saturator'), params: saturator.optional() }).strict(),
  z.object({ effectKind: z.literal('limiter'), params: limiter.optional() }).strict(),
  z.object({ effectKind: z.literal('lofi'), params: lofi.optional() }).strict(),
  z.object({ effectKind: z.literal('chorus'), params: chorus.optional() }).strict(),
  z.object({ effectKind: z.literal('flanger'), params: flanger.optional() }).strict(),
  z.object({ effectKind: z.literal('phaser'), params: phaser.optional() }).strict(),
  z.object({ effectKind: z.literal('tremolo'), params: tremolo.optional() }).strict(),
  z.object({ effectKind: z.literal('autopan'), params: tremolo.optional() }).strict(),
  z.object({ effectKind: z.literal('ensemble'), params: ensemble.optional() }).strict(),
  z.object({ effectKind: z.literal('delay'), params: delay.optional() }).strict(),
  z.object({ effectKind: z.literal('reverb'), params: reverb.optional() }).strict(),
  z.object({ effectKind: z.literal('spectral'), params: spectral.optional() }).strict(),
  z.object({ effectKind: z.literal('spectrum'), params: spectrum.optional() }).strict(),
])

export const instrumentAddPayloadSchema = z.discriminatedUnion('instrumentKind', [
  z.object({ instrumentKind: z.literal('synth'), params: synth.optional() }).strict(),
  z.object({ instrumentKind: z.literal('drum-rack'), params: drumRack.optional() }).strict(),
  z.object({ instrumentKind: z.literal('sampler'), params: sampler.optional() }).strict(),
  z.object({ instrumentKind: z.literal('granular'), params: granular.optional() }).strict(),
])

export const persistedProcessorSnapshotSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('utility'), params: utility }).strict(),
  z.object({ kind: z.literal('eq'), params: eq }).strict(),
  z.object({ kind: z.literal('autofilter'), params: autoFilter }).strict(),
  z.object({ kind: z.literal('gate'), params: gate }).strict(),
  z.object({ kind: z.literal('compressor'), params: compressor }).strict(),
  z.object({ kind: z.literal('saturator'), params: saturator }).strict(),
  z.object({ kind: z.literal('limiter'), params: limiter }).strict(),
  z.object({ kind: z.literal('lofi'), params: lofi }).strict(),
  z.object({ kind: z.literal('chorus'), params: chorus }).strict(),
  z.object({ kind: z.literal('flanger'), params: flanger }).strict(),
  z.object({ kind: z.literal('phaser'), params: phaser }).strict(),
  z.object({ kind: z.literal('tremolo'), params: tremolo }).strict(),
  z.object({ kind: z.literal('autopan'), params: tremolo }).strict(),
  z.object({ kind: z.literal('ensemble'), params: ensemble }).strict(),
  z.object({ kind: z.literal('delay'), params: delay }).strict(),
  z.object({ kind: z.literal('reverb'), params: reverb }).strict(),
  z.object({ kind: z.literal('spectral'), params: spectral }).strict(),
  z.object({ kind: z.literal('spectrum'), params: spectrum }).strict(),
  z.object({ kind: z.literal('synth'), params: z.union([synth, legacySynth]) }).strict(),
  z.object({ kind: z.literal('drum-rack'), params: drumRack }).strict(),
  z.object({ kind: z.literal('sampler'), params: sampler }).strict(),
  z.object({ kind: z.literal('granular'), params: granular }).strict(),
  z.object({ kind: z.literal('instrument'), params: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('synth'), instanceId: identifier, params: synth }).strict(),
    z.object({ kind: z.literal('drum-rack'), instanceId: identifier, params: drumRack }).strict(),
    z.object({ kind: z.literal('sampler'), instanceId: identifier, params: sampler }).strict(),
    z.object({ kind: z.literal('granular'), instanceId: identifier, params: granular }).strict(),
  ]) }).strict(),
  z.object({ kind: z.literal('arpeggiator'), params: arpeggiatorParamsSchema }).strict(),
])
