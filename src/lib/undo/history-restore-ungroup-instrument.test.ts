import 'fake-indexeddb/auto'
import { expect, test } from 'bun:test'
import { listLocalEffects } from '~/lib/local-effects'
import { persistHistoryRestoreUngroup } from './history-persistence'

// A history entry saved by an earlier build holds the instrument as that build shaped it (Granular params v2: a window kind, no Jitter, Scan or Hi-Quality).
const granularV2Instrument = JSON.parse(JSON.stringify({
  kind: 'granular',
  instanceId: 'instrument:granular-1',
  params: {
    version: 2, grainSizeMs: 80, densityHz: 12, position: 0.5, spray: 0.05, pitchSemitones: 0, reverseProbability: 0,
    'windowShape': 'hann', stereoSpread: 0.5, freeze: false, seed: 1, maxGrains: 64, maxDecodedBytes: 67_108_864, volumeDb: 0,
    ampEnvelope: { attackSec: 0.001, decaySec: 0.1, sustain: 1, releaseSec: 0.05 }, keyFollow: 1, velocityToVolume: 1,
  },
}))

test('restoring an ungroup migrates an instrument saved under an older params version before it is stamped current', async () => {
  const projectId = 'project:local-ungroup-restore-old-instrument'

  await persistHistoryRestoreUngroup({ projectId }, {
    groupId: 'restored-group',
    group: { name: 'Group', index: 0, volume: 1, channelRole: 'group', routing: { sends: [] } },
    children: [],
    effects: { instrument: granularV2Instrument },
    automation: [],
    sidechainRoutes: [],
  })

  const rows = await listLocalEffects(projectId)

  expect(rows.find((row) => row.effect === 'instrument')?.params).toMatchObject({
    kind: 'granular',
    params: { version: 3, 'shape': 0.5, jitter: 0, scan: false, hiQuality: true },
  })
})
