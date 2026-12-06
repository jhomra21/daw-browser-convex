import { isJsonBoolean, isJsonNumber, isJsonObject, isJsonString, type JsonObject, type JsonValue } from './json-value'
import type {
  ArpeggiatorParams,
  AudioEffectOrderItem,
  CompressorParams,
  CompressorParamsInput,
  DelayParams,
  DelayParamsInput,
  EqParams,
  GateParamsEnvelope,
  LimiterParamsEnvelope,
  ReverbParamsInput,
  SaturatorParams,
  SaturatorParamsInput,
  UtilityParamsEnvelope,
} from './effects-params'
import { isAudioEffectKind, isModulationOperationKind, type AudioEffectKind, type ModulationOperationKind, type ProcessorOperationKind } from './audio-effect-registry'
import { normalizeAudioEffectRow, type NormalizedAudioEffectRow } from './audio-effect-normalization'
import { buildEffectParamsOperation } from './effect-params-operation'
import { parseStrictSynthParams, type SynthParams } from './synth-params'
import { normalizeLegacyMidiClip, normalizeMidiClip, type LegacyMidiClip, type MidiClip } from './midi'
import {
  isAudioEffectInstance,
  isCompressorDetectorMode,
  isCompressorDynamicsMode,
  isCompressorEnvelopeCurve,
  isCompressorSidechainFilterType,
  isDelayFeel,
  isDelaySmoothing,
  isDelaySyncDivision,
  isEqBandType,
  isSaturatorCurve,
  isSaturatorPostClip,
  normalizeCompressorParams,
  normalizeDelayParams,
  normalizeEqParams,
  normalizeSaturatorParams,
  REVERB_DENSITIES,
  REVERB_SMOOTHS,
} from './effects-params'
import { normalizeSpectralParamsEnvelope, type SpectralParamsEnvelope } from './spectral-params'
import { normalizeAudioWarp, normalizeClipGain, type AudioWarpPayload } from './audio-warp'
import { normalizeClipColor, normalizeTrackColor } from './clip-color'
import { normalizeClipTimingPatch } from './clip-timing'
import { normalizeMasterVolume, normalizeMixerPan, normalizeMixerVolume } from './master-volume'
import {
  normalizeTrackInstrumentParams,
  type TrackInstrumentParams,
} from './instrument-params'
import { automationTargetKey, type AutomationPoint } from './automation'
import {
  getAutomationParameterDescriptor,
  isAutomationParameterSupportedForTarget,
  normalizeAutomationPoints,
} from './automation-parameters'

export type MoveClipInput = {
  clipId: string
  trackId: string
  startSec: number
}

export type SharedClipFades = {
  fadeInStartSec: number
  fadeInSec: number
  fadeOutSec: number
  fadeOutEndSec: number
  fadeInCurve: number
  fadeOutCurve: number
  fadeInCurvePosition: number
  fadeOutCurvePosition: number
}

export type SharedClipFadesInput = Omit<SharedClipFades, 'fadeInStartSec' | 'fadeOutEndSec' | 'fadeInCurvePosition' | 'fadeOutCurvePosition'>
  & Partial<Pick<SharedClipFades, 'fadeInStartSec' | 'fadeOutEndSec' | 'fadeInCurvePosition' | 'fadeOutCurvePosition'>>

export type TrackRouting = {
  outputTargetId?: string
  sends?: Array<{ targetId: string; amount: number; tap?: 'pre-fx' | 'pre-fader' | 'post-fader' }>
}

export type SharedClipTimingPayload = {
  clipId: string
  startSec: number
  duration: number
  basisTempoBpm?: number
  leftPadSec?: number
  bufferOffsetSec?: number
  midiOffsetBeats?: number
  fades?: SharedClipFades
}

// The clip as the split was planned against: a clip that changed since is refused rather than split again.
export type SharedClipSplitPayload = {
  timing: SharedClipTimingPayload
  expected: { startSec: number; duration: number }
  creates: SharedTimelineClipCreatePayload[]
}

// A source clip as the consolidate was planned against it: a clip that changed since is refused rather than merged from a stale plan.
export type SharedClipConsolidateSource = {
  clipId: string
  startSec: number
  duration: number
  midiOffsetBeats?: number
  midiDigest: string
  // What the planner copies into the merged clip.
  name?: string
  color?: string
}

// The merged clip and the clips it replaces, all on one track.
export type SharedClipConsolidatePayload = {
  creates: SharedTimelineClipCreatePayload[]
  sources: SharedClipConsolidateSource[]
}

export type SharedTimelineClipCreatePayload = {
  trackId: string
  startSec: number
  duration: number
  basisTempoBpm?: number
  name?: string
  sampleUrl?: string
  assetKey?: string
  sourceKind?: string
  durationSec?: number
  sampleRate?: number
  channelCount?: number
  leftPadSec?: number
  bufferOffsetSec?: number
  audioWarp?: AudioWarpPayload
  gain?: number
  fades?: SharedClipFadesInput
  midiOffsetBeats?: number
  color?: string
  midi?: LegacyMidiClip
  clipKind?: string
  operationId?: string
  // The clip being split or copied: a clip created on a frozen track plays the frozen window of that clip.
  freezeSourceClipKey?: string
}

type SharedReverbParams = Required<Pick<ReverbParamsInput, 'enabled' | 'wet' | 'decaySec' | 'preDelayMs'>> & Omit<ReverbParamsInput, 'enabled' | 'wet' | 'decaySec' | 'preDelayMs'>

export type SharedUngroupRestoreEffect = {
  type: AudioEffectKind | 'instrument' | 'synth' | 'arpeggiator'
  instanceId?: string
  index?: number
  params: JsonValue
  // The params version the client captured the effect at; absent is version 1.
  paramsVersion?: number
}

export type SharedUngroupRestoreAutomation = {
  effectInstanceId?: string
  parameterId: string
  enabled: boolean
  points: AutomationPoint[]
  updatedAt: number
}

type SharedModulationEffectPayload = NormalizedAudioEffectRow<ModulationOperationKind> & { instanceId: string; paramsVersion?: number }

export type SharedTimelineOperation =
  | { kind: 'tracks.create'; payload: { name?: string; index?: number; kind?: string; channelRole?: string; collapsed?: boolean; color?: string; operationId?: string } }
  | { kind: 'tracks.lock'; payload: { trackId: string } }
  | { kind: 'tracks.unlock'; payload: { trackId: string } }
  | { kind: 'clips.create'; payload: SharedTimelineClipCreatePayload }
  | { kind: 'clips.createMany'; payload: { items: SharedTimelineClipCreatePayload[]; operationId?: string } }
  | { kind: 'clips.removeMany'; payload: { clipIds: string[]; operationId: string } }
  | { kind: 'clips.moveMany'; payload: { moves: MoveClipInput[]; basisTempoBpm?: number } }
  | { kind: 'clips.setTiming'; payload: SharedClipTimingPayload }
  // Every right half of a split and the trim of the clip it was cut from, applied as one all-or-nothing write.
  | { kind: 'clips.split'; payload: { splits: SharedClipSplitPayload[]; operationId: string } }
  // The merged clips are created and their source clips deleted as one all-or-nothing write.
  | { kind: 'clips.consolidate'; payload: { consolidations: SharedClipConsolidatePayload[]; operationId: string } }
  | { kind: 'clips.setTimingAndAudioWarp'; payload: { clipId: string; startSec: number; duration: number; basisTempoBpm?: number; leftPadSec?: number; bufferOffsetSec?: number; midiOffsetBeats?: number; audioWarp?: AudioWarpPayload; fades?: SharedClipFades } }
  | { kind: 'clips.setAudioWarp'; payload: { clipId: string; audioWarp: AudioWarpPayload } }
  | { kind: 'clips.setGain'; payload: { clipId: string; gain: number } }
  | { kind: 'clips.setFades'; payload: { clipId: string; fades: SharedClipFades } }
  | { kind: 'clips.setColor'; payload: { clipId: string; color: string } }
  | { kind: 'clips.setMidi'; payload: { clipId: string; midi: MidiClip; operationId: string } }
  | { kind: 'clips.setMidiAndTiming'; payload: { clipId: string; startSec: number; duration: number; basisTempoBpm?: number; midi: MidiClip; operationId: string } }
  | { kind: 'tracks.setRouting'; payload: { trackId: string; routing: TrackRouting } }
  | { kind: 'sidechains.setRoute'; payload: { projectId: string; sourceTrackId: string; targetTrackId: string; effectInstanceId: string } }
  | { kind: 'sidechains.removeRoute'; payload: { projectId: string; targetTrackId: string; effectInstanceId: string } }
  | { kind: 'tracks.setGroup'; payload: { trackId: string; groupId?: string | null } }
  | { kind: 'tracks.reorderAndGroup'; payload: { updates: Array<{ trackId: string; index: number; groupId?: string | null; outputTargetId?: string | null }> } }
  | { kind: 'tracks.ungroup'; payload: { groupId: string; operationId?: string } }
  | {
      kind: 'tracks.restoreUngroup'
      payload: {
        group: {
          name?: string
          index: number
          kind?: string
          historyRef?: string
          parentGroupId?: string
          collapsed?: boolean
          color?: string
          volume: number
          pan?: number
          muted?: boolean
          soloed?: boolean
          outputTargetId?: string
          sends: Array<{ targetId: string; amount: number }>
        }
        children: Array<{ trackId: string; outputTargetId?: string; outputToGroup: boolean }>
        effects: SharedUngroupRestoreEffect[]
        automation: SharedUngroupRestoreAutomation[]
        sidechainRoutes?: Array<{ sourceTrackId?: string; targetTrackId?: string; effectInstanceId: string }>
        operationId?: string
      }
    }
  | { kind: 'tracks.setCollapsed'; payload: { trackId: string; collapsed: boolean } }
  | { kind: 'tracks.setColor'; payload: { trackId: string; color?: string } }
  | { kind: 'tracks.setColorCascade'; payload: { rootTrackId: string; color?: string | null; cascadeClipColors: boolean } }
  | { kind: 'tracks.applyColorBatch'; payload: { trackUpdates: Array<{ trackId: string; color?: string | null }>; clipUpdates: Array<{ clipId: string; color: string }> } }
  | { kind: 'tracks.setVolume'; payload: { trackId: string; volume: number } }
  | { kind: 'tracks.setPan'; payload: { trackId: string; pan: number } }
  | { kind: 'tracks.setSendAmount'; payload: { trackId: string; targetId: string; amount: number; tap?: 'pre-fx' | 'pre-fader' | 'post-fader' } }
  | { kind: 'tracks.setMix'; payload: { trackId: string; muted?: boolean; soloed?: boolean } }
  | { kind: 'mixer.setMasterVolume'; payload: { volume: number } }
  | { kind: 'effects.setEqParams'; payload: { trackId: string; params: EqParams; instanceId: string; paramsVersion?: number } }
  | { kind: 'effects.setUtilityParams'; payload: { trackId: string; params: UtilityParamsEnvelope; instanceId: string; paramsVersion?: number } }
  | { kind: 'effects.setGateParams'; payload: { trackId: string; params: GateParamsEnvelope; instanceId: string; paramsVersion?: number } }
  | { kind: 'effects.setLimiterParams'; payload: { trackId: string; params: LimiterParamsEnvelope; instanceId: string; paramsVersion?: number } }
  | { kind: 'effects.setModulationParams'; payload: SharedModulationEffectPayload & { trackId: string } }
  | { kind: 'effects.setCompressorParams'; payload: { trackId: string; params: CompressorParams; instanceId: string; paramsVersion?: number } }
  | { kind: 'effects.setSaturatorParams'; payload: { trackId: string; params: SaturatorParams; instanceId: string; paramsVersion?: number } }
  | { kind: 'effects.setDelayParams'; payload: { trackId: string; params: DelayParams; instanceId: string; paramsVersion?: number } }
  | { kind: 'effects.setSpectralParams'; payload: { trackId: string; params: SpectralParamsEnvelope; instanceId: string; paramsVersion?: number } }
  | { kind: 'effects.reorderAudioChain'; payload: { trackId: string; order: AudioEffectOrderItem[] } }
  | {
      kind: 'effects.restoreChain'
      payload: {
        trackId: string
        audioEffects: Array<{ id: string; kind: AudioEffectKind; params: JsonValue; paramsVersion?: number }>
        instrument?: TrackInstrumentParams
        arpeggiator?: ArpeggiatorParams
        operationId: string
      }
    }
  | { kind: 'effects.removeAudioEffect'; payload: { targetType: 'track'; trackId: string; effect: AudioEffectKind; instanceId: string } | { targetType: 'master'; effect: AudioEffectKind; instanceId: string } }
  | { kind: 'effects.setReverbParams'; payload: { trackId: string; params: SharedReverbParams; instanceId: string; paramsVersion?: number } }
  | { kind: 'effects.setSynthParams'; payload: { trackId: string; params: SynthParams; instanceId: string } }
  | { kind: 'instruments.setTrackInstrument'; payload: { trackId: string; instrument: TrackInstrumentParams } }
  | { kind: 'instruments.removeTrackInstrument'; payload: { trackId: string; operationId: string } }
  | { kind: 'effects.setArpeggiatorParams'; payload: { trackId: string; params: ArpeggiatorParams } }
  | { kind: 'effects.removeArpeggiator'; payload: { trackId: string; operationId: string } }
  | { kind: 'effects.setMasterEqParams'; payload: { params: EqParams; instanceId: string; paramsVersion?: number } }
  | { kind: 'effects.setMasterUtilityParams'; payload: { params: UtilityParamsEnvelope; instanceId: string; paramsVersion?: number } }
  | { kind: 'effects.setMasterGateParams'; payload: { params: GateParamsEnvelope; instanceId: string; paramsVersion?: number } }
  | { kind: 'effects.setMasterLimiterParams'; payload: { params: LimiterParamsEnvelope; instanceId: string; paramsVersion?: number } }
  | { kind: 'effects.setMasterModulationParams'; payload: SharedModulationEffectPayload }
  | { kind: 'effects.setMasterCompressorParams'; payload: { params: CompressorParams; instanceId: string; paramsVersion?: number } }
  | { kind: 'effects.setMasterSaturatorParams'; payload: { params: SaturatorParams; instanceId: string; paramsVersion?: number } }
  | { kind: 'effects.setMasterDelayParams'; payload: { params: DelayParams; instanceId: string; paramsVersion?: number } }
  | { kind: 'effects.setMasterSpectralParams'; payload: { params: SpectralParamsEnvelope; instanceId: string; paramsVersion?: number } }
  | { kind: 'effects.setMasterReverbParams'; payload: { params: SharedReverbParams; instanceId: string; paramsVersion?: number } }
  | { kind: 'effects.reorderMasterAudioChain'; payload: { order: AudioEffectOrderItem[] } }
  | { kind: 'automation.setEnvelope'; payload: { targetKind: 'track' | 'master'; trackId?: string; effectInstanceId?: string; parameterId: string; enabled: boolean; points: AutomationPoint[]; updatedAt: number; basisTempoBpm?: number } }
  | { kind: 'automation.deleteEnvelope'; payload: { targetKind: 'track' | 'master'; trackId?: string; effectInstanceId?: string; parameterId: string } }

export type SharedTimelineOperationKind = SharedTimelineOperation['kind']

type SharedTimelineOperationTargets = {
  trackIds: Set<string>
  clipIds: Set<string>
}

type OperationDescriptor = {
  kind: SharedTimelineOperationKind
  parse: (payload: JsonObject) => SharedTimelineOperation | null
  targets: (payload: JsonValue) => SharedTimelineOperationTargets
  durableQueue: boolean
}

const emptyTargets = (): SharedTimelineOperationTargets => ({ trackIds: new Set(), clipIds: new Set() })
const trackTargets = (trackId: string): SharedTimelineOperationTargets => ({ trackIds: new Set([trackId]), clipIds: new Set() })
const clipTargets = (clipIds: string[]): SharedTimelineOperationTargets => ({ trackIds: new Set(), clipIds: new Set(clipIds) })

const readClipIdTargets = (payload: JsonValue): SharedTimelineOperationTargets => (
  isJsonObject(payload) && isJsonString(payload.clipId) ? clipTargets([payload.clipId]) : emptyTargets()
)

const readReorderAndGroupTargets = (payload: JsonValue): SharedTimelineOperationTargets => {
  if (!isJsonObject(payload) || !Array.isArray(payload.updates)) return emptyTargets()
  const trackIds = new Set<string>()

  for (const update of payload.updates) {
    if (!isJsonObject(update)) continue

    if (isJsonString(update.trackId)) trackIds.add(update.trackId)

    if (isJsonString(update.groupId)) trackIds.add(update.groupId)

    if (isJsonString(update.outputTargetId)) trackIds.add(update.outputTargetId)
  }

  return { trackIds, clipIds: new Set() }
}

const readOptionalNumber = (value: JsonValue) => isJsonNumber(value) ? value : undefined
const readOptionalBoolean = (value: JsonValue) => isJsonBoolean(value) ? value : undefined
const readOptionalString = (value: JsonValue) => isJsonString(value) ? value : undefined
const readOptionalNullableString = (value: JsonValue) => isJsonString(value) || value === null ? value : undefined

const readAudioWarp = (value: JsonValue) => normalizeAudioWarp(value)

const readClipFades = (value: JsonValue) => {
  if (!isJsonObject(value)) return undefined

  if (
    !isJsonNumber(value.fadeInSec)
    || !isJsonNumber(value.fadeOutSec)
    || !isJsonNumber(value.fadeInCurve)
    || !isJsonNumber(value.fadeOutCurve)
  ) return undefined

  return {
    fadeInStartSec: isJsonNumber(value.fadeInStartSec) ? value.fadeInStartSec : 0,
    fadeInSec: value.fadeInSec,
    fadeOutSec: value.fadeOutSec,
    fadeOutEndSec: isJsonNumber(value.fadeOutEndSec) ? value.fadeOutEndSec : 0,
    fadeInCurve: value.fadeInCurve,
    fadeOutCurve: value.fadeOutCurve,
    fadeInCurvePosition: isJsonNumber(value.fadeInCurvePosition) ? value.fadeInCurvePosition : 0.5,
    fadeOutCurvePosition: isJsonNumber(value.fadeOutCurvePosition) ? value.fadeOutCurvePosition : 0.5,
  }
}

const readStringArray = (value: JsonValue) => Array.isArray(value)
  ? value.flatMap((entry) => isJsonString(entry) ? [entry] : [])
  : []

const readAudioEffectOrder = (value: JsonValue): AudioEffectOrderItem[] | null => {
  if (!Array.isArray(value)) return null
  const order: AudioEffectOrderItem[] = []
  const seen = new Set<string>()

  for (const entry of value) {
    if (!isAudioEffectKind(entry) && !isAudioEffectInstance(entry)) return null
    const id = isJsonString(entry) ? entry : entry.id

    if (seen.has(id)) continue
    seen.add(id)
    order.push(entry)
  }

  return order
}

const readRequiredInstanceId = (value: JsonValue | undefined): string | null => (
  isJsonString(value) && value.length > 0 ? value : null
)

// Processor-operation kinds with a shared parse path; spectral has its own envelope parser.
type ProcessorEnvelopeKind = Exclude<ProcessorOperationKind, 'spectral'>

const readProcessorEnvelope = (
  kind: ProcessorEnvelopeKind,
  value: JsonValue,
): UtilityParamsEnvelope | GateParamsEnvelope | LimiterParamsEnvelope | null => {
  if (!isJsonObject(value) || value.version !== 1 || !isJsonObject(value.state)) return null

  return normalizeAudioEffectRow(kind, { version: 1, state: value.state }).params
}

const readModulationEnvelope = (effect: JsonValue, value: JsonValue): NormalizedAudioEffectRow<ModulationOperationKind> | null => {
  if (!isJsonObject(value) || value.version !== 1 || !isJsonObject(value.state)) return null

  return isAudioEffectKind(effect) && isModulationOperationKind(effect) ? normalizeAudioEffectRow(effect, value) : null
}

// Undefined when the client sent no version (the server then reads version 1); null when it sent one that is not a version.
const readParamsVersion = (value: JsonValue | undefined): number | undefined | null => {
  if (value === undefined) return undefined

  return isJsonNumber(value) && Number.isInteger(value) && value >= 1 ? value : null
}

const effectPayload = <Params>(
  params: Params,
  payload: { instanceId?: JsonValue; paramsVersion?: JsonValue },
): { params: Params; instanceId: string; paramsVersion?: number } | null => {
  const instanceId = readRequiredInstanceId(payload.instanceId)
  const paramsVersion = readParamsVersion(payload.paramsVersion)

  return instanceId && paramsVersion !== null ? { params, instanceId, paramsVersion } : null
}

const readMoves = (value: JsonValue): MoveClipInput[] => Array.isArray(value)
  ? value.flatMap((entry) => (
      isJsonObject(entry)
      && isJsonString(entry.clipId)
      && isJsonString(entry.trackId)
      && isJsonNumber(entry.startSec)
        ? [{ clipId: entry.clipId, trackId: entry.trackId, startSec: entry.startSec }]
        : []
    ))
  : []

const readSends = (value: JsonValue): TrackRouting['sends'] => Array.isArray(value)
  ? value.flatMap((entry) => (
      isJsonObject(entry)
      && isJsonString(entry.targetId)
      && isJsonNumber(entry.amount)
        ? [{
            targetId: entry.targetId,
            amount: entry.amount,
            tap: entry.tap === 'pre-fx' || entry.tap === 'pre-fader' || entry.tap === 'post-fader' ? entry.tap : undefined,
          }]
        : []
    ))
  : undefined

export const readSharedTimelineClipCreatePayload = (
  value: JsonValue,
  options?: { requireAudioSampleUrl?: boolean; durable?: boolean },
): SharedTimelineClipCreatePayload | null => {
  if (!isJsonObject(value) || !isJsonString(value.trackId) || !isJsonNumber(value.startSec) || !isJsonNumber(value.duration)) return null

  if (value.midi !== undefined && !isJsonObject(value.midi)) return null
  let midi: MidiClip | LegacyMidiClip | undefined

  try {
    midi = value.midi === undefined
      ? undefined
      : options?.durable ? normalizeLegacyMidiClip(value.midi) : normalizeMidiClip(value.midi)
  } catch {
    return null
  }

  const isMidiClip = Boolean(midi) || value.clipKind === 'midi'

  if (!isMidiClip && (
    (options?.requireAudioSampleUrl !== false && !isJsonString(value.sampleUrl))
    || !isJsonString(value.assetKey)
    || !isJsonString(value.sourceKind)
    || !isJsonNumber(value.durationSec)
    || !isJsonNumber(value.sampleRate)
    || !isJsonNumber(value.channelCount)
  )) return null

  return {
    trackId: value.trackId,
    startSec: value.startSec,
    duration: value.duration,
    basisTempoBpm: readOptionalNumber(value.basisTempoBpm),
    name: readOptionalString(value.name),
    sampleUrl: readOptionalString(value.sampleUrl),
    assetKey: readOptionalString(value.assetKey),
    sourceKind: readOptionalString(value.sourceKind),
    durationSec: readOptionalNumber(value.durationSec),
    sampleRate: readOptionalNumber(value.sampleRate),
    channelCount: readOptionalNumber(value.channelCount),
    leftPadSec: readOptionalNumber(value.leftPadSec),
    bufferOffsetSec: readOptionalNumber(value.bufferOffsetSec),
    audioWarp: readAudioWarp(value.audioWarp),
    gain: readOptionalNumber(value.gain),
    fades: readClipFades(value.fades),
    midiOffsetBeats: readOptionalNumber(value.midiOffsetBeats),
    color: normalizeClipColor(readOptionalString(value.color)),
    midi,
    clipKind: readOptionalString(value.clipKind),
    operationId: readOptionalString(value.operationId),
    freezeSourceClipKey: readOptionalString(value.freezeSourceClipKey),
  }
}

const readEqParams = (value: JsonValue): EqParams | null => {
  if (!isJsonObject(value) || !isJsonBoolean(value.enabled) || !Array.isArray(value.bands)) return null

  const bands = value.bands.flatMap((band) => {
    if (
      !isJsonObject(band)
      || !isJsonString(band.id)
      || !isJsonNumber(band.frequency)
      || !isJsonNumber(band.gainDb)
      || !isJsonNumber(band.q)
      || !isJsonBoolean(band.enabled)
    ) return []

    return isEqBandType(band.type)
      ? [{ id: band.id, type: band.type, frequency: band.frequency, gainDb: band.gainDb, q: band.q, enabled: band.enabled }]
      : []
  })

  return bands.length === value.bands.length
    ? normalizeEqParams({
      enabled: value.enabled,
      channelMode: value.channelMode,
      adaptiveQ: isJsonBoolean(value.adaptiveQ) ? value.adaptiveQ : undefined,
      scale: readOptionalNumber(value.scale),
      outputDb: readOptionalNumber(value.outputDb),
      highQuality: isJsonBoolean(value.highQuality) ? value.highQuality : undefined,
      bands,
    })
    : null
}

const readReverbParams = (value: JsonValue): SharedReverbParams | null => {
  if (!isJsonObject(value) || !isJsonBoolean(value.enabled)) return null

  const params: ReverbParamsInput = {
    enabled: value.enabled,
    wet: readOptionalNumber(value.wet),
    decaySec: readOptionalNumber(value.decaySec),
    preDelayMs: readOptionalNumber(value.preDelayMs),
    reflections: readOptionalNumber(value.reflections),
    reflectionSpin: isJsonBoolean(value.reflectionSpin) ? value.reflectionSpin : undefined,
    reflectionModAmountMs: readOptionalNumber(value.reflectionModAmountMs),
    reflectionModRateHz: readOptionalNumber(value.reflectionModRateHz),
    'reflectionShape': readOptionalNumber(value['reflectionShape']),
    diffuse: readOptionalNumber(value.diffuse),
    size: readOptionalNumber(value.size),
    diffusion: readOptionalNumber(value.diffusion),
    density: REVERB_DENSITIES.find((density) => density === value.density),
    lowCutHz: readOptionalNumber(value.lowCutHz),
    highCutHz: readOptionalNumber(value.highCutHz),
    lowCutOn: readOptionalBoolean(value.lowCutOn),
    highCutOn: readOptionalBoolean(value.highCutOn),
    lowShelfHz: readOptionalNumber(value.lowShelfHz),
    highShelfHz: readOptionalNumber(value.highShelfHz),
    lowShelfOn: readOptionalBoolean(value.lowShelfOn),
    highShelfOn: readOptionalBoolean(value.highShelfOn),
    lowShelfDb: readOptionalNumber(value.lowShelfDb),
    highShelfDb: readOptionalNumber(value.highShelfDb),
    stereoWidth: readOptionalNumber(value.stereoWidth),
    smooth: REVERB_SMOOTHS.find((smooth) => smooth === value.smooth),
    freeze: readOptionalBoolean(value.freeze),
    flat: readOptionalBoolean(value.flat),
    cut: readOptionalBoolean(value.cut),
    chorus: readOptionalBoolean(value.chorus),
    chorusAmountMs: readOptionalNumber(value.chorusAmountMs),
    chorusRateHz: readOptionalNumber(value.chorusRateHz),
  }

  if (params.wet === undefined || params.decaySec === undefined || params.preDelayMs === undefined) return null

  return {
    ...params,
    enabled: value.enabled,
    wet: params.wet,
    decaySec: params.decaySec,
    preDelayMs: params.preDelayMs,
  }
}

const readCompressorParams = (value: JsonValue): CompressorParams | null => {
  if (!isJsonObject(value) || !isJsonBoolean(value.enabled)) return null

  if (
    !isJsonNumber(value.thresholdDb)
    || !isJsonNumber(value.ratio)
    || !isJsonNumber(value.attackMs)
    || !isJsonNumber(value.releaseMs)
    || !isJsonBoolean(value.autoRelease)
    || !isJsonNumber(value.makeupDb)
    || !isJsonNumber(value.outputDb)
    || !isJsonNumber(value.dryWet)
    || !isJsonNumber(value.kneeDb)
    || !isJsonNumber(value.lookaheadMs)
    || !isCompressorDetectorMode(value.detectorMode)
    || !isCompressorDynamicsMode(value.dynamicsMode)
    || !isCompressorEnvelopeCurve(value.envelopeCurve)
    || !isJsonObject(value.sidechain)
    || !isJsonBoolean(value.sidechain.enabled)
    || !isCompressorSidechainFilterType(value.sidechain.filterType)
    || !isJsonNumber(value.sidechain.frequencyHz)
    || !isJsonNumber(value.sidechain.q)
  ) return null

  const params: CompressorParamsInput = {
    enabled: value.enabled,
    thresholdDb: value.thresholdDb,
    ratio: value.ratio,
    attackMs: value.attackMs,
    releaseMs: value.releaseMs,
    autoRelease: value.autoRelease,
    makeupDb: value.makeupDb,
    outputDb: value.outputDb,
    dryWet: value.dryWet,
    kneeDb: value.kneeDb,
    lookaheadMs: value.lookaheadMs,
    autoMakeup: isJsonBoolean(value.autoMakeup) ? value.autoMakeup : undefined,
    detectorMode: value.detectorMode,
    dynamicsMode: value.dynamicsMode,
    envelopeCurve: value.envelopeCurve,
    sidechain: {
      enabled: value.sidechain.enabled,
      filterType: value.sidechain.filterType,
      frequencyHz: value.sidechain.frequencyHz,
      q: value.sidechain.q,
    },
  }

  return normalizeCompressorParams(params)
}

const readSaturatorParams = (value: JsonValue): SaturatorParams | null => {
  if (!isJsonObject(value) || !isJsonBoolean(value.enabled)) return null

  if (
    !isJsonBoolean(value.hiQuality)
    || !isJsonNumber(value.driveDb)
    || !isSaturatorCurve(value.curve)
    || !isJsonBoolean(value.color)
    || !isSaturatorPostClip(value.postClip)
    || !isJsonNumber(value.colorFrequencyHz)
    || !isJsonNumber(value.colorWidth)
    || !isJsonNumber(value.colorLowDb)
    || !isJsonNumber(value.colorHighDb)
    || !isJsonNumber(value.bassThresholdDb)
    || !isJsonNumber(value.warpDepth)
    || !isJsonNumber(value.warpPeriod)
    || !isJsonNumber(value.outputDb)
    || !isJsonNumber(value.dryWet)
  ) return null

  const params: SaturatorParamsInput = {
    enabled: value.enabled,
    hiQuality: value.hiQuality,
    driveDb: value.driveDb,
    curve: value.curve,
    color: value.color,
    postClip: value.postClip,
    colorFrequencyHz: value.colorFrequencyHz,
    colorWidth: value.colorWidth,
    colorLowDb: value.colorLowDb,
    colorHighDb: value.colorHighDb,
    bassThresholdDb: value.bassThresholdDb,
    warpDepth: value.warpDepth,
    warpPeriod: value.warpPeriod,
    outputDb: value.outputDb,
    dryWet: value.dryWet,
  }

  return normalizeSaturatorParams(params)
}

const readDelayParams = (value: JsonValue): DelayParams | null => {
  if (!isJsonObject(value) || !isJsonBoolean(value.enabled)) return null

  if (
    !isJsonBoolean(value.link) || !isJsonBoolean(value.pingPong) || !isJsonBoolean(value.freeze) || !isJsonBoolean(value.filterEnabled)
    || !isDelaySmoothing(value.smoothing)
    || !isJsonBoolean(value.syncLeft) || !isJsonBoolean(value.syncRight)
    || !isDelaySyncDivision(value.divisionLeft) || !isDelaySyncDivision(value.divisionRight)
    || !isDelayFeel(value.feelLeft) || !isDelayFeel(value.feelRight)
    || !isJsonNumber(value.timeLeftMs) || !isJsonNumber(value.timeRightMs)
    || !isJsonNumber(value.offsetLeftPercent) || !isJsonNumber(value.offsetRightPercent)
    || !isJsonNumber(value.feedback) || !isJsonNumber(value.dryWet)
    || !isJsonNumber(value.filterHz) || !isJsonNumber(value.filterWidth)
  ) return null

  const params: DelayParamsInput = {
    enabled: value.enabled,
    link: value.link,
    pingPong: value.pingPong,
    freeze: value.freeze,
    filterEnabled: value.filterEnabled,
    smoothing: value.smoothing,
    syncLeft: value.syncLeft,
    syncRight: value.syncRight,
    divisionLeft: value.divisionLeft,
    divisionRight: value.divisionRight,
    feelLeft: value.feelLeft,
    feelRight: value.feelRight,
    timeLeftMs: value.timeLeftMs,
    timeRightMs: value.timeRightMs,
    offsetLeftPercent: value.offsetLeftPercent,
    offsetRightPercent: value.offsetRightPercent,
    feedback: value.feedback,
    dryWet: value.dryWet,
    filterHz: value.filterHz,
    filterWidth: value.filterWidth,
  }

  return normalizeDelayParams(params)
}

const readSynthParams = (value: JsonValue): SynthParams | null => parseStrictSynthParams(value) ?? null

const readArpPattern = (value: JsonValue): ArpeggiatorParams['pattern'] | null => (
  value === 'up' || value === 'down' || value === 'updown' || value === 'downup' || value === 'up-and-down'
    || value === 'down-and-up' || value === 'converge' || value === 'diverge' || value === 'con-and-diverge'
    || value === 'pinky-up' || value === 'pinky-updown' || value === 'thumb-up' || value === 'thumb-updown'
    || value === 'play-order' || value === 'chord-trigger' || value === 'random' || value === 'random-other' || value === 'random-once' ? value : null
)

const readArpRate = (value: JsonValue): ArpeggiatorParams['rate'] | null => (
  value === '1/1' || value === '1/1d' || value === '1/1t' || value === '1/2' || value === '1/2d' || value === '1/2t'
    || value === '1/4' || value === '1/4d' || value === '1/4t' || value === '1/8' || value === '1/8d' || value === '1/8t'
    || value === '1/16' || value === '1/16d' || value === '1/16t' || value === '1/32' || value === '1/32d' || value === '1/32t'
    || value === '1/64' || value === '1/64d' || value === '1/64t' ? value : null
)

const readArpeggiatorParams = (value: JsonValue): ArpeggiatorParams | null => {
  if (!isJsonObject(value)) return null
  const pattern = readArpPattern(value.pattern)
  const rate = readArpRate(value.rate)

  if (!pattern || !rate || !isJsonBoolean(value.enabled) || !isJsonNumber(value.distance) || !isJsonNumber(value.steps)
    || !isJsonNumber(value.patternOffset) || !isJsonNumber(value.freeMs) || !isJsonNumber(value.gate) || !isJsonBoolean(value.hold)
    || !isJsonBoolean(value.velocityEnabled) || !isJsonNumber(value.velocityDecay) || !isJsonNumber(value.velocityTarget)
    || !isJsonNumber(value.interval) || !(value.repeats === null || isJsonNumber(value.repeats))
    || (value.rateMode !== 'sync' && value.rateMode !== 'free')
    || (value.retrigger !== 'off' && value.retrigger !== 'note' && value.retrigger !== 'beat')) return null

  return {
    enabled: value.enabled, pattern, rate, rateMode: value.rateMode, freeMs: value.freeMs, distance: value.distance,
    steps: value.steps, patternOffset: value.patternOffset, gate: value.gate, hold: value.hold, retrigger: value.retrigger,
    interval: value.interval, repeats: value.repeats, velocityEnabled: value.velocityEnabled,
    velocityDecay: value.velocityDecay, velocityTarget: value.velocityTarget,
  }
}

const readTrackIdTargets = (payload: JsonValue) => isJsonObject(payload) && isJsonString(payload.trackId)
  ? trackTargets(payload.trackId)
  : emptyTargets()

const readRoutingTargets = (payload: JsonValue) => {
  if (!isJsonObject(payload) || !isJsonString(payload.trackId) || !isJsonObject(payload.routing)) return emptyTargets()
  const targets = trackTargets(payload.trackId)

  if (isJsonString(payload.routing.outputTargetId)) targets.trackIds.add(payload.routing.outputTargetId)

  for (const send of readSends(payload.routing.sends) ?? []) targets.trackIds.add(send.targetId)

  return targets
}

const readTrackGroupTargets = (payload: JsonValue) => {
  if (!isJsonObject(payload) || !isJsonString(payload.trackId)) return emptyTargets()
  const targets = trackTargets(payload.trackId)

  if (isJsonString(payload.groupId)) targets.trackIds.add(payload.groupId)

  return targets
}

const parseTrackCreate = (payload: JsonObject): SharedTimelineOperation | null => {
  const color = normalizeTrackColor(readOptionalString(payload.color))

  if (payload.color !== undefined && !color) return null

  return {
    kind: 'tracks.create',
    payload: {
      name: readOptionalString(payload.name),
      index: readOptionalNumber(payload.index),
      kind: readOptionalString(payload.kind),
      channelRole: readOptionalString(payload.channelRole),
      collapsed: readOptionalBoolean(payload.collapsed),
      color,
      operationId: readOptionalString(payload.operationId),
    },
  }
}

const parseTrackLock = (payload: JsonObject): SharedTimelineOperation | null => (
  isJsonString(payload.trackId) ? { kind: 'tracks.lock', payload: { trackId: payload.trackId } } : null
)

const parseTrackUnlock = (payload: JsonObject): SharedTimelineOperation | null => (
  isJsonString(payload.trackId) ? { kind: 'tracks.unlock', payload: { trackId: payload.trackId } } : null
)

const parseClipCreate = (payload: JsonObject): SharedTimelineOperation | null => {
  const clipPayload = readSharedTimelineClipCreatePayload(payload)

  return clipPayload ? { kind: 'clips.create', payload: clipPayload } : null
}

const parseDurableClipCreate = (payload: JsonObject): SharedTimelineOperation | null => {
  const clipPayload = readSharedTimelineClipCreatePayload(payload, { durable: true })

  return clipPayload ? { kind: 'clips.create', payload: clipPayload } : null
}

const parseClipCreateMany = (payload: JsonObject): SharedTimelineOperation | null => {
  if (!Array.isArray(payload.items)) return null

  const items = payload.items.flatMap((item) => {
    const clipPayload = readSharedTimelineClipCreatePayload(item)

    return clipPayload ? [clipPayload] : []
  })

  return items.length === payload.items.length
    ? { kind: 'clips.createMany', payload: { items, operationId: readOptionalString(payload.operationId) } }
    : null
}

const parseDurableClipCreateMany = (payload: JsonObject): SharedTimelineOperation | null => {
  if (!Array.isArray(payload.items)) return null

  const items = payload.items.flatMap((item) => {
    const clipPayload = readSharedTimelineClipCreatePayload(item, { durable: true })

    return clipPayload ? [clipPayload] : []
  })

  return items.length === payload.items.length
    ? { kind: 'clips.createMany', payload: { items, operationId: readOptionalString(payload.operationId) } }
    : null
}

const parseClipRemoveMany = (payload: JsonObject): SharedTimelineOperation | null => {
  const clipIds = readStringArray(payload.clipIds)
  const operationId = readOptionalString(payload.operationId)

  return clipIds.length > 0 && operationId
    ? { kind: 'clips.removeMany', payload: { clipIds, operationId } }
    : null
}

const parseClipMoveMany = (payload: JsonObject): SharedTimelineOperation | null => {
  const moves = readMoves(payload.moves)

  return moves.length > 0 ? { kind: 'clips.moveMany', payload: { moves, basisTempoBpm: readOptionalNumber(payload.basisTempoBpm) } } : null
}

const readClipTimingPayload = (payload: JsonObject) => {
  if (
    !isJsonString(payload.clipId)
    || !isJsonNumber(payload.startSec)
    || !isJsonNumber(payload.duration)
  ) return null

  return {
    clipId: payload.clipId,
    basisTempoBpm: readOptionalNumber(payload.basisTempoBpm),
    ...normalizeClipTimingPatch({
      startSec: payload.startSec,
      duration: payload.duration,
      leftPadSec: readOptionalNumber(payload.leftPadSec),
      bufferOffsetSec: readOptionalNumber(payload.bufferOffsetSec),
      midiOffsetBeats: readOptionalNumber(payload.midiOffsetBeats),
    }),
    fades: readClipFades(payload.fades),
  }
}

const parseClipTiming = (payload: JsonObject): SharedTimelineOperation | null => {
  const timing = readClipTimingPayload(payload)

  return timing ? { kind: 'clips.setTiming', payload: timing } : null
}

const readFiniteBounds = (value: JsonObject) => (
  isJsonNumber(value.startSec) && isJsonNumber(value.duration) ? { startSec: value.startSec, duration: value.duration } : null
)

const parseClipSplit = (payload: JsonObject): SharedTimelineOperation | null => {
  const operationId = readOptionalString(payload.operationId)

  if (!operationId || !Array.isArray(payload.splits) || payload.splits.length === 0) return null

  const splits = payload.splits.flatMap((split) => {
    if (!isJsonObject(split) || !isJsonObject(split.timing) || !Array.isArray(split.creates)) return []
    const timing = readClipTimingPayload(split.timing)
    const expected = isJsonObject(split.expected) ? readFiniteBounds(split.expected) : null

    // The one operation id covers every create, so a create's own id is dropped.
    const creates = split.creates.flatMap((create) => {
      const clipPayload = readSharedTimelineClipCreatePayload(create)

      return clipPayload ? [{ ...clipPayload, operationId: undefined }] : []
    })

    return timing && expected && creates.length > 0 && creates.length === split.creates.length ? [{ timing, expected, creates }] : []
  })

  return splits.length === payload.splits.length ? { kind: 'clips.split', payload: { splits, operationId } } : null
}

const readConsolidateSource = (value: JsonValue): SharedClipConsolidateSource | null => {
  if (!isJsonObject(value) || !isJsonString(value.clipId) || !isJsonString(value.midiDigest)) return null
  const bounds = readFiniteBounds(value)

  if (!bounds || (value.midiOffsetBeats !== undefined && !isJsonNumber(value.midiOffsetBeats))) return null

  if ((value.name !== undefined && !isJsonString(value.name)) || (value.color !== undefined && !isJsonString(value.color))) return null

  return { clipId: value.clipId, ...bounds, midiOffsetBeats: value.midiOffsetBeats, midiDigest: value.midiDigest, name: readOptionalString(value.name), color: readOptionalString(value.color) }
}

const parseClipConsolidate = (payload: JsonObject): SharedTimelineOperation | null => {
  const operationId = readOptionalString(payload.operationId)

  if (!operationId || !Array.isArray(payload.consolidations) || payload.consolidations.length === 0) return null

  const consolidations = payload.consolidations.flatMap((consolidation) => {
    if (!isJsonObject(consolidation) || !Array.isArray(consolidation.creates) || !Array.isArray(consolidation.sources)) return []

    const sources = consolidation.sources.flatMap((source) => {
      const read = readConsolidateSource(source)

      return read ? [read] : []
    })

    // The one operation id covers every create, so a create's own id is dropped.
    const creates = consolidation.creates.flatMap((create) => {
      const clipPayload = readSharedTimelineClipCreatePayload(create)

      return clipPayload ? [{ ...clipPayload, operationId: undefined }] : []
    })

    return creates.length > 0 && creates.length === consolidation.creates.length && sources.length > 0 && sources.length === consolidation.sources.length
      ? [{ creates, sources }]
      : []
  })

  return consolidations.length === payload.consolidations.length ? { kind: 'clips.consolidate', payload: { consolidations, operationId } } : null
}

const readClipConsolidateTargets = (payload: JsonValue): SharedTimelineOperationTargets => {
  if (!isJsonObject(payload) || !Array.isArray(payload.consolidations)) return emptyTargets()
  const targets = emptyTargets()

  for (const consolidation of payload.consolidations) {
    if (!isJsonObject(consolidation)) continue

    for (const source of Array.isArray(consolidation.sources) ? consolidation.sources : []) {
      if (isJsonObject(source) && isJsonString(source.clipId)) targets.clipIds.add(source.clipId)
    }

    for (const create of Array.isArray(consolidation.creates) ? consolidation.creates : []) {
      if (isJsonObject(create) && isJsonString(create.trackId)) targets.trackIds.add(create.trackId)
    }
  }

  return targets
}

const readClipSplitTargets = (payload: JsonValue): SharedTimelineOperationTargets => {
  if (!isJsonObject(payload) || !Array.isArray(payload.splits)) return emptyTargets()
  const targets = emptyTargets()

  for (const split of payload.splits) {
    if (!isJsonObject(split)) continue

    if (isJsonObject(split.timing) && isJsonString(split.timing.clipId)) targets.clipIds.add(split.timing.clipId)

    if (!Array.isArray(split.creates)) continue

    for (const create of split.creates) {
      if (isJsonObject(create) && isJsonString(create.trackId)) targets.trackIds.add(create.trackId)
    }
  }

  return targets
}

const parseClipTimingAndAudioWarp = (payload: JsonObject): SharedTimelineOperation | null => {
  const timing = readClipTimingPayload(payload)

  if (!timing) return null
  const audioWarp = readAudioWarp(payload.audioWarp)

  return {
    kind: 'clips.setTimingAndAudioWarp',
    payload: audioWarp ? { ...timing, audioWarp } : timing,
  }
}

const parseClipAudioWarp = (payload: JsonObject): SharedTimelineOperation | null => {
  const audioWarp = readAudioWarp(payload.audioWarp)

  return isJsonString(payload.clipId) && audioWarp
    ? { kind: 'clips.setAudioWarp', payload: { clipId: payload.clipId, audioWarp } }
    : null
}

const parseClipGain = (payload: JsonObject): SharedTimelineOperation | null => (
  isJsonString(payload.clipId) && isJsonNumber(payload.gain)
    ? { kind: 'clips.setGain', payload: { clipId: payload.clipId, gain: normalizeClipGain(payload.gain) } }
    : null
)

const parseClipFades = (payload: JsonObject): SharedTimelineOperation | null => {
  const fades = readClipFades(payload.fades)

  return isJsonString(payload.clipId) && fades
    ? { kind: 'clips.setFades', payload: { clipId: payload.clipId, fades } }
    : null
}

const parseClipColor = (payload: JsonObject): SharedTimelineOperation | null => {
  const color = normalizeClipColor(readOptionalString(payload.color))

  return isJsonString(payload.clipId) && color
    ? { kind: 'clips.setColor', payload: { clipId: payload.clipId, color } }
    : null
}

const parseClipMidi = (payload: JsonObject): SharedTimelineOperation | null => {
  if (
    !isJsonString(payload.clipId)
    || !isJsonString(payload.operationId)
    || payload.operationId.length === 0
    || !isJsonObject(payload.midi)
    || Object.keys(payload).some((key) => key !== 'clipId' && key !== 'midi' && key !== 'operationId')
  ) return null
  let midi: MidiClip

  try {
    midi = normalizeMidiClip(payload.midi)
  } catch {
    return null
  }

  return {
    kind: 'clips.setMidi',
    payload: {
      clipId: payload.clipId,
      operationId: payload.operationId,
      midi,
    },
  }
}

const parseClipMidiAndTiming = (payload: JsonObject): SharedTimelineOperation | null => {
  if (
    !isJsonString(payload.clipId)
    || !isJsonNumber(payload.startSec)
    || !isJsonNumber(payload.duration)
    || !isJsonString(payload.operationId)
    || payload.operationId.length === 0
    || !isJsonObject(payload.midi)
    || Object.keys(payload).some((key) => !['clipId', 'startSec', 'duration', 'midi', 'operationId'].includes(key))
  ) return null

  try {
    return {
      kind: 'clips.setMidiAndTiming',
      payload: {
        clipId: payload.clipId,
        startSec: payload.startSec,
        duration: payload.duration,
        basisTempoBpm: readOptionalNumber(payload.basisTempoBpm),
        midi: normalizeMidiClip(payload.midi),
        operationId: payload.operationId,
      },
    }
  } catch {
    return null
  }
}

const parseTrackRouting = (payload: JsonObject): SharedTimelineOperation | null => {
  if (!isJsonString(payload.trackId) || !isJsonObject(payload.routing)) return null

  return {
    kind: 'tracks.setRouting',
    payload: {
      trackId: payload.trackId,
      routing: {
        outputTargetId: readOptionalString(payload.routing.outputTargetId),
        sends: readSends(payload.routing.sends),
      },
    },
  }
}

const parseSidechainRoute = (payload: JsonObject): SharedTimelineOperation | null => (
  isJsonString(payload.projectId)
  && isJsonString(payload.sourceTrackId)
  && isJsonString(payload.targetTrackId)
  && isJsonString(payload.effectInstanceId)
  && payload.effectInstanceId.length > 0
    ? {
        kind: 'sidechains.setRoute',
        payload: {
          projectId: payload.projectId,
          sourceTrackId: payload.sourceTrackId,
          targetTrackId: payload.targetTrackId,
          effectInstanceId: payload.effectInstanceId,
        },
      }
    : null
)

const parseSidechainRemoval = (payload: JsonObject): SharedTimelineOperation | null => (
  isJsonString(payload.projectId)
  && isJsonString(payload.targetTrackId)
  && isJsonString(payload.effectInstanceId)
  && payload.effectInstanceId.length > 0
    ? { kind: 'sidechains.removeRoute', payload: { projectId: payload.projectId, targetTrackId: payload.targetTrackId, effectInstanceId: payload.effectInstanceId } }
    : null
)

const parseTrackGroup = (payload: JsonObject): SharedTimelineOperation | null => (
  isJsonString(payload.trackId)
    ? { kind: 'tracks.setGroup', payload: { trackId: payload.trackId, groupId: readOptionalNullableString(payload.groupId) } }
    : null
)

const parseTrackReorderAndGroup = (payload: JsonObject): SharedTimelineOperation | null => {
  if (!Array.isArray(payload.updates)) return null

  const updates = payload.updates.flatMap((update) => {
    if (!isJsonObject(update) || !isJsonString(update.trackId) || !isJsonNumber(update.index)) return []

    return [{
      trackId: update.trackId,
      index: update.index,
      groupId: isJsonString(update.groupId) || update.groupId === null ? update.groupId : undefined,
      outputTargetId: isJsonString(update.outputTargetId) || update.outputTargetId === null ? update.outputTargetId : undefined,
    }]
  })

  return updates.length === payload.updates.length
    ? { kind: 'tracks.reorderAndGroup', payload: { updates } }
    : null
}

const isUngroupRestoreEffectType = (value: JsonValue): value is SharedUngroupRestoreEffect['type'] => (
  isAudioEffectKind(value)
  || value === 'instrument'
  || value === 'synth'
  || value === 'arpeggiator'
)

const readAutomationPoints = (parameterId: string, value: JsonValue): AutomationPoint[] | null => {
  const descriptor = getAutomationParameterDescriptor(parameterId)

  if (!descriptor || !Array.isArray(value)) return null
  const points: AutomationPoint[] = []

  for (const point of value) {
    if (
      isJsonObject(point)
      && isJsonString(point.id)
      && isJsonNumber(point.timeSec)
      && isJsonNumber(point.value)
    ) {
      points.push({
        id: point.id,
        timeSec: point.timeSec,
        value: point.value,
        interpolation: point.interpolation === 'hold' ? 'hold' : 'linear',
      })
    }
  }

  return normalizeAutomationPoints(points, descriptor)
}

export const normalizeSharedUngroupRestoreEffects = (value: JsonValue): SharedUngroupRestoreEffect[] | null => {
  if (!Array.isArray(value)) return null
  const effects: SharedUngroupRestoreEffect[] = []
  const effectKeys = new Set<string>()

  for (const effect of value) {
    if (!isJsonObject(effect) || !isUngroupRestoreEffectType(effect.type) || !('params' in effect)) return null

    if (effect.instanceId !== undefined && (!isJsonString(effect.instanceId) || effect.instanceId.length === 0)) return null

    if (effect.index !== undefined && (!isJsonNumber(effect.index) || !Number.isInteger(effect.index) || effect.index < 0)) return null
    const instanceId = isJsonString(effect.instanceId) ? effect.instanceId : undefined
    const index = isJsonNumber(effect.index) ? effect.index : undefined
    const paramsVersion = readParamsVersion(effect.paramsVersion)

    if (paramsVersion === null) return null

    if (!isAudioEffectKind(effect.type) && (instanceId !== undefined || index !== undefined)) return null

    const params = (() => {
      if (isAudioEffectKind(effect.type) && isModulationOperationKind(effect.type)) return readModulationEnvelope(effect.type, effect.params)?.params ?? null

      switch (effect.type) {
        case 'utility':
          return readProcessorEnvelope('utility', effect.params)
        case 'eq':
          return readEqParams(effect.params)
        case 'gate':
          return readProcessorEnvelope('gate', effect.params)
        case 'limiter':
          return readProcessorEnvelope('limiter', effect.params)
        case 'compressor':
          return readCompressorParams(effect.params)
        case 'saturator':
          return readSaturatorParams(effect.params)
        case 'delay':
          return readDelayParams(effect.params)
        case 'reverb':
          return readReverbParams(effect.params)
        case 'spectral':
          return parseSpectralParams(effect.params)
        case 'instrument':
          return readTrackInstrumentParams(effect.params)
        case 'synth':
          return readSynthParams(effect.params)
        case 'arpeggiator':
          return readArpeggiatorParams(effect.params)
      }
    })()

    if (!params) return null
    const effectKey = `${effect.type}:${instanceId ?? ''}`

    if (effectKeys.has(effectKey)) return null
    effectKeys.add(effectKey)
    effects.push({
      type: effect.type,
      instanceId,
      index,
      params,
      paramsVersion,
    })
  }

  return effects
}

export const normalizeSharedUngroupRestoreAutomation = (value: JsonValue): SharedUngroupRestoreAutomation[] | null => {
  if (!Array.isArray(value)) return null
  const automation: SharedUngroupRestoreAutomation[] = []
  const targetKeys = new Set<string>()

  for (const envelope of value) {
    if (!isJsonObject(envelope) || !isJsonString(envelope.parameterId) || !isJsonBoolean(envelope.enabled) || !isJsonNumber(envelope.updatedAt) || !Array.isArray(envelope.points)) return null

    if (!isAutomationParameterSupportedForTarget(envelope.parameterId, 'track')) return null

    if (envelope.effectInstanceId !== undefined && (!isJsonString(envelope.effectInstanceId) || envelope.effectInstanceId.length === 0)) return null
    const points = readAutomationPoints(envelope.parameterId, envelope.points)

    if (!points) return null
    const effectInstanceId = isJsonString(envelope.effectInstanceId) ? envelope.effectInstanceId : undefined
    const targetKey = automationTargetKey({ kind: 'track', trackId: 'restore-group', effectInstanceId }, envelope.parameterId)

    if (targetKeys.has(targetKey)) return null
    targetKeys.add(targetKey)
    automation.push({ effectInstanceId, parameterId: envelope.parameterId, enabled: envelope.enabled, points, updatedAt: envelope.updatedAt })
  }

  return automation
}

const parseTrackUngroup = (payload: JsonObject): SharedTimelineOperation | null => (
  isJsonString(payload.groupId)
    ? { kind: 'tracks.ungroup', payload: { groupId: payload.groupId, operationId: readOptionalString(payload.operationId) } }
    : null
)

const parseTrackRestoreUngroup = (payload: JsonObject): SharedTimelineOperation | null => {
  if (!isJsonObject(payload.group) || !Array.isArray(payload.children)) return null
  const group = payload.group

  if (!isJsonNumber(group.index) || !isJsonNumber(group.volume) || !Array.isArray(group.sends)) return null

  if (group.kind !== undefined && !isJsonString(group.kind)) return null

  if (group.name !== undefined && !isJsonString(group.name)) return null

  if (group.historyRef !== undefined && !isJsonString(group.historyRef)) return null

  if (group.parentGroupId !== undefined && !isJsonString(group.parentGroupId)) return null

  if (group.collapsed !== undefined && !isJsonBoolean(group.collapsed)) return null

  if (group.color !== undefined && (!isJsonString(group.color) || !normalizeTrackColor(group.color))) return null

  if (group.muted !== undefined && !isJsonBoolean(group.muted)) return null

  if (group.pan !== undefined && !isJsonNumber(group.pan)) return null

  if (group.soloed !== undefined && !isJsonBoolean(group.soloed)) return null

  if (group.outputTargetId !== undefined && !isJsonString(group.outputTargetId)) return null

  const sends = group.sends.flatMap((send) => (
    isJsonObject(send) && isJsonString(send.targetId) && isJsonNumber(send.amount)
      && (send.tap === undefined || send.tap === 'pre-fx' || send.tap === 'pre-fader' || send.tap === 'post-fader')
      ? [{ targetId: send.targetId, amount: send.amount, tap: send.tap }]
      : []
  ))

  if (sends.length !== group.sends.length) return null

  const children = payload.children.flatMap((child) => (
    isJsonObject(child) && isJsonString(child.trackId) && isJsonBoolean(child.outputToGroup) && (child.outputTargetId === undefined || isJsonString(child.outputTargetId))
      ? [{ trackId: child.trackId, outputTargetId: isJsonString(child.outputTargetId) ? child.outputTargetId : undefined, outputToGroup: child.outputToGroup }]
      : []
  ))

  if (children.length !== payload.children.length) return null
  const effects = normalizeSharedUngroupRestoreEffects(payload.effects)
  const automation = normalizeSharedUngroupRestoreAutomation(payload.automation)

  if (!effects || !automation || (payload.sidechainRoutes !== undefined && !Array.isArray(payload.sidechainRoutes))) return null
  const sidechainRouteInput = Array.isArray(payload.sidechainRoutes) ? payload.sidechainRoutes : []

  const sidechainRoutes = sidechainRouteInput.flatMap((route) => (
    isJsonObject(route)
    && (route.sourceTrackId === undefined || isJsonString(route.sourceTrackId))
    && (route.targetTrackId === undefined || isJsonString(route.targetTrackId))
    && isJsonString(route.effectInstanceId)
    && route.sourceTrackId !== route.targetTrackId
      ? [{
          sourceTrackId: isJsonString(route.sourceTrackId) ? route.sourceTrackId : undefined,
          targetTrackId: isJsonString(route.targetTrackId) ? route.targetTrackId : undefined,
          effectInstanceId: route.effectInstanceId,
        }]
      : []
  ))

  if (sidechainRoutes.length !== sidechainRouteInput.length) return null

  return {
    kind: 'tracks.restoreUngroup',
    payload: {
      group: {
        name: isJsonString(group.name) ? group.name : undefined,
        index: group.index,
        kind: isJsonString(group.kind) ? group.kind : undefined,
        historyRef: isJsonString(group.historyRef) ? group.historyRef : undefined,
        parentGroupId: isJsonString(group.parentGroupId) ? group.parentGroupId : undefined,
        collapsed: isJsonBoolean(group.collapsed) ? group.collapsed : undefined,
        color: isJsonString(group.color) ? normalizeTrackColor(group.color) : undefined,
        volume: group.volume,
        pan: group.pan === undefined ? undefined : normalizeMixerPan(group.pan),
        muted: isJsonBoolean(group.muted) ? group.muted : undefined,
        soloed: isJsonBoolean(group.soloed) ? group.soloed : undefined,
        outputTargetId: isJsonString(group.outputTargetId) ? group.outputTargetId : undefined,
        sends,
      },
      children,
      effects,
      automation,
      sidechainRoutes: payload.sidechainRoutes === undefined ? undefined : sidechainRoutes,
      operationId: readOptionalString(payload.operationId),
    },
  }
}

const parseTrackCollapsed = (payload: JsonObject): SharedTimelineOperation | null => (
  isJsonString(payload.trackId) && isJsonBoolean(payload.collapsed)
    ? { kind: 'tracks.setCollapsed', payload: { trackId: payload.trackId, collapsed: payload.collapsed } }
    : null
)

const parseTrackColor = (payload: JsonObject): SharedTimelineOperation | null => (
  isJsonString(payload.trackId)
    && (payload.color === undefined || normalizeTrackColor(readOptionalString(payload.color)))
    ? { kind: 'tracks.setColor', payload: { trackId: payload.trackId, color: normalizeTrackColor(readOptionalString(payload.color)) } }
    : null
)

const parseTrackColorCascade = (payload: JsonObject): SharedTimelineOperation | null => (
  isJsonString(payload.rootTrackId) && isJsonBoolean(payload.cascadeClipColors)
    && (payload.color === null || payload.color === undefined || normalizeTrackColor(readOptionalString(payload.color)))
    ? {
        kind: 'tracks.setColorCascade',
        payload: {
          rootTrackId: payload.rootTrackId,
          color: payload.color === null ? null : normalizeTrackColor(readOptionalString(payload.color)),
          cascadeClipColors: payload.cascadeClipColors,
        },
      }
    : null
)

const parseTrackColorBatch = (payload: JsonObject): SharedTimelineOperation | null => {
  if (!Array.isArray(payload.trackUpdates) || !Array.isArray(payload.clipUpdates)) return null

  const trackUpdates = payload.trackUpdates.flatMap((update) => (
    isJsonObject(update) && isJsonString(update.trackId)
      && (update.color === null || update.color === undefined || normalizeTrackColor(readOptionalString(update.color)))
      ? [{ trackId: update.trackId, color: update.color === null ? null : normalizeTrackColor(readOptionalString(update.color)) }]
      : []
  ))

  const clipUpdates = payload.clipUpdates.flatMap((update) => (
    isJsonObject(update) && isJsonString(update.clipId) && isJsonString(update.color) && normalizeClipColor(update.color)
      ? [{ clipId: update.clipId, color: update.color }]
      : []
  ))

  return trackUpdates.length === payload.trackUpdates.length && clipUpdates.length === payload.clipUpdates.length
    ? { kind: 'tracks.applyColorBatch', payload: { trackUpdates, clipUpdates } }
    : null
}

const parseTrackVolume = (payload: JsonObject): SharedTimelineOperation | null => (
  isJsonString(payload.trackId) && isJsonNumber(payload.volume)
    ? { kind: 'tracks.setVolume', payload: { trackId: payload.trackId, volume: normalizeMixerVolume(payload.volume) } }
    : null
)

const parseTrackPan = (payload: JsonObject): SharedTimelineOperation | null => (
  isJsonString(payload.trackId) && isJsonNumber(payload.pan)
    ? { kind: 'tracks.setPan', payload: { trackId: payload.trackId, pan: normalizeMixerPan(payload.pan) } }
    : null
)

const parseTrackSendAmount = (payload: JsonObject): SharedTimelineOperation | null => (
  isJsonString(payload.trackId) && isJsonString(payload.targetId) && isJsonNumber(payload.amount)
  && (payload.tap === undefined || payload.tap === 'pre-fx' || payload.tap === 'pre-fader' || payload.tap === 'post-fader')
    ? { kind: 'tracks.setSendAmount', payload: { trackId: payload.trackId, targetId: payload.targetId, amount: payload.amount, tap: payload.tap } }
    : null
)

const readSendAmountTargets = (payload: JsonValue) => {
  if (!isJsonObject(payload) || !isJsonString(payload.trackId) || !isJsonString(payload.targetId)) return emptyTargets()
  const targets = trackTargets(payload.trackId)
  targets.trackIds.add(payload.targetId)

  return targets
}

const parseTrackMix = (payload: JsonObject): SharedTimelineOperation | null => (
  isJsonString(payload.trackId)
    ? {
        kind: 'tracks.setMix',
        payload: {
          trackId: payload.trackId,
          muted: isJsonBoolean(payload.muted) ? payload.muted : undefined,
          soloed: isJsonBoolean(payload.soloed) ? payload.soloed : undefined,
        },
      }
    : null
)

const parseMasterVolume = (payload: JsonObject): SharedTimelineOperation | null => (
  isJsonNumber(payload.volume)
    ? { kind: 'mixer.setMasterVolume', payload: { volume: normalizeMasterVolume(payload.volume) } }
    : null
)

const parseTrackEq = (payload: JsonObject): SharedTimelineOperation | null => {
  const params = readEqParams(payload.params)
  const identity = params ? effectPayload(params, payload) : null

  return isJsonString(payload.trackId) && identity ? { kind: 'effects.setEqParams', payload: { trackId: payload.trackId, ...identity } } : null
}

const parseTrackProcessor = (
  kind: ProcessorEnvelopeKind,
  payload: JsonObject,
): SharedTimelineOperation | null => {
  const params = readProcessorEnvelope(kind, payload.params)
  const instanceId = readRequiredInstanceId(payload.instanceId)
  const paramsVersion = readParamsVersion(payload.paramsVersion)

  if (!isJsonString(payload.trackId) || !params || !instanceId || paramsVersion === null) return null

  return buildEffectParamsOperation(normalizeAudioEffectRow(kind, params), instanceId, payload.trackId, paramsVersion)
}

const parseModulationEffect = (
  payload: JsonObject,
  target: 'track' | 'master',
): SharedTimelineOperation | null => {
  const instanceId = readRequiredInstanceId(payload.instanceId)
  const envelope = readModulationEnvelope(payload.effect, payload.params)
  const paramsVersion = readParamsVersion(payload.paramsVersion)

  if (!instanceId || !envelope || paramsVersion === null) return null

  if (target === 'master') return buildEffectParamsOperation(envelope, instanceId, undefined, paramsVersion)

  return isJsonString(payload.trackId) ? buildEffectParamsOperation(envelope, instanceId, payload.trackId, paramsVersion) : null
}

const parseTrackReverb = (payload: JsonObject): SharedTimelineOperation | null => {
  const params = readReverbParams(payload.params)
  const identity = params ? effectPayload(params, payload) : null

  return isJsonString(payload.trackId) && identity ? { kind: 'effects.setReverbParams', payload: { trackId: payload.trackId, ...identity } } : null
}

const parseTrackCompressor = (payload: JsonObject): SharedTimelineOperation | null => {
  const params = readCompressorParams(payload.params)
  const identity = params ? effectPayload(params, payload) : null

  return isJsonString(payload.trackId) && identity ? { kind: 'effects.setCompressorParams', payload: { trackId: payload.trackId, ...identity } } : null
}

const parseTrackSaturator = (payload: JsonObject): SharedTimelineOperation | null => {
  const params = readSaturatorParams(payload.params)
  const identity = params ? effectPayload(params, payload) : null

  return isJsonString(payload.trackId) && identity ? { kind: 'effects.setSaturatorParams', payload: { trackId: payload.trackId, ...identity } } : null
}

const parseTrackDelay = (payload: JsonObject): SharedTimelineOperation | null => {
  const params = readDelayParams(payload.params)
  const identity = params ? effectPayload(params, payload) : null

  return isJsonString(payload.trackId) && identity ? { kind: 'effects.setDelayParams', payload: { trackId: payload.trackId, ...identity } } : null
}

const parseSpectralParams = (value: JsonValue): SpectralParamsEnvelope | null => {
  if (!isJsonObject(value)) return null
  const normalized = normalizeSpectralParamsEnvelope(value)

  return value.version === 1 && isJsonObject(value.state) ? normalized : null
}

const parseTrackSpectral = (payload: JsonObject): SharedTimelineOperation | null => {
  const params = parseSpectralParams(payload.params)
  const instanceId = readRequiredInstanceId(payload.instanceId)
  const paramsVersion = readParamsVersion(payload.paramsVersion)

  return isJsonString(payload.trackId) && params && instanceId && paramsVersion !== null
    ? { kind: 'effects.setSpectralParams', payload: { trackId: payload.trackId, params, instanceId, paramsVersion } }
    : null
}

const parseTrackAudioChainReorder = (payload: JsonObject): SharedTimelineOperation | null => {
  const order = readAudioEffectOrder(payload.order)

  return isJsonString(payload.trackId) && order ? { kind: 'effects.reorderAudioChain', payload: { trackId: payload.trackId, order } } : null
}

const parseRestoreEffectChain = (payload: JsonObject): SharedTimelineOperation | null => {
  if (!isJsonString(payload.trackId) || !isJsonString(payload.operationId) || payload.operationId.length === 0 || !Array.isArray(payload.audioEffects)) return null

  const restored = normalizeSharedUngroupRestoreEffects(payload.audioEffects.map((effect) => (
    isJsonObject(effect) ? { type: effect.kind, instanceId: effect.id, params: effect.params, paramsVersion: effect.paramsVersion } : effect
  )))

  if (!restored || restored.length !== payload.audioEffects.length) return null

  const audioEffects = restored.flatMap((effect) => (
    isAudioEffectKind(effect.type) && effect.instanceId
      ? [{ id: effect.instanceId, kind: effect.type, params: effect.params, paramsVersion: effect.paramsVersion }]
      : []
  ))

  if (audioEffects.length !== restored.length) return null
  const instrument = payload.instrument === undefined ? undefined : readTrackInstrumentParams(payload.instrument)
  const arpeggiator = payload.arpeggiator === undefined ? undefined : readArpeggiatorParams(payload.arpeggiator)

  if ((payload.instrument !== undefined && !instrument) || (payload.arpeggiator !== undefined && !arpeggiator)) return null

  return {
    kind: 'effects.restoreChain',
    payload: {
      trackId: payload.trackId,
      audioEffects,
      instrument: instrument ? instrument : undefined,
      arpeggiator: arpeggiator ? arpeggiator : undefined,
      operationId: payload.operationId,
    },
  }
}

const parseRemoveAudioEffect = (payload: JsonObject): SharedTimelineOperation | null => {
  if (!isAudioEffectKind(payload.effect)) return null
  const instanceId = readRequiredInstanceId(payload.instanceId)

  if (!instanceId) return null

  if (payload.targetType === 'master') {
    return { kind: 'effects.removeAudioEffect', payload: { targetType: 'master', effect: payload.effect, instanceId } }
  }

  if (payload.targetType === 'track' && isJsonString(payload.trackId)) {
    return { kind: 'effects.removeAudioEffect', payload: { targetType: 'track', trackId: payload.trackId, effect: payload.effect, instanceId } }
  }

  return null
}

const parseTrackSynth = (payload: JsonObject): SharedTimelineOperation | null => {
  const params = readSynthParams(payload.params)
  const instanceId = readRequiredInstanceId(payload.instanceId)

  return isJsonString(payload.trackId) && params && instanceId
    ? { kind: 'effects.setSynthParams', payload: { trackId: payload.trackId, params, instanceId } }
    : null
}

const readTrackInstrumentParams = (value: JsonValue): TrackInstrumentParams | null => {
  if (
    isJsonObject(value)
    && value.kind === 'synth'
    && isJsonString(value.instanceId)
    && value.instanceId
  ) {
    const params = readSynthParams(value.params)

    return params ? { kind: 'synth', instanceId: value.instanceId, params } : null
  }

  return normalizeTrackInstrumentParams(value) ?? null
}

const parseTrackInstrument = (payload: JsonObject): SharedTimelineOperation | null => {
  const instrument = readTrackInstrumentParams(payload.instrument)

  return isJsonString(payload.trackId) && instrument
    ? { kind: 'instruments.setTrackInstrument', payload: { trackId: payload.trackId, instrument } }
    : null
}

const parseTrackDeviceRemoval = (
  kind: 'instruments.removeTrackInstrument' | 'effects.removeArpeggiator',
  payload: JsonObject,
): SharedTimelineOperation | null => (
  isJsonString(payload.trackId)
  && isJsonString(payload.operationId)
  && payload.operationId.length > 0
  && Object.keys(payload).every((key) => key === 'trackId' || key === 'operationId')
    ? { kind, payload: { trackId: payload.trackId, operationId: payload.operationId } }
    : null
)

const parseTrackArpeggiator = (payload: JsonObject): SharedTimelineOperation | null => {
  const params = readArpeggiatorParams(payload.params)

  return isJsonString(payload.trackId) && params ? { kind: 'effects.setArpeggiatorParams', payload: { trackId: payload.trackId, params } } : null
}

const parseMasterEq = (payload: JsonObject): SharedTimelineOperation | null => {
  const params = readEqParams(payload.params)
  const identity = params ? effectPayload(params, payload) : null

  return identity ? { kind: 'effects.setMasterEqParams', payload: identity } : null
}

const parseMasterProcessor = (
  kind: ProcessorEnvelopeKind,
  payload: JsonObject,
): SharedTimelineOperation | null => {
  const params = readProcessorEnvelope(kind, payload.params)
  const instanceId = readRequiredInstanceId(payload.instanceId)
  const paramsVersion = readParamsVersion(payload.paramsVersion)

  if (!params || !instanceId || paramsVersion === null) return null

  return buildEffectParamsOperation(normalizeAudioEffectRow(kind, params), instanceId, undefined, paramsVersion)
}

const parseMasterReverb = (payload: JsonObject): SharedTimelineOperation | null => {
  const params = readReverbParams(payload.params)
  const identity = params ? effectPayload(params, payload) : null

  return identity ? { kind: 'effects.setMasterReverbParams', payload: identity } : null
}

const parseMasterCompressor = (payload: JsonObject): SharedTimelineOperation | null => {
  const params = readCompressorParams(payload.params)
  const identity = params ? effectPayload(params, payload) : null

  return identity ? { kind: 'effects.setMasterCompressorParams', payload: identity } : null
}

const parseMasterSaturator = (payload: JsonObject): SharedTimelineOperation | null => {
  const params = readSaturatorParams(payload.params)
  const identity = params ? effectPayload(params, payload) : null

  return identity ? { kind: 'effects.setMasterSaturatorParams', payload: identity } : null
}

const parseMasterDelay = (payload: JsonObject): SharedTimelineOperation | null => {
  const params = readDelayParams(payload.params)
  const identity = params ? effectPayload(params, payload) : null

  return identity ? { kind: 'effects.setMasterDelayParams', payload: identity } : null
}

const parseMasterSpectral = (payload: JsonObject): SharedTimelineOperation | null => {
  const params = parseSpectralParams(payload.params)
  const instanceId = readRequiredInstanceId(payload.instanceId)
  const paramsVersion = readParamsVersion(payload.paramsVersion)

  return params && instanceId && paramsVersion !== null
    ? { kind: 'effects.setMasterSpectralParams', payload: { params, instanceId, paramsVersion } }
    : null
}

const parseMasterAudioChainReorder = (payload: JsonObject): SharedTimelineOperation | null => {
  const order = readAudioEffectOrder(payload.order)

  return order ? { kind: 'effects.reorderMasterAudioChain', payload: { order } } : null
}

const readAutomationTargetKind = (value: JsonValue): 'track' | 'master' | null => (
  value === 'track' || value === 'master' ? value : null
)

const parseAutomationSetEnvelope = (payload: JsonObject): SharedTimelineOperation | null => {
  const targetKind = readAutomationTargetKind(payload.targetKind)

  if (!targetKind || !isJsonString(payload.parameterId) || !isJsonBoolean(payload.enabled) || !isJsonNumber(payload.updatedAt)) return null

  if (targetKind === 'track' && !isJsonString(payload.trackId)) return null
  const trackId = targetKind === 'track' && isJsonString(payload.trackId) ? payload.trackId : undefined
  const effectInstanceId = isJsonString(payload.effectInstanceId) ? payload.effectInstanceId : undefined

  if (!isAutomationParameterSupportedForTarget(payload.parameterId, targetKind)) return null
  const points = readAutomationPoints(payload.parameterId, payload.points)

  return points ? {
    kind: 'automation.setEnvelope',
    payload: {
      targetKind,
      trackId,
      effectInstanceId,
      parameterId: payload.parameterId,
      enabled: payload.enabled,
      points,
      updatedAt: payload.updatedAt,
      basisTempoBpm: readOptionalNumber(payload.basisTempoBpm),
    },
  } : null
}

const parseAutomationDeleteEnvelope = (payload: JsonObject): SharedTimelineOperation | null => {
  const targetKind = readAutomationTargetKind(payload.targetKind)

  if (!targetKind || !isJsonString(payload.parameterId)) return null

  if (targetKind === 'track' && !isJsonString(payload.trackId)) return null
  const trackId = targetKind === 'track' && isJsonString(payload.trackId) ? payload.trackId : undefined
  const effectInstanceId = isJsonString(payload.effectInstanceId) ? payload.effectInstanceId : undefined

  if (!isAutomationParameterSupportedForTarget(payload.parameterId, targetKind)) return null

  return {
    kind: 'automation.deleteEnvelope',
    payload: {
      targetKind,
      trackId,
      effectInstanceId,
      parameterId: payload.parameterId,
    },
  }
}

const sharedTimelineOperationDescriptors: OperationDescriptor[] = [
  { kind: 'tracks.create', parse: parseTrackCreate, targets: emptyTargets, durableQueue: true },
  { kind: 'tracks.lock', parse: parseTrackLock, targets: readTrackIdTargets, durableQueue: false },
  { kind: 'tracks.unlock', parse: parseTrackUnlock, targets: readTrackIdTargets, durableQueue: false },
  { kind: 'clips.create', parse: parseClipCreate, targets: readTrackIdTargets, durableQueue: true },
  {
    kind: 'clips.createMany',
    parse: parseClipCreateMany,
    targets: (payload) => {
      if (!isJsonObject(payload) || !Array.isArray(payload.items)) return emptyTargets()
      const targets = emptyTargets()

      for (const item of payload.items) {
        if (isJsonObject(item) && isJsonString(item.trackId)) targets.trackIds.add(item.trackId)
      }

      return targets
    },
    durableQueue: true,
  },
  {
    kind: 'clips.removeMany',
    parse: parseClipRemoveMany,
    targets: (payload) => isJsonObject(payload) ? clipTargets(readStringArray(payload.clipIds)) : emptyTargets(),
    durableQueue: true,
  },
  {
    kind: 'clips.moveMany',
    parse: parseClipMoveMany,
    targets: (payload) => {
      if (!isJsonObject(payload)) return emptyTargets()
      const targets = emptyTargets()

      for (const move of readMoves(payload.moves)) {
        targets.trackIds.add(move.trackId)
        targets.clipIds.add(move.clipId)
      }

      return targets
    },
    durableQueue: true,
  },
  {
    kind: 'clips.setTiming',
    parse: parseClipTiming,
    targets: readClipIdTargets,
    durableQueue: true,
  },
  { kind: 'clips.split', parse: parseClipSplit, targets: readClipSplitTargets, durableQueue: true },
  // Not queued: the undo entry needs the recovery ids of the deleted sources, which only the server's answer holds.
  { kind: 'clips.consolidate', parse: parseClipConsolidate, targets: readClipConsolidateTargets, durableQueue: false },
  {
    kind: 'clips.setTimingAndAudioWarp',
    parse: parseClipTimingAndAudioWarp,
    targets: readClipIdTargets,
    durableQueue: true,
  },
  {
    kind: 'clips.setAudioWarp',
    parse: parseClipAudioWarp,
    targets: readClipIdTargets,
    durableQueue: true,
  },
  {
    kind: 'clips.setGain',
    parse: parseClipGain,
    targets: readClipIdTargets,
    durableQueue: true,
  },
  {
    kind: 'clips.setFades',
    parse: parseClipFades,
    targets: readClipIdTargets,
    durableQueue: true,
  },
  { kind: 'clips.setColor', parse: parseClipColor, targets: readClipIdTargets, durableQueue: true },
  { kind: 'clips.setMidi', parse: parseClipMidi, targets: readClipIdTargets, durableQueue: true },
  { kind: 'clips.setMidiAndTiming', parse: parseClipMidiAndTiming, targets: readClipIdTargets, durableQueue: true },
  { kind: 'tracks.setRouting', parse: parseTrackRouting, targets: readRoutingTargets, durableQueue: true },
  {
    kind: 'sidechains.setRoute',
    parse: parseSidechainRoute,
    targets: (payload) => {
      if (!isJsonObject(payload)) return emptyTargets()
      const trackIds = new Set<string>()

      if (isJsonString(payload.sourceTrackId)) trackIds.add(payload.sourceTrackId)

      if (isJsonString(payload.targetTrackId)) trackIds.add(payload.targetTrackId)

      return { trackIds, clipIds: new Set() }
    },
    durableQueue: true,
  },
  {
    kind: 'sidechains.removeRoute',
    parse: parseSidechainRemoval,
    targets: (payload) => {
      if (!isJsonObject(payload) || !isJsonString(payload.targetTrackId)) return emptyTargets()

      return { trackIds: new Set([payload.targetTrackId]), clipIds: new Set() }
    },
    durableQueue: true,
  },
  { kind: 'tracks.setGroup', parse: parseTrackGroup, targets: readTrackGroupTargets, durableQueue: true },
  { kind: 'tracks.reorderAndGroup', parse: parseTrackReorderAndGroup, targets: readReorderAndGroupTargets, durableQueue: true },
  { kind: 'tracks.ungroup', parse: parseTrackUngroup, targets: emptyTargets, durableQueue: true },
  { kind: 'tracks.restoreUngroup', parse: parseTrackRestoreUngroup, targets: (payload) => {
    if (!isJsonObject(payload) || !isJsonObject(payload.group) || !Array.isArray(payload.children)) return emptyTargets()
    const targets = emptyTargets()
    const group = payload.group

    if (isJsonString(group.parentGroupId)) targets.trackIds.add(group.parentGroupId)

    if (isJsonString(group.outputTargetId)) targets.trackIds.add(group.outputTargetId)

    if (Array.isArray(group.sends)) for (const send of group.sends) if (isJsonObject(send) && isJsonString(send.targetId)) targets.trackIds.add(send.targetId)

    for (const child of payload.children) {
      if (!isJsonObject(child)) continue

      if (isJsonString(child.trackId)) targets.trackIds.add(child.trackId)

      if (isJsonString(child.outputTargetId)) targets.trackIds.add(child.outputTargetId)
    }

    if (Array.isArray(payload.sidechainRoutes)) for (const route of payload.sidechainRoutes) {
      if (!isJsonObject(route)) continue

      if (isJsonString(route.sourceTrackId)) targets.trackIds.add(route.sourceTrackId)

      if (isJsonString(route.targetTrackId)) targets.trackIds.add(route.targetTrackId)
    }

    return targets
  }, durableQueue: true },
  { kind: 'tracks.setCollapsed', parse: parseTrackCollapsed, targets: readTrackIdTargets, durableQueue: true },
  { kind: 'tracks.setColor', parse: parseTrackColor, targets: readTrackIdTargets, durableQueue: true },
  { kind: 'tracks.setColorCascade', parse: parseTrackColorCascade, targets: (payload) => isJsonObject(payload) && isJsonString(payload.rootTrackId) ? trackTargets(payload.rootTrackId) : emptyTargets(), durableQueue: true },
  { kind: 'tracks.applyColorBatch', parse: parseTrackColorBatch, targets: (payload) => {
    if (!isJsonObject(payload) || !Array.isArray(payload.trackUpdates) || !Array.isArray(payload.clipUpdates)) return emptyTargets()
    const targets = emptyTargets()

    for (const update of payload.trackUpdates) if (isJsonObject(update) && isJsonString(update.trackId)) targets.trackIds.add(update.trackId)

    for (const update of payload.clipUpdates) if (isJsonObject(update) && isJsonString(update.clipId)) targets.clipIds.add(update.clipId)

    return targets
  }, durableQueue: true },
  { kind: 'tracks.setVolume', parse: parseTrackVolume, targets: readTrackIdTargets, durableQueue: true },
  { kind: 'tracks.setPan', parse: parseTrackPan, targets: readTrackIdTargets, durableQueue: true },
  { kind: 'tracks.setSendAmount', parse: parseTrackSendAmount, targets: readSendAmountTargets, durableQueue: true },
  { kind: 'tracks.setMix', parse: parseTrackMix, targets: readTrackIdTargets, durableQueue: true },
  { kind: 'mixer.setMasterVolume', parse: parseMasterVolume, targets: emptyTargets, durableQueue: true },
  { kind: 'effects.setEqParams', parse: parseTrackEq, targets: readTrackIdTargets, durableQueue: true },
  { kind: 'effects.setUtilityParams', parse: (payload) => parseTrackProcessor('utility', payload), targets: readTrackIdTargets, durableQueue: true },
  { kind: 'effects.setLimiterParams', parse: (payload) => parseTrackProcessor('limiter', payload), targets: readTrackIdTargets, durableQueue: true },
  { kind: 'effects.setModulationParams', parse: (payload) => parseModulationEffect(payload, 'track'), targets: readTrackIdTargets, durableQueue: true },
  { kind: 'effects.setGateParams', parse: (payload) => parseTrackProcessor('gate', payload), targets: readTrackIdTargets, durableQueue: true },
  { kind: 'effects.setCompressorParams', parse: parseTrackCompressor, targets: readTrackIdTargets, durableQueue: true },
  { kind: 'effects.setSaturatorParams', parse: parseTrackSaturator, targets: readTrackIdTargets, durableQueue: true },
  { kind: 'effects.setDelayParams', parse: parseTrackDelay, targets: readTrackIdTargets, durableQueue: true },
  { kind: 'effects.setSpectralParams', parse: parseTrackSpectral, targets: readTrackIdTargets, durableQueue: true },
  { kind: 'effects.reorderAudioChain', parse: parseTrackAudioChainReorder, targets: readTrackIdTargets, durableQueue: true },
  { kind: 'effects.restoreChain', parse: parseRestoreEffectChain, targets: readTrackIdTargets, durableQueue: true },
  {
    kind: 'effects.removeAudioEffect',
    parse: parseRemoveAudioEffect,
    targets: readTrackIdTargets,
    durableQueue: true,
  },
  { kind: 'effects.setReverbParams', parse: parseTrackReverb, targets: readTrackIdTargets, durableQueue: true },
  { kind: 'effects.setSynthParams', parse: parseTrackSynth, targets: readTrackIdTargets, durableQueue: true },
  { kind: 'instruments.setTrackInstrument', parse: parseTrackInstrument, targets: readTrackIdTargets, durableQueue: true },
  { kind: 'instruments.removeTrackInstrument', parse: (payload) => parseTrackDeviceRemoval('instruments.removeTrackInstrument', payload), targets: readTrackIdTargets, durableQueue: true },
  { kind: 'effects.setArpeggiatorParams', parse: parseTrackArpeggiator, targets: readTrackIdTargets, durableQueue: true },
  { kind: 'effects.removeArpeggiator', parse: (payload) => parseTrackDeviceRemoval('effects.removeArpeggiator', payload), targets: readTrackIdTargets, durableQueue: true },
  { kind: 'effects.setMasterEqParams', parse: parseMasterEq, targets: emptyTargets, durableQueue: true },
  { kind: 'effects.setMasterUtilityParams', parse: (payload) => parseMasterProcessor('utility', payload), targets: emptyTargets, durableQueue: true },
  { kind: 'effects.setMasterLimiterParams', parse: (payload) => parseMasterProcessor('limiter', payload), targets: emptyTargets, durableQueue: true },
  { kind: 'effects.setMasterModulationParams', parse: (payload) => parseModulationEffect(payload, 'master'), targets: emptyTargets, durableQueue: true },
  { kind: 'effects.setMasterGateParams', parse: (payload) => parseMasterProcessor('gate', payload), targets: emptyTargets, durableQueue: true },
  { kind: 'effects.setMasterCompressorParams', parse: parseMasterCompressor, targets: emptyTargets, durableQueue: true },
  { kind: 'effects.setMasterSaturatorParams', parse: parseMasterSaturator, targets: emptyTargets, durableQueue: true },
  { kind: 'effects.setMasterDelayParams', parse: parseMasterDelay, targets: emptyTargets, durableQueue: true },
  { kind: 'effects.setMasterSpectralParams', parse: parseMasterSpectral, targets: emptyTargets, durableQueue: true },
  { kind: 'effects.setMasterReverbParams', parse: parseMasterReverb, targets: emptyTargets, durableQueue: true },
  { kind: 'effects.reorderMasterAudioChain', parse: parseMasterAudioChainReorder, targets: emptyTargets, durableQueue: true },
  { kind: 'automation.setEnvelope', parse: parseAutomationSetEnvelope, targets: readTrackIdTargets, durableQueue: true },
  { kind: 'automation.deleteEnvelope', parse: parseAutomationDeleteEnvelope, targets: readTrackIdTargets, durableQueue: true },
]

const sharedTimelineOperationKinds = sharedTimelineOperationDescriptors.map((descriptor) => descriptor.kind)

const findSharedTimelineOperationDescriptor = (kind: JsonValue) => (
  isSharedTimelineOperationKind(kind)
    ? sharedTimelineOperationDescriptors.find((descriptor) => descriptor.kind === kind)
    : undefined
)

const isSharedTimelineOperationKind = (value: JsonValue): value is SharedTimelineOperationKind => (
  isJsonString(value) && sharedTimelineOperationKinds.some((kind) => kind === value)
)

export const isDurableSharedTimelineOperationKind = (value: JsonValue): value is SharedTimelineOperationKind => (
  findSharedTimelineOperationDescriptor(value)?.durableQueue === true
)

export const readSharedTimelineOperationTargets = (operation: SharedTimelineOperation): SharedTimelineOperationTargets => (
  findSharedTimelineOperationDescriptor(operation.kind)?.targets(operation.payload) ?? emptyTargets()
)

export const parseSharedTimelineOperation = (value: JsonValue): SharedTimelineOperation | null => {
  if (!isJsonObject(value) || !isJsonObject(value.payload)) return null

  return findSharedTimelineOperationDescriptor(value.kind)?.parse(value.payload) ?? null
}

/** Parses only operations loaded from the durable local outbox. */
export const parseDurableSharedTimelineOperation = (value: JsonValue): SharedTimelineOperation | null => {
  if (!isJsonObject(value) || !isJsonObject(value.payload)) return null

  if (value.kind === 'clips.create') return parseDurableClipCreate(value.payload)

  if (value.kind === 'clips.createMany') return parseDurableClipCreateMany(value.payload)

  return findSharedTimelineOperationDescriptor(value.kind)?.parse(value.payload) ?? null
}
