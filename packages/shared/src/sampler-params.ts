import { isJsonBoolean, isJsonNumber, isJsonObject, isJsonString, type JsonObject, type JsonValue } from './json-value'
import type { DrumRackPadSample } from './drum-rack-params'

const SAMPLER_STATE_VERSION = 4
export const MAX_SAMPLED_INSTRUMENT_VOICES = 32
const MIN_FILTER_Q = 0.5
const MAX_FILTER_Q = 30
const FILTER_Q_RANGE = MAX_FILTER_Q / MIN_FILTER_Q

export type SamplerPlaybackMode = 'one-shot' | 'forward-loop' | 'crossfade-loop'

// Gate releases at note-off; Trigger plays a one-shot zone out (Ableton's One-Shot and Drum Sampler envelope modes). A loop always releases.
export type SamplerEnvelopeMode = 'trigger' | 'gate'

// How a voice reads between source frames (Ableton's Interpolation): Normal is linear, Good and Best are 16 and 32 tap windowed sinc.
export type SamplerInterpolation = 'normal' | 'good' | 'best'

export const normalizeSamplerInterpolation = (value: JsonValue | undefined): SamplerInterpolation => (
  value === 'normal' || value === 'best' ? value : 'good'
)

export type SamplerFilterMode = 'lowpass' | 'highpass' | 'bandpass' | 'notch'

export type SamplerPlayback = 'classic' | 'one-shot'

export const samplerFilterQFromResonance = (resonance: number): number => (
  MIN_FILTER_Q * FILTER_Q_RANGE ** clamp(resonance, 0, 1)
)

export const samplerResonanceFromFilterQ = (q: number): number => (
  clamp(Math.log(q / MIN_FILTER_Q) / Math.log(FILTER_Q_RANGE), 0, 1)
)

export type SamplerEnvelope = {
  attackSec: number
  decaySec: number
  sustain: number
  releaseSec: number
  amount: number
}

export type SamplerLfo = {
  enabled: boolean
  frequencyHz: number
  pitchCents: number
  filterHz: number
  amp: number
  pan: number
}

export type SamplerZone = {
  id: string
  sample: DrumRackPadSample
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
  playbackMode: SamplerPlaybackMode
  startSec: number
  endSec?: number
  loopStartSec?: number
  loopEndSec?: number
  crossfadeSec: number
  chokeGroup: number
  envelopeMode: SamplerEnvelopeMode
}

export type SamplerParams = {
  version: typeof SAMPLER_STATE_VERSION
  playback: SamplerPlayback
  zones: readonly SamplerZone[]
  ampEnvelope: SamplerEnvelope
  filterEnvelope: SamplerEnvelope
  filterMode: SamplerFilterMode
  filterFrequencyHz: number
  filterResonance: number
  filterEnabled: boolean
  lfo: SamplerLfo
  polyphony: number
  retrigger: boolean
  interpolation: SamplerInterpolation
  maxDecodedBytes: number
}

export type SamplerParamsInput = Partial<Omit<SamplerParams, 'version' | 'zones'>> & {
  version?: JsonValue
  zones?: readonly JsonValue[]
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))
const finite = (value: JsonValue | undefined, fallback: number) => isJsonNumber(value) && Number.isFinite(value) ? value : fallback
const record = (value: JsonValue): value is JsonObject => isJsonObject(value)

export function createDefaultSamplerParams(): SamplerParams {
  return {
    version: SAMPLER_STATE_VERSION,
    playback: 'classic',
    zones: [],
    ampEnvelope: { attackSec: 0.005, decaySec: 0.1, sustain: 1, releaseSec: 0.12, amount: 1 },
    filterEnvelope: { attackSec: 0.005, decaySec: 0.15, sustain: 0, releaseSec: 0.15, amount: 0 },
    filterMode: 'lowpass',
    filterFrequencyHz: 20_000,
    filterResonance: samplerResonanceFromFilterQ(0.7071),
    filterEnabled: true,
    lfo: { enabled: false, frequencyHz: 5, pitchCents: 0, filterHz: 0, amp: 0, pan: 0 },
    polyphony: 32,
    retrigger: true,
    interpolation: 'good',
    maxDecodedBytes: 256 * 1024 * 1024,
  }
}

const normalizeEnvelope = (value: SamplerEnvelope | undefined, fallback: SamplerEnvelope): SamplerEnvelope => {
  if (value === undefined) return fallback

  return {
    attackSec: clamp(finite(value.attackSec, fallback.attackSec), 0, 60),
    decaySec: clamp(finite(value.decaySec, fallback.decaySec), 0, 60),
    sustain: clamp(finite(value.sustain, fallback.sustain), 0, 1),
    releaseSec: clamp(finite(value.releaseSec, fallback.releaseSec), 0, 60),
    amount: clamp(finite(value.amount, fallback.amount), -1, 1),
  }
}

const normalizeZone = (value: JsonValue, index: number): SamplerZone | undefined => {
  if (!record(value) || !record(value.sample) || !isJsonString(value.sample.assetKey) || !isJsonString(value.sample.url)) return undefined
  const source = record(value.sample.source) ? value.sample.source : undefined

  if (!source || !isJsonNumber(source.durationSec) || !isJsonNumber(source.sampleRate) || !isJsonNumber(source.channelCount)) return undefined
  const sourceKind = value.sample.sourceKind

  if (sourceKind !== 'upload' && sourceKind !== 'url' && sourceKind !== 'recording') return undefined
  const startSec = clamp(finite(value.startSec, 0), 0, source.durationSec)
  const endSec = clamp(finite(value.endSec, source.durationSec), startSec, source.durationSec)
  const mode = value.playbackMode === 'forward-loop' || value.playbackMode === 'crossfade-loop' ? value.playbackMode : 'one-shot'
  const loopStartSec = clamp(finite(value.loopStartSec, startSec), startSec, endSec)
  const loopEndSec = clamp(finite(value.loopEndSec, endSec), loopStartSec, endSec)
  const maxCrossfade = Math.max(0, (loopEndSec - loopStartSec) / 2)

  return {
    id: isJsonString(value.id) && value.id ? value.id : `zone-${index}`,
    sample: {
      assetKey: value.sample.assetKey,
      url: value.sample.url,
      name: isJsonString(value.sample.name) ? value.sample.name : undefined,
      sourceKind,
      source: { durationSec: source.durationSec, sampleRate: source.sampleRate, channelCount: source.channelCount },
    },
    keyLow: Math.round(clamp(finite(value.keyLow, 0), 0, 127)),
    keyHigh: Math.round(clamp(finite(value.keyHigh, 127), 0, 127)),
    velocityLow: Math.round(clamp(finite(value.velocityLow, 1), 1, 127)),
    velocityHigh: Math.round(clamp(finite(value.velocityHigh, 127), 1, 127)),
    rootNote: Math.round(clamp(finite(value.rootNote, 60), 0, 127)),
    tuneCents: clamp(finite(value.tuneCents, 0), -4800, 4800),
    gain: clamp(finite(value.gain, 1), 0, 4),
    pan: clamp(finite(value.pan, 0), -1, 1),
    roundRobinGroup: Math.round(clamp(finite(value.roundRobinGroup, 0), 0, 128)),
    roundRobinIndex: Math.round(clamp(finite(value.roundRobinIndex, 0), 0, 128)),
    playbackMode: mode,
    startSec,
    endSec,
    loopStartSec: mode === 'one-shot' ? undefined : loopStartSec,
    loopEndSec: mode === 'one-shot' ? undefined : loopEndSec,
    crossfadeSec: mode === 'crossfade-loop' ? clamp(finite(value.crossfadeSec, 0.01), 0, maxCrossfade) : 0,
    chokeGroup: Math.round(clamp(finite(value.chokeGroup, 0), 0, 128)),
    envelopeMode: mode === 'one-shot' && value.envelopeMode !== 'gate' ? 'trigger' : 'gate',
  }
}

// A range edit that crosses the other bound stops at it (Ableton), so the zone is not dropped by normalization.
const clampEditedBound = (low: number, high: number, editedLow: boolean, editedHigh: boolean): [number, number] =>
  editedLow && !editedHigh ? [Math.min(low, high), high] : editedHigh && !editedLow ? [low, Math.max(low, high)] : [low, high]

export function applySamplerZoneEdit(zone: SamplerZone, updates: Partial<SamplerZone>): SamplerZone {
  const edited = { ...zone, ...updates, id: zone.id }
  const [keyLow, keyHigh] = clampEditedBound(edited.keyLow, edited.keyHigh, updates.keyLow !== undefined, updates.keyHigh !== undefined)
  const [velocityLow, velocityHigh] = clampEditedBound(edited.velocityLow, edited.velocityHigh, updates.velocityLow !== undefined, updates.velocityHigh !== undefined)

  return { ...edited, keyLow, keyHigh, velocityLow, velocityHigh }
}

export function normalizeSamplerParams(input: SamplerParamsInput): SamplerParams {
  const defaults = createDefaultSamplerParams()

  const zones = (input.zones ?? []).flatMap((zone, index) => {
    const normalized = normalizeZone(zone, index)

    return normalized && normalized.keyLow <= normalized.keyHigh && normalized.velocityLow <= normalized.velocityHigh ? [normalized] : []
  })

  const filterMode = input.filterMode === 'highpass' || input.filterMode === 'bandpass' || input.filterMode === 'notch' ? input.filterMode : 'lowpass'

  return {
    version: SAMPLER_STATE_VERSION,
    playback: input.playback === 'one-shot' ? 'one-shot' : 'classic',
    zones,
    ampEnvelope: normalizeEnvelope(input.ampEnvelope, defaults.ampEnvelope),
    filterEnvelope: normalizeEnvelope(input.filterEnvelope, defaults.filterEnvelope),
    filterMode,
    filterFrequencyHz: clamp(finite(input.filterFrequencyHz, defaults.filterFrequencyHz), 20, 20_000),
    filterResonance: clamp(finite(input.filterResonance, defaults.filterResonance), 0, 1),
    filterEnabled: isJsonBoolean(input.filterEnabled) ? input.filterEnabled : defaults.filterEnabled,
    lfo: {
      enabled: isJsonBoolean(input.lfo?.enabled) ? input.lfo.enabled : defaults.lfo.enabled,
      frequencyHz: clamp(finite(input.lfo?.frequencyHz, defaults.lfo.frequencyHz), 0.01, 100),
      pitchCents: clamp(finite(input.lfo?.pitchCents, defaults.lfo.pitchCents), -2400, 2400),
      filterHz: clamp(finite(input.lfo?.filterHz, defaults.lfo.filterHz), -20_000, 20_000),
      amp: clamp(finite(input.lfo?.amp, defaults.lfo.amp), 0, 1),
      pan: clamp(finite(input.lfo?.pan, defaults.lfo.pan), 0, 1),
    },
    polyphony: Math.round(clamp(finite(input.polyphony, defaults.polyphony), 1, MAX_SAMPLED_INSTRUMENT_VOICES)),
    retrigger: isJsonBoolean(input.retrigger) ? input.retrigger : defaults.retrigger,
    interpolation: normalizeSamplerInterpolation(input.interpolation),
    maxDecodedBytes: Math.round(clamp(finite(input.maxDecodedBytes, defaults.maxDecodedBytes), 1024 * 1024, 2 * 1024 * 1024 * 1024)),
  }
}

/** The v1 -> v2 step: one-shot zones play out (Trigger), loop zones keep releasing at note-off (Gate). */
export const migrateSamplerParamsV1 = (params: JsonValue): JsonValue => (
  isJsonObject(params) && Array.isArray(params.zones)
    ? {
      ...params,
      version: 2,
      zones: params.zones.map((zone) => (
        isJsonObject(zone) ? { envelopeMode: zone.playbackMode === 'forward-loop' || zone.playbackMode === 'crossfade-loop' ? 'gate' : 'trigger', ...zone } : zone
      )),
    }
    : params
)

/** The v2 -> v3 step: voices read with Good interpolation, the new default. */
export const migrateSamplerParamsV2 = (params: JsonValue): JsonValue => (
  isJsonObject(params) ? { interpolation: 'good', ...params, version: 3 } : params
)

/** The v3 -> v4 step keeps the existing Q curve, enables the existing filter, and starts in Classic mode. */
export const migrateSamplerParamsV3 = (params: JsonValue): JsonValue => {
  if (!isJsonObject(params)) return params

  const { filterQ, cachePolicy: _cachePolicy, ...rest } = params
  const q = isJsonNumber(filterQ) && Number.isFinite(filterQ) ? clamp(filterQ, 0.05, 30) : 0.7071

  return {
    ...rest,
    playback: 'classic',
    filterResonance: samplerResonanceFromFilterQ(q),
    filterEnabled: true,
    version: SAMPLER_STATE_VERSION,
  }
}

export const serializeSamplerParams = (params: SamplerParams): string => JSON.stringify(params)
