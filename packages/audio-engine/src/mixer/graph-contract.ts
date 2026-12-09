import { DEFAULT_BPM } from '@daw-browser/timeline-core/project-defaults'
import {
  audioCoreContractVersion,
  encodeAutoPanProcessorState,
  encodeAutoFilterProcessorState,
  encodeChorusProcessorState,
  encodeCompressorProcessorState,
  encodeDelayProcessorState,
  encodeEnsembleProcessorState,
  encodeEqProcessorState,
  encodeFlangerProcessorState,
  encodeGateProcessorState,
  encodeLimiterProcessorState,
  encodeLoFiProcessorState,
  encodePhaserProcessorState,
  encodeReverbProcessorState,
  encodeSaturatorProcessorState,
  encodeSpectralProcessorState,
  encodeTremoloProcessorState,
  encodeUtilityProcessorState,
  processorSchemaVersion,
  type AudioAssetRef,
  type AudioCoreGraphProcessorDto,
  type AudioCoreGraphSnapshot,
  type AudioCoreMixerState,
  type AudioCoreInstrumentState,
  type AudioCoreSynthState,
  declaredInstrumentParameterTargets,
  synthParameterRegistry,
} from '../../../audio-core-contract/src/index'
import { portableGraphContractHash, processorIds } from '../../../audio-core-contract/src/generated/processor-contract-metadata'
import {
  createEqBandParameterId,
  EQ_BANDS_PER_CURVE,
  normalizeDelayParams,
  normalizeLoFiParamsEnvelope,
  normalizeReverbParams,
  normalizeSynthParams,
  isSidechainCapableKind,
  SYNTH_MODULATION_DESTINATIONS,
  SYNTH_MODULATION_SOURCES,
  type SynthLfoWave,
  type SynthParamsInput,
} from '@daw-browser/shared'
import { getEffectChainTiming, getEffectTiming } from '../effects/timing'
import { getMixerChannelRole } from './channels'
import {
  MASTER_ROUTE_TARGET,
  mixerRouteKey,
  resolveMixerTiming,
  type ExternalNodeLatencyFrames,
} from './resolve-timing'
import type { ResolvedMixerGraph } from './types'
import type { ExternalSidechainRoute } from '@daw-browser/timeline-core/types'

type MixerRoutingPlan = {
  channels: readonly {
    channelId: string
    gain: number
    outputGain: number
    outputTargetId?: string
    sends: readonly { targetId: string; amount: number; tap: 'pre-fx' | 'pre-fader' | 'post-fader' }[]
  }[]
  masterVolume: number
}

export const createMixerRoutingPlan = (graph: ResolvedMixerGraph): MixerRoutingPlan => ({
  channels: graph.channels.map((entry) => ({
    channelId: entry.channel.id,
    gain: entry.gain,
    outputGain: entry.outputGain,
    outputTargetId: entry.outputTargetId,
    sends: entry.sends.map((send) => ({
      targetId: send.targetId,
      amount: send.amount,
      tap: send.tap ?? 'post-fader',
    })),
  })),
  masterVolume: graph.master.volume,
})

type CreatePortableGraphSnapshotOptions = {
  graph: ResolvedMixerGraph
  revision: number
  sampleRate: number
  bpm?: number
  assets?: readonly AudioAssetRef[]
  sidechainRoutes?: readonly ExternalSidechainRoute[]
  includeInstruments?: boolean
  externalLatencyFrames?: ExternalNodeLatencyFrames
}

const toPortableNodeKind = (
  channel: Pick<ResolvedMixerGraph['channels'][number]['channel'], 'kind' | 'role'>,
  includeInstruments: boolean,
) => {
  if (includeInstruments && channel.kind === 'instrument' && getMixerChannelRole(channel) === 'track') {
    return 'instrument' as const
  }

  const role = getMixerChannelRole(channel)

  if (role === 'group' || role === 'return') return role

  return 'source' as const
}

export const processorInstanceId = (id: string) => {
  let value = 2166136261

  for (const character of id) value = Math.imul(value ^ character.charCodeAt(0), 16777619)

  return (value >>> 0) || 1
}

const EQ_BAND_PARAMETER_TARGET_BASE = 45
const EQ_BAND_PARAMETER_TARGET_STRIDE = 3

// Bands 8-15 (curve B) were added after the other processors' targets and sit past the rest of the target space.
const EQ_SECOND_CURVE_PARAMETER_TARGET_BASE = 144
const EQ_SCALE_PARAMETER_TARGET = 168
const EQ_OUTPUT_DB_PARAMETER_TARGET = 169

const eqBandParameterTarget = (bandIndex: number, propertyOffset: number) => (
  bandIndex < EQ_BANDS_PER_CURVE
    ? EQ_BAND_PARAMETER_TARGET_BASE + bandIndex * EQ_BAND_PARAMETER_TARGET_STRIDE + propertyOffset
    : EQ_SECOND_CURVE_PARAMETER_TARGET_BASE + (bandIndex - EQ_BANDS_PER_CURVE) * EQ_BAND_PARAMETER_TARGET_STRIDE + propertyOffset
)

const toPortableMixerState = (
  id: string,
  gain: number,
  pan: number,
  muted: boolean,
): AudioCoreMixerState => ({
  instanceId: processorInstanceId(`mixer:${id}`),
  gain,
  pan,
  muted,
  // Static solo topology is already resolved by resolveMixerGraph.outputGain
  // and active sends. Only explicit mixer.solo automation may affect playback.
  soloed: false,
  parameterTargets: [
    { id: 'mixer.gain', target: 26, minValue: 0, maxValue: 4 },
    { id: 'mixer.pan', target: 27, minValue: -1, maxValue: 1 },
    { id: 'mixer.mute', target: 28, minValue: 0, maxValue: 1 },
    { id: 'mixer.solo', target: 29, minValue: 0, maxValue: 1 },
  ],
})

const waveform = (value: 'sine' | 'square' | 'sawtooth' | 'triangle'): 0 | 1 | 2 | 3 =>
  value === 'square' ? 1 : value === 'sawtooth' ? 2 : value === 'triangle' ? 3 : 0

// The core's LFO waveform numbers: Sine, Square, Saw Up, Triangle, Saw Down, Sample & Hold, Wander.
const lfoWaveform = (value: SynthLfoWave): 0 | 1 | 2 | 3 | 4 | 5 | 6 => {
  switch (value) {
    case 'square': return 1
    case 'sawUp': return 2
    case 'triangle': return 3
    case 'sawDown': return 4
    case 'sampleHold': return 5
    case 'wander': return 6
    case 'sine': return 0
  }
}

const voiceMode = (value: 'poly' | 'mono' | 'stereo' | 'unison'): 0 | 1 | 2 | 3 =>
  value === 'mono' ? 1 : value === 'stereo' ? 2 : value === 'unison' ? 3 : 0

const filterMode = (value: 'lowpass' | 'highpass' | 'bandpass' | 'notch'): 0 | 1 | 2 | 3 =>
  value === 'highpass' ? 1 : value === 'bandpass' ? 2 : value === 'notch' ? 3 : 0

export const compilePortableSynthState = (input: SynthParamsInput): AudioCoreSynthState => {
  const params = normalizeSynthParams(input)

  return {
    version: audioCoreContractVersion,
    kind: 'synth',
    voiceCapacity: Math.min(32, params.polyphony),
    outputLayout: 'stereo',
    parameterTargets: declaredInstrumentParameterTargets(synthParameterRegistry),
    oscillators: params.oscillators.map((oscillator) => ({
      enabled: oscillator.enabled,
      waveform: waveform(oscillator.wave),
      level: oscillator.level,
      octave: oscillator.octave,
      semitone: oscillator.semitone,
      detuneCents: oscillator.detuneCents,
      morph: oscillator.morph,
    })),
    hiQuality: params.hiQuality,
    voiceMode: voiceMode(params.voiceMode),
    legato: params.legato,
    retrigger: params.retrigger,
    glideMs: params.glideMs,
    thickness: params.thickness,
    spread: params.spread,
    strength: params.strength,
    drift: params.drift,
    velocityToVolume: params.velocityToVolume,
    pitchBendRange: params.pitchBendRange,
    notePitchBend: params.notePitchBend,
    transpose: params.transpose,
    // The enums of the core are the order of these lists (daw_audio_synth_mod_source and _destination).
    modulation: params.modulation.map((slot) => ({
      source: SYNTH_MODULATION_SOURCES.indexOf(slot.source),
      destination: SYNTH_MODULATION_DESTINATIONS.indexOf(slot.destination),
      amount: slot.amount,
    })),
    noiseEnabled: params.noise.enabled,
    noiseLevel: params.noise.level,
    filterEnabled: params.filter.enabled,
    filterMode: filterMode(params.filter.mode),
    filterCutoffHz: params.filter.frequencyHz,
    filterSlope: params.filter.slope === 24 ? 1 : 0,
    filterResonance: params.filter.resonance,
    filterHighpassHz: params.filter.highpassHz,
    filterKeyTracking: params.filter.keyTracking,
    filterEnvelopeAmountOctaves: params.filter.envelopeAmountOctaves,
    filterAttackMs: params.filter.envelope.attackSec * 1000,
    filterDecayMs: params.filter.envelope.decaySec * 1000,
    filterSustain: params.filter.envelope.sustain,
    filterReleaseMs: params.filter.envelope.releaseSec * 1000,
    ampAttackMs: params.ampEnvelope.attackSec * 1000,
    ampDecayMs: params.ampEnvelope.decaySec * 1000,
    ampSustain: params.ampEnvelope.sustain,
    ampReleaseMs: params.ampEnvelope.releaseSec * 1000,
    lfoEnabled: params.lfo.enabled,
    lfoWaveform: lfoWaveform(params.lfo.wave),
    lfoSync: params.lfo.sync,
    lfoDivision: params.lfo.division,
    lfoRetrigger: params.lfo.retrigger,
    lfoRateHz: params.lfo.frequencyHz,
    lfoPitchCents: params.lfo.pitchCents,
    lfoFilterOctaves: params.lfo.filterOctaves,
    lfoAmplitude: params.lfo.amp,
    lfoPan: params.lfo.pan,
    outputGain: params.gain,
    outputPan: params.pan,
  }
}

const toPortableInstrument = (
  instrument: NonNullable<NonNullable<ResolvedMixerGraph['channels'][number]['fx']>['instrument']>,
): AudioCoreInstrumentState => {
  if (instrument.kind !== 'synth') {
    throw new Error(`Native instrument "${instrument.kind}" is not supported by the portable graph.`)
  }

  return compilePortableSynthState(instrument.params)
}

const toPortableProcessor = (
  instance: ResolvedMixerGraph['master']['instances'][number],
  sampleRate: number,
  bpm: number,
): AudioCoreGraphProcessorDto => {
  const timing = getEffectTiming(instance, sampleRate, bpm)

  const common: Pick<AudioCoreGraphProcessorDto, 'id' | 'instanceId' | 'stateVersion' | 'latencyFrames' | 'tailFrames' | 'tailKind'> = {
    id: instance.id,
    instanceId: processorInstanceId(instance.id),
    stateVersion: processorSchemaVersion(instance.kind),
    latencyFrames: timing.latencyFrames,
    tailFrames: timing.tail.kind === 'finite' ? timing.tail.frames : 0,
    tailKind: timing.tail.kind === 'unbounded' ? 'unbounded' : undefined,
  }

  if (instance.kind === 'utility') {
    return {
      ...common,
      kind: 'utility',
      kindId: processorIds.utility,
      state: encodeUtilityProcessorState(instance.params.state),
      parameterTargets: [
        { id: 'utility.gainDb', target: 1 },
        { id: 'utility.balance', target: 3 },
        { id: 'utility.width', target: 4 },
        { id: 'utility.bassMonoHz', target: 210 },
        { id: 'utility.midSide', target: 211 },
      ],
      bypassed: !instance.params.state.enabled,
    }
  }

  if (instance.kind === 'autofilter') {
    const params = instance.params.state

    return {
      ...common, kind: 'autofilter', kindId: processorIds.autofilter, state: encodeAutoFilterProcessorState(params),
      parameterTargets: [
        { id: 'autofilter.frequencyHz', target: 30 },
        { id: 'autofilter.resonance', target: 31 },
        { id: 'autofilter.driveDb', target: 32 },
        { id: 'autofilter.mix', target: 33 },
        { id: 'autofilter.envelope.amountOctaves', target: 34 },
        { id: 'autofilter.envelope.attackMs', target: 35 },
        { id: 'autofilter.envelope.releaseMs', target: 36 },
        { id: 'autofilter.lfo.rateHz', target: 37 },
        { id: 'autofilter.lfo.depthOctaves', target: 38 },
        { id: 'autofilter.lfo.phaseOffset', target: 39 },
        { id: 'autofilter.lfo.stereoPhase', target: 40 },
        { id: 'autofilter.outputDb', target: 143 },
      ],
      bypassed: !params.enabled,
    }
  }

  if (instance.kind === 'saturator') {
    return {
      ...common,
      kind: 'saturator',
      kindId: processorIds.saturator,
      state: encodeSaturatorProcessorState(instance.params),
      parameterTargets: [
        { id: 'saturator.driveDb', target: 69 },
        { id: 'saturator.colorFrequencyHz', target: 70 },
        { id: 'saturator.outputDb', target: 72 },
        { id: 'saturator.dryWet', target: 73 },
        { id: 'saturator.colorHighDb', target: 203 },
        { id: 'saturator.colorLowDb', target: 204 },
        { id: 'saturator.colorWidth', target: 205 },
        { id: 'saturator.bassThresholdDb', target: 206 },
        { id: 'saturator.warpDepth', target: 207 },
        { id: 'saturator.warpPeriod', target: 208 },
      ],
      bypassed: !instance.params.enabled,
    }
  }

  if (instance.kind === 'eq') {
    return {
      ...common,
      kind: 'eq',
      kindId: processorIds.eq,
      state: encodeEqProcessorState({
        enabled: instance.params.enabled,
        channelMode: instance.params.channelMode,
        adaptiveQ: instance.params.adaptiveQ,
        highQuality: instance.params.highQuality,
        scale: instance.params.scale,
        outputDb: instance.params.outputDb,
        bands: instance.params.bands.map((band) => ({
          enabled: band.enabled,
          type: band.type,
          frequency: band.frequency,
          gainDb: band.gainDb,
          q: band.q,
        })),
      }),
      parameterTargets: [
        ...instance.params.bands.flatMap((band, index) => [
          { id: createEqBandParameterId(band.id, 'frequencyHz'), target: eqBandParameterTarget(index, 0) },
          { id: createEqBandParameterId(band.id, 'gainDb'), target: eqBandParameterTarget(index, 1) },
          { id: createEqBandParameterId(band.id, 'q'), target: eqBandParameterTarget(index, 2) },
        ]),
        { id: 'eq.scale', target: EQ_SCALE_PARAMETER_TARGET },
        { id: 'eq.outputDb', target: EQ_OUTPUT_DB_PARAMETER_TARGET },
      ],
      bypassed: !instance.params.enabled,
    }
  }

  if (instance.kind === 'chorus' || instance.kind === 'flanger') {
    const kindId = processorIds[instance.kind]

    return {
      ...common,
      kind: instance.kind,
      kindId,
      state: instance.kind === 'chorus'
        ? encodeChorusProcessorState(instance.params.state)
        : encodeFlangerProcessorState(instance.params.state),
      parameterTargets: instance.kind === 'chorus'
        ? [
          { id: 'chorus.delayMs', target: 74 },
          { id: 'chorus.depthMs', target: 75 },
          { id: 'chorus.rateHz', target: 76 },
          { id: 'chorus.feedback', target: 77 },
          { id: 'chorus.stereoPhase', target: 78 },
          { id: 'chorus.mix', target: 79 },
          { id: 'chorus.safeBassHz', target: 177 },
          { id: 'chorus.width', target: 178 },
          { id: 'chorus.outputDb', target: 179 },
        ]
        : [
          { id: 'flanger.delayMs', target: 80 },
          { id: 'flanger.depthMs', target: 81 },
          { id: 'flanger.rateHz', target: 82 },
          { id: 'flanger.feedback', target: 83 },
          { id: 'flanger.stereoPhase', target: 84 },
          { id: 'flanger.mix', target: 85 },
          { id: 'flanger.safeBassHz', target: 180 },
          { id: 'flanger.width', target: 181 },
          { id: 'flanger.outputDb', target: 182 },
        ],
      bypassed: !instance.params.state.enabled,
    }
  }

  if (instance.kind === 'phaser') {
    return {
      ...common, kind: 'phaser', kindId: processorIds.phaser, state: encodePhaserProcessorState(instance.params.state),
      parameterTargets: [
        { id: 'phaser.centerHz', target: 86 },
        { id: 'phaser.depthOctaves', target: 87 },
        { id: 'phaser.rateHz', target: 88 },
        { id: 'phaser.feedback', target: 89 },
        { id: 'phaser.stereoPhase', target: 90 },
        { id: 'phaser.mix', target: 91 },
        { id: 'phaser.spreadOctaves', target: 183 },
        { id: 'phaser.blend', target: 184 },
        { id: 'phaser.safeBassHz', target: 185 },
        { id: 'phaser.outputDb', target: 186 },
      ], bypassed: !instance.params.state.enabled,
    }
  }

  if (instance.kind === 'tremolo' || instance.kind === 'autopan') {
    const kindId = processorIds[instance.kind]

    return {
      ...common, kind: instance.kind, kindId,
      state: instance.kind === 'tremolo'
        ? encodeTremoloProcessorState(instance.params.state)
        : encodeAutoPanProcessorState(instance.params.state),
      parameterTargets: instance.kind === 'tremolo'
        ? [
          { id: 'tremolo.rateHz', target: 92 },
          { id: 'tremolo.depth', target: 93 },
          { id: 'tremolo.shape', target: 94 },
          { id: 'tremolo.phase', target: 95 },
          { id: 'tremolo.stereoPhase', target: 187 },
        ]
        : [
          { id: 'autopan.rateHz', target: 96 },
          { id: 'autopan.depth', target: 97 },
          { id: 'autopan.shape', target: 98 },
          { id: 'autopan.phase', target: 99 },
          { id: 'autopan.stereoPhase', target: 188 },
        ], bypassed: !instance.params.state.enabled,
    }
  }

  if (instance.kind === 'ensemble') {
    return {
      ...common, kind: 'ensemble', kindId: processorIds.ensemble, state: encodeEnsembleProcessorState(instance.params.state),
      parameterTargets: [
        { id: 'ensemble.delayMs', target: 100 },
        { id: 'ensemble.depthMs', target: 101 },
        { id: 'ensemble.rateHz', target: 102 },
        { id: 'ensemble.spread', target: 103 },
        { id: 'ensemble.mix', target: 104 },
        { id: 'ensemble.fastDepthMs', target: 189 },
        { id: 'ensemble.fastRateHz', target: 190 },
        { id: 'ensemble.safeBassHz', target: 191 },
        { id: 'ensemble.width', target: 192 },
        { id: 'ensemble.outputDb', target: 193 },
      ], bypassed: !instance.params.state.enabled,
    }
  }

  if (instance.kind === 'gate') {
    return {
      ...common, kind: 'gate', kindId: processorIds.gate, state: encodeGateProcessorState(instance.params.state),
      parameterTargets: [
        { id: 'gate.thresholdDb', target: 105 },
        { id: 'gate.ratio', target: 106 },
        { id: 'gate.attackMs', target: 107 },
        { id: 'gate.holdMs', target: 108 },
        { id: 'gate.releaseMs', target: 109 },
        { id: 'gate.hysteresisDb', target: 110 },
        { id: 'gate.rangeDb', target: 111 },
        { id: 'gate.link', target: 113 },
        { id: 'gate.sidechain.frequencyHz', target: 114 },
        { id: 'gate.sidechain.q', target: 115 },
        { id: 'gate.sidechain.gainDb', target: 171 },
        { id: 'gate.sidechain.mix', target: 172 },
      ], bypassed: !instance.params.state.enabled,
    }
  }

  if (instance.kind === 'compressor') {
    const state = instance.params.enabled
      ? instance.params
      : { ...instance.params, makeupDb: 0, outputDb: 0 }

    return {
      ...common, kind: 'compressor', kindId: processorIds.compressor, state: encodeCompressorProcessorState(state),
      parameterTargets: [
        { id: 'compressor.thresholdDb', target: 116 },
        { id: 'compressor.ratio', target: 117 },
        { id: 'compressor.attackMs', target: 118 },
        { id: 'compressor.releaseMs', target: 119 },
        { id: 'compressor.makeupDb', target: 120 },
        { id: 'compressor.outputDb', target: 121 },
        { id: 'compressor.dryWet', target: 122 },
        { id: 'compressor.kneeDb', target: 123 },
        { id: 'compressor.sidechain.frequencyHz', target: 125 },
        { id: 'compressor.sidechain.q', target: 126 },
      ], bypassed: !instance.params.enabled,
    }
  }

  if (instance.kind === 'limiter') {
    return {
      ...common, kind: 'limiter', kindId: processorIds.limiter, state: encodeLimiterProcessorState(instance.params.state),
      parameterTargets: [
        { id: 'limiter.ceiling', target: 127 },
        { id: 'limiter.release', target: 128 },
        { id: 'limiter.link', target: 130 },
        { id: 'limiter.gainDb', target: 170 },
      ], bypassed: !instance.params.state.enabled,
    }
  }

  if (instance.kind === 'lofi') {
    const params = normalizeLoFiParamsEnvelope(instance.params).state

    return {
      ...common, kind: 'lofi', kindId: processorIds.lofi, state: encodeLoFiProcessorState(params),
      parameterTargets: [
        { id: 'lofi.sampleRateHz', target: 209 },
        { id: 'lofi.jitter', target: 42 },
        { id: 'lofi.noiseDb', target: 43 },
        { id: 'lofi.mix', target: 44 },
        { id: 'lofi.bitDepth', target: 131 },
      ],
      bypassed: !params.enabled,
    }
  }

  if (instance.kind === 'delay') {
    const params = normalizeDelayParams(instance.params)

    return {
      ...common, kind: 'delay', kindId: processorIds.delay, state: encodeDelayProcessorState(params),
      parameterTargets: [
        { id: 'delay.timeMs', target: 5 },
        { id: 'delay.feedback', target: 6 },
        { id: 'delay.dryWet', target: 7 },
        { id: 'delay.filterHz', target: 8 },
        { id: 'delay.filterWidth', target: 9 },
        { id: 'delay.timeRightMs', target: 200 },
        { id: 'delay.offsetLeftPercent', target: 201 },
        { id: 'delay.offsetRightPercent', target: 202 },
      ],
      bypassed: !params.enabled,
    }
  }

  if (instance.kind === 'reverb') {
    const params = normalizeReverbParams(instance.params)

    return {
      ...common, kind: 'reverb', kindId: processorIds.reverb, state: encodeReverbProcessorState(params),
      parameterTargets: [
        { id: 'reverb.wet', target: 10 },
        { id: 'reverb.preDelayMs', target: 11 },
        { id: 'reverb.lowCutHz', target: 12 },
        { id: 'reverb.highCutHz', target: 13 },
        { id: 'reverb.stereoWidth', target: 14 },
        { id: 'reverb.decaySec', target: 132 },
        { id: 'reverb.reflections', target: 133 },
        { id: 'reverb.reflectionModAmountMs', target: 134 },
        { id: 'reverb.reflectionModRateHz', target: 135 },
        { id: 'reverb.reflectionShape', target: 136 },
        { id: 'reverb.diffuse', target: 137 },
        { id: 'reverb.size', target: 138 },
        { id: 'reverb.diffusion', target: 139 },
        { id: 'reverb.lowShelfHz', target: 141 },
        { id: 'reverb.highShelfHz', target: 142 },
        { id: 'reverb.chorusAmountMs', target: 173 },
        { id: 'reverb.chorusRateHz', target: 174 },
        { id: 'reverb.lowShelfDb', target: 175 },
        { id: 'reverb.highShelfDb', target: 176 },
      ],
      bypassed: !params.enabled,
    }
  }

  if (instance.kind === 'spectral') {
    const params = instance.params.state

    return {
      ...common, kind: 'spectral', kindId: processorIds.spectral, state: encodeSpectralProcessorState(params),
      parameterTargets: [
        { id: 'spectral.freeze', target: 15 },
        { id: 'spectral.gateThresholdDb', target: 16 },
        { id: 'spectral.gateAttackMs', target: 17 },
        { id: 'spectral.gateReleaseMs', target: 18 },
        { id: 'spectral.morph', target: 19 },
        { id: 'spectral.binShift', target: 20 },
        { id: 'spectral.blur', target: 21 },
        { id: 'spectral.harmonicPercussiveBalance', target: 22 },
        { id: 'spectral.noiseReduction', target: 23 },
        { id: 'spectral.profileLearn', target: 24 },
        { id: 'spectral.mix', target: 25 },
        { id: 'spectral.noiseFloorDb', target: 230 },
      ],
      bypassed: !params.enabled,
    }
  }

  throw new Error('Portable processor is not implemented.')
}

/**
 * A transport-only projection: project routing and timing remain owned by
 * resolve-routing.ts and resolve-timing.ts. The portable core receives only
 * stable topology, declared latency, and already-normalized layouts.
 */
export const createPortableGraphSnapshot = ({
  graph,
  revision,
  sampleRate,
  bpm = DEFAULT_BPM,
  assets = [],
  sidechainRoutes = [],
  includeInstruments = false,
  externalLatencyFrames = new Map(),
}: CreatePortableGraphSnapshotOptions): AudioCoreGraphSnapshot => {
  if (!Number.isSafeInteger(revision) || revision <= 0) throw new Error('Portable graph revisions must be positive safe integers.')
  const timing = resolveMixerTiming(graph, sampleRate, bpm, externalLatencyFrames)

  const nodes = graph.channels.map((entry) => {
    return {
      id: entry.channel.id,
      kind: toPortableNodeKind(entry.channel, includeInstruments),
      inputLayout: entry.inputLayout,
      outputLayout: entry.outputLayout,
      processorOrder: (entry.fx?.instances ?? []).map((instance) => toPortableProcessor(instance, sampleRate, bpm)),
      externalLatencyFrames: externalLatencyFrames.has(entry.channel.id) ? externalLatencyFrames.get(entry.channel.id) ?? 0 : undefined,
      latencyFrames: getEffectChainTiming(entry.fx?.instances ?? [], sampleRate, bpm).latencyFrames,
      instrument: includeInstruments && entry.channel.kind === 'instrument' && entry.fx?.instrument ? toPortableInstrument(entry.fx.instrument) : undefined,
      mixer: toPortableMixerState(entry.channel.id, entry.gain, entry.channel.pan, !!entry.channel.muted),
    }
  })

  const edges: AudioCoreGraphSnapshot['edges'][number][] = []

  for (const entry of graph.channels) {
    const outputTargetId = entry.outputTargetId ?? MASTER_ROUTE_TARGET
    edges.push({
      version: audioCoreContractVersion,
      id: mixerRouteKey(entry.channel.id, outputTargetId, 'output'),
      fromNodeId: entry.channel.id,
      toNodeId: outputTargetId,
      gain: entry.outputGain,
      kind: 'output' as const,
      tap: 'post-fader' as const,
      sidechain: false,
      pdcDelayFrames: timing.routeDelayFrames.get(mixerRouteKey(entry.channel.id, outputTargetId, 'output')) ?? 0,
    })

    for (const send of entry.sends) {
      edges.push({
        version: audioCoreContractVersion,
        id: mixerRouteKey(entry.channel.id, send.targetId, 'send', send.tap),
        fromNodeId: entry.channel.id,
        toNodeId: send.targetId,
        gain: send.amount,
        kind: 'send' as const,
        tap: send.tap ?? 'post-fader',
        sidechain: false,
        pdcDelayFrames: timing.routeDelayFrames.get(mixerRouteKey(entry.channel.id, send.targetId, 'send', send.tap)) ?? 0,
      })
    }
  }

  const channelIds = new Set(graph.channels.map((entry) => entry.channel.id))

  for (const route of sidechainRoutes) {
    if (!channelIds.has(route.sourceTrackId) || !channelIds.has(route.targetTrackId)) {
      throw new Error('Portable sidechain routes must reference resolved mixer channels.')
    }

    const target = graph.channels
      .find((entry) => entry.channel.id === route.targetTrackId)
      ?.fx?.instances.find((instance) => instance.id === route.effectInstanceId)

    if (!target || !isSidechainCapableKind(target.kind)) {
      throw new Error(`Portable sidechain target "${route.effectInstanceId}" is not a supported detector processor.`)
    }

    edges.push({
      version: audioCoreContractVersion,
      id: `sidechain:${JSON.stringify([route.sourceTrackId, route.targetTrackId, route.effectInstanceId])}`,
      fromNodeId: route.sourceTrackId,
      toNodeId: route.targetTrackId,
      gain: 1,
      kind: 'send',
      tap: 'post-fader',
      sidechain: true,
      targetProcessorId: route.effectInstanceId,
      pdcDelayFrames: 0,
    })
  }

  return {
    version: audioCoreContractVersion,
    revision,
    contractHash: portableGraphContractHash,
    nodes: [
      ...nodes,
      {
        id: MASTER_ROUTE_TARGET,
        kind: 'master',
        inputLayout: graph.master.inputLayout,
        outputLayout: graph.master.outputLayout,
        processorOrder: graph.master.instances.map((instance) => toPortableProcessor(instance, sampleRate, bpm)),
        latencyFrames: getEffectChainTiming(graph.master.instances, sampleRate, bpm).latencyFrames,
        mixer: toPortableMixerState(MASTER_ROUTE_TARGET, graph.master.volume, 0, false),
      },
    ],
    edges,
    masterNodeId: MASTER_ROUTE_TARGET,
    assets,
  }
}
