import { isInstrumentKind, type InstrumentKind } from './instrument-params'
import { isJsonNumber, isJsonObject, type JsonValue } from './json-value'
import { migrateParamsStepwise, type ParamsVersioning } from './params-versioning'
import { migrateDrumRackParamsV1, migrateDrumRackParamsV2, migrateDrumRackParamsV3, migrateDrumRackParamsV4 } from './drum-rack-params'
import { migrateGranularParamsV1, migrateGranularParamsV2, sprayFractionToSeconds } from './granular-params'
import { migrateSamplerParamsV1, migrateSamplerParamsV2, migrateSamplerParamsV3, samplerResonanceFromFilterQ } from './sampler-params'
import { synthResonanceForOldQ } from './synth-filter'
import { migrateSynthParamsV1, migrateSynthParamsV2, migrateSynthParamsV3, migrateSynthParamsV4, migrateSynthParamsV5, migrateSynthParamsV6 } from './synth-params'

// Storage-only versioning, the instrument counterpart of audio-effect-param-versions.ts: the persisted effect row of an
// instrument, a legacy synth or an arpeggiator carries the same optional `paramsVersion` (absent = 1). Public contracts and
// in-memory params always use the current shape; readers migrate before use.
export type VersionedInstrumentKind = InstrumentKind | 'arpeggiator'

export const INSTRUMENT_PARAMS_VERSION: Readonly<Record<VersionedInstrumentKind, number>> = {
  synth: 7,
  sampler: 4,
  'drum-rack': 5,
  granular: 3,
  arpeggiator: 2,
}

export type InstrumentParamsVersioning = ParamsVersioning<VersionedInstrumentKind>

export const INSTRUMENT_PARAMS_VERSIONING: InstrumentParamsVersioning = {
  current: INSTRUMENT_PARAMS_VERSION,
  migrations: {
    // Synth v1 is the wave1/wave2/attackMs/releaseMs morph; rows written before versions existed hold either morph, so the step tells them apart.
    granular: { 1: migrateGranularParamsV1, 2: migrateGranularParamsV2 },
    sampler: { 1: migrateSamplerParamsV1, 2: migrateSamplerParamsV2, 3: migrateSamplerParamsV3 },
    'drum-rack': { 1: migrateDrumRackParamsV1, 2: migrateDrumRackParamsV2, 3: migrateDrumRackParamsV3, 4: migrateDrumRackParamsV4 },
    synth: { 1: migrateSynthParamsV1, 2: migrateSynthParamsV2, 3: migrateSynthParamsV3, 4: migrateSynthParamsV4, 5: migrateSynthParamsV5, 6: migrateSynthParamsV6 },
    arpeggiator: {
      1: (params) => {
        if (!isJsonObject(params)) return params
        const { octaves, ...current } = params

        return {
          ...current,
          pattern: current.pattern === 'random' ? 'random-once' : current.pattern,
          rateMode: 'sync',
          freeMs: 125,
          distance: 12,
          steps: isJsonNumber(octaves) ? Math.max(0, octaves - 1) : 0,
          patternOffset: 0,
          retrigger: 'off',
          interval: 1,
          repeats: null,
          velocityEnabled: false,
          velocityDecay: 0,
          velocityTarget: 0,
        }
      },
    },
  },
  // Lanes of the old Q (the id stays 'filter.q', it now carries Resonance) move to the knob with the same peak.
  parameterValues: {
    synth: { 2: { 'filter.q': synthResonanceForOldQ } },
    sampler: { 3: { 'filter.q': samplerResonanceFromFilterQ } },
    // Spray lanes were fractions of the sample's length; the owner's zone says how long that was.
    granular: { 2: { spray: sprayFractionToSeconds } },
  },
}

/**
 * Upgrades instrument params that were captured outside a stored row, so no row version came with them. A synth, sampler or granular
 * params object carries its own `version`; params without one (a drum rack, an arpeggiator, the legacy synth) are taken as current.
 */
export const migrateCapturedInstrumentParams = (kind: string, params: JsonValue): JsonValue => (
  isInstrumentKind(kind) && isJsonObject(params) && isJsonNumber(params.version) && params.version < INSTRUMENT_PARAMS_VERSION[kind]
    ? migrateInstrumentParams(kind, params, params.version)
    : params
)

/** Upgrades stored instrument or arpeggiator params to the current version; see migrateParamsStepwise. */
export const migrateInstrumentParams = (
  kind: VersionedInstrumentKind,
  params: JsonValue,
  storedVersion: number | undefined,
  versioning: InstrumentParamsVersioning = INSTRUMENT_PARAMS_VERSIONING,
): JsonValue => migrateParamsStepwise(versioning, kind, params, storedVersion)
