import { describe, expect, test } from 'bun:test'
import type { JsonValue } from '@daw-browser/shared'
import { canonicalJson } from './serialization'
import { parseStoredRecoveryPayload } from './recovery'

// Granular params as the recoveries of an earlier build stored them: v2 had a window kind and no Jitter, Scan or Hi-Quality,
// and v1 had neither the note envelope nor Key follow.
const granularV1 = {
  version: 1, grainSizeMs: 80, densityHz: 12, position: 0.5, spray: 0.05, pitchSemitones: 0, reverseProbability: 0,
  'windowShape': 'hann', stereoSpread: 0.5, freeze: false, seed: 1, maxGrains: 64, maxDecodedBytes: 67_108_864,
}

const granularV2 = {
  ...granularV1, version: 2, volumeDb: 0, ampEnvelope: { attackSec: 0.001, decaySec: 0.1, sustain: 1, releaseSec: 0.05 }, keyFollow: 1, velocityToVolume: 1,
}

const removal = (version: 1 | 2, params: JsonValue) => canonicalJson({
  version,
  kind: 'instrument.remove',
  data: {
    effects: [{
      id: 'effect-1',
      effect: { projectId: 'project-1', target: { kind: 'track', trackId: 'track-1' }, index: 0, processor: { kind: 'granular', params }, instanceId: 'granular-1', createdAt: 1 },
    }],
    automation: [],
    sidechains: [],
  },
})

const storedParams = (payload: string) => {
  const parsed = parseStoredRecoveryPayload(payload)

  return parsed.kind === 'instrument.remove' ? parsed.data.effects[0]?.effect.processor.params : undefined
}

describe('a stored removal recovery of an instrument saved under an earlier schema', () => {
  test.each([1, 2] as const)('migrates a version %i payload holding Granular v2 params to the current version', (version) => {
    expect(storedParams(removal(version, granularV2))).toMatchObject({ version: 3, 'shape': 0.5, jitter: 0, scan: false, hiQuality: true, spray: 0.05 })
  })

  test('migrates Granular v1 params step by step', () => {
    expect(storedParams(removal(2, granularV1))).toMatchObject({ version: 3, volumeDb: 0, keyFollow: 1, 'shape': 0.5, jitter: 0 })
  })
})
