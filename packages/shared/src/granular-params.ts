import type { SamplerZone } from './sampler-params'
import { isJsonBoolean, isJsonNumber, isJsonObject, isJsonString, type JsonValue } from './json-value'

const GRANULAR_STATE_VERSION = 3
export const GRANULAR_MAX_GRAINS = 128

export type GranularEnvelope = {
  attackSec: number
  decaySec: number
  sustain: number
  releaseSec: number
}

export type GranularParams = {
  version: typeof GRANULAR_STATE_VERSION
  zone?: SamplerZone
  grainSizeMs: number
  densityHz: number
  position: number
  /** How far from the position a grain may start, in seconds of the source either way. */
  spray: number
  /** How far each onset may stray from the density's period, 0 to 1 of a period: 0 is a steady pulse. */
  jitter: number
  /** The position moves from the start of the note at `scanSpeed` seconds of the source per second, over `scanDistance` of the source, wrapping when `scanLoop`. */
  scan: boolean
  scanSpeed: number
  scanDistance: number
  scanLoop: boolean
  /** Band-limits a grain that reads faster than the source (a pitch up) before it is read; off, the read is the Hermite alone. */
  hiQuality: boolean
  pitchSemitones: number
  reverseProbability: number
  /** The grain window: 0 is a sharp attack with an exponential decay, 0.5 a smooth symmetric crossfade (Hann), 1 an exponential attack with an abrupt end. */
  'shape': number
  /** How far the left and right grain playback differ in pitch, start and pan. */
  stereoSpread: number
  freeze: boolean
  seed: number
  maxGrains: number
  maxDecodedBytes: number
  /** The level of the whole cloud in dB, after the overlap normalisation. */
  volumeDb: number
  /** The amplitude envelope of each note. */
  ampEnvelope: GranularEnvelope
  /** How much of a note's distance from the zone's root note moves the grains' pitch: 1 plays the key. */
  keyFollow: number
  /** How much velocity moves the level: 1 is full velocity sensitivity. */
  velocityToVolume: number
}

export type GranularParamsInput = JsonValue

const finite = (value: JsonValue | undefined, fallback: number) => isJsonNumber(value) && Number.isFinite(value) ? value : fallback
const clamp = (value: number, minimum: number, maximum: number) => Math.max(minimum, Math.min(maximum, value))

export function createDefaultGranularParams(): GranularParams {
  return {
    version: GRANULAR_STATE_VERSION,
    grainSizeMs: 80,
    densityHz: 12,
    position: 0.5,
    spray: 0.05,
    jitter: 0,
    scan: false,
    scanSpeed: 1,
    scanDistance: 0.25,
    scanLoop: true,
    hiQuality: true,
    pitchSemitones: 0,
    reverseProbability: 0,
    'shape': 0.5,
    stereoSpread: 0.5,
    freeze: false,
    seed: 1,
    maxGrains: 64,
    maxDecodedBytes: 64 * 1024 * 1024,
    volumeDb: 0,
    ampEnvelope: { attackSec: 0.001, decaySec: 0.1, sustain: 1, releaseSec: 0.05 },
    keyFollow: 1,
    velocityToVolume: 1,
  }
}

const normalizeEnvelope = (value: JsonValue | undefined, fallback: GranularEnvelope): GranularEnvelope => {
  const envelope = isJsonObject(value) ? value : {}

  return {
    attackSec: clamp(finite(envelope.attackSec, fallback.attackSec), 0, 60),
    decaySec: clamp(finite(envelope.decaySec, fallback.decaySec), 0, 60),
    sustain: clamp(finite(envelope.sustain, fallback.sustain), 0, 1),
    releaseSec: clamp(finite(envelope.releaseSec, fallback.releaseSec), 0, 60),
  }
}

const MAX_SPRAY_SEC = 2

/** The seconds of the stored zone's trimmed region (its end, or the sample's end, minus its start), or undefined without either. */
export const granularZoneRegionSec = (params: JsonValue | undefined) => {
  // A lane's owner arrives as stored params, or wrapped as { version, state }.
  const owner = isJsonObject(params) && isJsonObject(params.state) ? params.state : params
  const zone = isJsonObject(owner) && isJsonObject(owner.zone) ? owner.zone : undefined
  const sample = zone && isJsonObject(zone.sample) ? zone.sample : undefined
  const source = sample && isJsonObject(sample.source) ? sample.source : undefined

  const startSec = zone && isJsonNumber(zone.startSec) ? zone.startSec : 0
  const endSec = zone && isJsonNumber(zone.endSec) ? zone.endSec : source && isJsonNumber(source.durationSec) ? source.durationSec : undefined

  return endSec !== undefined && endSec > startSec ? endSec - startSec : undefined
}

/** Spray was a fraction of the zone's region; it is seconds now, so it keeps its distance on regions up to 2 s per unit of old spray. */
export const sprayFractionToSeconds = (fraction: number, params?: JsonValue) => {
  const regionSec = granularZoneRegionSec(params)

  return regionSec === undefined ? fraction : clamp(fraction * regionSec, 0, MAX_SPRAY_SEC)
}

/** The window kind (hann, tukey, gaussian) the single Shape knob replaced: every kind was a symmetric crossfade, so Shape starts at its middle, the Hann. */
const withoutWindowKind = (params: Record<string, JsonValue | undefined>) => Object.fromEntries(
  Object.entries(params).filter(([key]) => key !== 'windowShape'),
)

/** The v1 -> v2 step: the new fields start at their defaults (Key follows the keyboard at 100%). */
export const migrateGranularParamsV1 = (params: JsonValue): JsonValue => {
  if (!isJsonObject(params)) return params
  const defaults = createDefaultGranularParams()
  const { volumeDb, ampEnvelope, keyFollow, velocityToVolume } = defaults

  return { volumeDb, ampEnvelope, keyFollow, velocityToVolume, ...withoutWindowKind(params), 'shape': defaults['shape'], version: GRANULAR_STATE_VERSION }
}

/** The v2 -> v3 step: Spray is seconds, and the onset jitter and the scan start at their defaults (off). */
export const migrateGranularParamsV2 = (params: JsonValue): JsonValue => {
  if (!isJsonObject(params)) return params
  const defaults = createDefaultGranularParams()
  const spray = isJsonNumber(params.spray) ? sprayFractionToSeconds(params.spray, params) : undefined

  const { jitter, scan, scanSpeed, scanDistance, scanLoop, hiQuality } = defaults

  return { jitter, scan, scanSpeed, scanDistance, scanLoop, hiQuality, ...withoutWindowKind(params), 'shape': defaults['shape'], spray: spray ?? defaults.spray, version: GRANULAR_STATE_VERSION }
}

const isZone = (value: JsonValue | undefined): value is SamplerZone => {
  if (!isJsonObject(value) || !isJsonObject(value.sample)) return false
  const sample = value.sample

  return isJsonString(sample.assetKey)
    && isJsonString(sample.url)
}

export function normalizeGranularParams(input: GranularParamsInput): GranularParams {
  const defaults = createDefaultGranularParams()
  const value = isJsonObject(input) ? input : {}

  return {
    version: GRANULAR_STATE_VERSION,
    zone: isZone(value.zone) ? value.zone : undefined,
    grainSizeMs: clamp(finite(value.grainSizeMs, defaults.grainSizeMs), 5, 1000),
    densityHz: clamp(finite(value.densityHz, defaults.densityHz), 0.25, 200),
    position: clamp(finite(value.position, defaults.position), 0, 1),
    spray: clamp(finite(value.spray, defaults.spray), 0, MAX_SPRAY_SEC),
    jitter: clamp(finite(value.jitter, defaults.jitter), 0, 1),
    scan: isJsonBoolean(value.scan) ? value.scan : defaults.scan,
    scanSpeed: clamp(finite(value.scanSpeed, defaults.scanSpeed), 0, 4),
    scanDistance: clamp(finite(value.scanDistance, defaults.scanDistance), 0, 1),
    scanLoop: isJsonBoolean(value.scanLoop) ? value.scanLoop : defaults.scanLoop,
    hiQuality: isJsonBoolean(value.hiQuality) ? value.hiQuality : defaults.hiQuality,
    pitchSemitones: clamp(finite(value.pitchSemitones, defaults.pitchSemitones), -48, 48),
    reverseProbability: clamp(finite(value.reverseProbability, defaults.reverseProbability), 0, 1),
    'shape': clamp(finite(value['shape'], defaults['shape']), 0, 1),
    stereoSpread: clamp(finite(value.stereoSpread, defaults.stereoSpread), 0, 1),
    freeze: isJsonBoolean(value.freeze) && value.freeze,
    seed: Math.round(clamp(finite(value.seed, defaults.seed), 1, 0x7fffffff)),
    maxGrains: Math.round(clamp(finite(value.maxGrains, defaults.maxGrains), 1, GRANULAR_MAX_GRAINS)),
    maxDecodedBytes: Math.round(clamp(finite(value.maxDecodedBytes, defaults.maxDecodedBytes), 1024 * 1024, 256 * 1024 * 1024)),
    volumeDb: clamp(finite(value.volumeDb, defaults.volumeDb), -60, 12),
    ampEnvelope: normalizeEnvelope(value.ampEnvelope, defaults.ampEnvelope),
    keyFollow: clamp(finite(value.keyFollow, defaults.keyFollow), 0, 1),
    velocityToVolume: clamp(finite(value.velocityToVolume, defaults.velocityToVolume), 0, 1),
  }
}

export const serializeGranularParams = (params: GranularParams) => JSON.stringify(params)
