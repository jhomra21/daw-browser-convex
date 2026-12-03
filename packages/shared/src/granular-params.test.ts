import { describe, expect, test } from 'bun:test'
import { GRANULAR_MAX_GRAINS, createDefaultGranularParams, migrateGranularParamsV1, migrateGranularParamsV2, normalizeGranularParams } from './granular-params'

describe('granular params', () => {
  test('normalizes controls and enforces resource bounds', () => {
    const params = normalizeGranularParams({
      grainSizeMs: -1,
      densityHz: 999,
      position: 2,
      spray: -1,
      jitter: 2,
      scanSpeed: 9,
      scanDistance: -1,
      pitchSemitones: 100,
      reverseProbability: 2,
      stereoSpread: 2,
      maxGrains: 999,
      maxDecodedBytes: Number.POSITIVE_INFINITY,
    })

    expect(params.grainSizeMs).toBe(5)
    expect(params.densityHz).toBe(200)
    expect(params.position).toBe(1)
    expect(params.spray).toBe(0)
    expect(params.jitter).toBe(1)
    expect(params.scanSpeed).toBe(4)
    expect(params.scanDistance).toBe(0)
    expect(normalizeGranularParams({ spray: 9 }).spray).toBe(2)
    expect(createDefaultGranularParams().hiQuality).toBe(true)
    expect(normalizeGranularParams({ hiQuality: false }).hiQuality).toBe(false)
    expect(params.pitchSemitones).toBe(48)
    expect(params.reverseProbability).toBe(1)
    expect(params.stereoSpread).toBe(1)
    expect(params.maxGrains).toBe(GRANULAR_MAX_GRAINS)
    expect(params.maxDecodedBytes).toBe(createDefaultGranularParams().maxDecodedBytes)
  })

  test('v2 spray, a fraction of the zone, becomes seconds of it (clamped to 2 s)', () => {
    const sample = { assetKey: 'sample', url: 'local-asset:sample', sourceKind: 'upload', source: { durationSec: 20, sampleRate: 48000, channelCount: 2 } }
    const zone = { id: 'zone', sample }
    expect(migrateGranularParamsV2({ version: 2, spray: 0.05, zone })).toMatchObject({ spray: expect.closeTo(1, 6), version: 3, jitter: 0, scan: false, hiQuality: true })
    expect(migrateGranularParamsV2({ version: 2, spray: 0.5, zone })).toMatchObject({ spray: 2 })
    expect(migrateGranularParamsV2({ version: 2, spray: 0.25 })).toMatchObject({ spray: 0.25 })
  })

  test('v2 spray is a fraction of the trimmed region, not of the whole file', () => {
    const sample = { assetKey: 'sample', url: 'local-asset:sample', sourceKind: 'upload', source: { durationSec: 20, sampleRate: 48000, channelCount: 2 } }
    const region = { id: 'zone', sample, startSec: 3, endSec: 5 }
    const toEnd = { id: 'zone', sample, startSec: 15 }

    expect(migrateGranularParamsV2({ version: 2, spray: 0.1, zone: region })).toMatchObject({ spray: expect.closeTo(0.2, 6) })
    expect(migrateGranularParamsV2({ version: 2, spray: 0.1, zone: toEnd })).toMatchObject({ spray: expect.closeTo(0.5, 6) })
  })

  test('Shape defaults to the Hann middle, clamps to 0..1, and replaces every old window kind', () => {
    expect(createDefaultGranularParams()['shape']).toBe(0.5)
    expect(normalizeGranularParams({ 'shape': -1 })['shape']).toBe(0)
    expect(normalizeGranularParams({ 'shape': 2 })['shape']).toBe(1)
    expect(normalizeGranularParams({ 'shape': 0.2 })['shape']).toBe(0.2)

    for (const kind of ['hann', 'tukey', 'gaussian']) {
      const migrated = migrateGranularParamsV2({ version: 2, spray: 0.25, 'windowShape': kind })
      expect(migrated).toMatchObject({ 'shape': 0.5, version: 3 })
      expect(migrated).not.toHaveProperty('windowShape')
      expect(migrateGranularParamsV1({ version: 1, 'windowShape': kind })).toMatchObject({ 'shape': 0.5 })
      expect(normalizeGranularParams({ 'windowShape': kind })).not.toHaveProperty('windowShape')
    }
  })

  test('preserves minimal and inverted-range granular zones without Sampler filtering', () => {
    const sample = { assetKey: 'sample', url: 'local-asset:sample', sourceKind: 'upload', source: { durationSec: 2, sampleRate: 48000, channelCount: 2 } }
    const minimalZone = { id: 'minimal', sample }
    const invertedZone = { id: 'inverted', sample, keyLow: 100, keyHigh: 20, velocityLow: 100, velocityHigh: 10 }

    expect(normalizeGranularParams({ zone: minimalZone }).zone).toMatchObject(minimalZone)
    expect(normalizeGranularParams({ zone: invertedZone }).zone).toMatchObject(invertedZone)
  })
})
