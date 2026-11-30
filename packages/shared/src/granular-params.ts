import type { SamplerZone } from './sampler-params'
import { isJsonBoolean, isJsonNumber, isJsonObject, isJsonString, type JsonValue } from './json-value'

const GRANULAR_STATE_VERSION = 2
export const GRANULAR_MAX_GRAINS = 128

export type GranularWindowKind = 'hann' | 'tukey' | 'gaussian'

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
  spray: number
  pitchSemitones: number
  reverseProbability: number
  'windowShape': GranularWindowKind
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
    spray: 0.1,
    pitchSemitones: 0,
    reverseProbability: 0,
    'windowShape': 'hann',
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

/** The v1 -> v2 step: the new fields start at their defaults (Key follows the keyboard at 100%). */
export const migrateGranularParamsV1 = (params: JsonValue): JsonValue => {
  if (!isJsonObject(params)) return params
  const { volumeDb, ampEnvelope, keyFollow, velocityToVolume } = createDefaultGranularParams()

  return { volumeDb, ampEnvelope, keyFollow, velocityToVolume, ...params, version: GRANULAR_STATE_VERSION }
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
    spray: clamp(finite(value.spray, defaults.spray), 0, 1),
    pitchSemitones: clamp(finite(value.pitchSemitones, defaults.pitchSemitones), -48, 48),
    reverseProbability: clamp(finite(value.reverseProbability, defaults.reverseProbability), 0, 1),
    'windowShape': value['windowShape'] === 'tukey' || value['windowShape'] === 'gaussian' ? value['windowShape'] : 'hann',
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
