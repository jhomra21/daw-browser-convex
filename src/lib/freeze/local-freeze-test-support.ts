import { createLocalAssetId } from '@daw-browser/shared'
import type { TrackFreeze } from '@daw-browser/timeline-core/track-freeze'
import { createLocalProject, openLocalProjectDb, type LocalProjectAssetRow } from '~/lib/local-project-db'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'
import { makeFreeze } from './freeze-test-fixtures'
import { FrozenEditRefusedError } from './local-frozen-edit-guard'
import { readLocalTrackFreezeFingerprints } from './local-track-freeze-fingerprints'
import { setLocalTrackFreeze } from './local-track-freeze-store'

export const freezeAssetRow = (id = createLocalAssetId()): LocalProjectAssetRow => ({
  id,
  name: 'Keys freeze',
  mimeType: 'audio/wav',
  sizeBytes: 1_920_000,
  storagePath: `assets/${id}.wav`,
  createdAt: 1,
  updatedAt: 1,
  sourceKind: 'freeze',
  contentHash: 'f'.repeat(64),
  durationSec: 20,
  sampleRate: 48_000,
  channelCount: 2,
})

// An instrument track "Keys" frozen over two MIDI clips, and an unfrozen audio track "Drums" with one clip.
export const seedFrozenProject = async () => {
  const project = await createLocalProject(`Freeze ${crypto.randomUUID()}`)
  const repository = createLocalTimelineRepository(project.id)
  const keys = await repository.createTrack({ kind: 'instrument', name: 'Keys' })
  const drums = await repository.createTrack({ kind: 'audio', name: 'Drums' })
  const midi = { wave: 'sine' as const, notes: [] }
  const clipA = await repository.createClip({ trackId: keys.id, startSec: 2, duration: 4, name: 'A', midi })
  const clipB = await repository.createClip({ trackId: keys.id, startSec: 10, duration: 4, name: 'B', midi })
  const drumsClip = await repository.createClip({ trackId: drums.id, startSec: 0, duration: 2, name: 'Loop', midi })
  const asset = freezeAssetRow()
  await (await openLocalProjectDb(project.id)).put('assets', asset)

  const fingerprints = await readLocalTrackFreezeFingerprints(project.id, { id: keys.id, name: 'Keys', kind: 'instrument', channelRole: 'track', volume: 0.8, sends: [], clips: [] })

  const freeze: TrackFreeze = makeFreeze({
    trackId: keys.id,
    lockedInputsFingerprint: fingerprints.lockedInputsFingerprint,
    clipsFingerprintAtFreeze: fingerprints.clipsFingerprint,
    segments: [{ id: 'seg-1', assetKey: asset.id, startSec: 0, durationSec: 20, sampleRate: 48_000, channelCount: 2 }],
    windows: [
      { id: 'w1', segmentId: 'seg-1', contentOriginFileSec: 2, bodyEndFileSec: 6, tailEndFileSec: 9 },
      { id: 'w2', segmentId: 'seg-1', contentOriginFileSec: 10, bodyEndFileSec: 14, tailEndFileSec: 16 },
    ],
    clipWindowIds: { [clipA.historyRef]: 'w1', [clipB.historyRef]: 'w2' },
  })

  await setLocalTrackFreeze(project.id, freeze)

  return { projectId: project.id, repository, keys, drums, clipA, clipB, drumsClip, asset, freeze }
}

// The outcome of one write as the report records it: 'accepted' or the reason it was refused.
export const attempt = async (write: () => Promise<object | null | void>) => {
  try {
    await write()

    return 'accepted'
  } catch (error) {
    if (error instanceof FrozenEditRefusedError) return error.reason

    throw error
  }
}

export const createScenarioReport = (area: string) => {
  const scenarios: Record<string, string> = {}

  return {
    record: (name: string, outcome: string) => { scenarios[name] = outcome },
    // Deterministic on purpose: a repeat run rewrites the same bytes.
    write: () => Bun.write(
      new URL(`../../../acceptance-reports/track-freeze-local/${area}.json`, import.meta.url),
      `${JSON.stringify({ area, scenarios }, null, 2)}\n`,
    ),
  }
}
