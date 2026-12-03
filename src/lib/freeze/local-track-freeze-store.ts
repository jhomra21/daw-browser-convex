import type { TrackFreeze } from '@daw-browser/timeline-core/track-freeze'
import { notifyLocalProjectChanged } from '~/lib/local-project-changes'
import { createLocalProjectEntityRow, openLocalProjectDb, type LocalProjectAssetRow, type LocalProjectEntityRow } from '~/lib/local-project-db'
import { isLocalProjectStoredObject, TRACK_FREEZE_ROW_KIND, TRACK_ROW_KIND } from '~/lib/local-project-rows'
import { parseTrackFreeze } from './track-freeze-schema'

export type TrackFreezeWriteFailure = 'invalid-record' | 'track-missing' | 'not-a-track' | 'asset-missing'

export class TrackFreezeWriteError extends Error {
  readonly reason: TrackFreezeWriteFailure

  constructor(reason: TrackFreezeWriteFailure, message: string) {
    super(message)
    this.name = 'TrackFreezeWriteError'
    this.reason = reason
  }
}

// A freeze file is project plumbing, not a sample the user imported: asset browsers and control snapshots leave it out.
export const isFreezeAssetRow = (asset: Pick<LocalProjectAssetRow, 'sourceKind'>) => asset.sourceKind === 'freeze'

// Rows that fail the schema, or sit under another track's key, are skipped: a damaged record must not stop a project from opening.
export const readTrackFreezes = (rows: readonly LocalProjectEntityRow[]): TrackFreeze[] => rows.flatMap((row) => {
  const freeze = parseTrackFreeze(row.value)

  return freeze && freeze.trackId === row.id ? [freeze] : []
})

export const listLocalTrackFreezes = async (projectId: string): Promise<TrackFreeze[]> => (
  readTrackFreezes(await (await openLocalProjectDb(projectId)).getAllFromIndex('entities', 'by-kind', TRACK_FREEZE_ROW_KIND))
)

// One record per track: the row id is the track id, so setting again replaces the record.
export const setLocalTrackFreeze = async (projectId: string, freeze: TrackFreeze): Promise<void> => {
  const record = parseTrackFreeze(freeze)

  if (!record) throw new TrackFreezeWriteError('invalid-record', 'The freeze record is not valid.')
  const db = await openLocalProjectDb(projectId)
  const tx = db.transaction(['entities', 'assets'], 'readwrite')
  const track = await tx.objectStore('entities').get([TRACK_ROW_KIND, record.trackId])

  if (!track) throw new TrackFreezeWriteError('track-missing', 'The track to freeze does not exist.')
  const role = isLocalProjectStoredObject(track.value) ? track.value.channelRole : undefined

  if (role !== undefined && role !== 'track') throw new TrackFreezeWriteError('not-a-track', 'Only tracks can be frozen.')

  const assets = await Promise.all(record.segments.map((segment) => tx.objectStore('assets').get(segment.assetKey)))

  if (assets.some((asset) => !asset || !isFreezeAssetRow(asset))) {
    throw new TrackFreezeWriteError('asset-missing', 'A frozen segment has no freeze asset.')
  }

  await Promise.all([
    tx.objectStore('entities').put(createLocalProjectEntityRow(TRACK_FREEZE_ROW_KIND, record.trackId, record, Date.now())),
    tx.done,
  ])
  notifyLocalProjectChanged(projectId)
}

export const clearLocalTrackFreeze = async (projectId: string, trackId: string): Promise<TrackFreeze | undefined> => {
  const db = await openLocalProjectDb(projectId)
  const tx = db.transaction('entities', 'readwrite')
  const previous = parseTrackFreeze((await tx.store.get([TRACK_FREEZE_ROW_KIND, trackId]))?.value)
  await Promise.all([tx.store.delete([TRACK_FREEZE_ROW_KIND, trackId]), tx.done])

  if (previous) notifyLocalProjectChanged(projectId)

  return previous
}
