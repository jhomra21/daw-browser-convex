import { deep } from 'solid-js'
import type { Doc } from '../../../convex/_generated/dataModel'
import type { TrackFreeze } from '@daw-browser/timeline-core/track-freeze'

// A Convex row plays only once it is committed: a rendering row has no segments yet and the track still plays its devices.
// The query layer hands rows over as Solid store proxies; structuredClone (the playback snapshot) refuses those, so the freeze is built from plain copies.
// A commit rewrites the row it began in place (rendering to frozen), so the copy is taken with deep(), which subscribes to the row's fields: a plain snapshot would miss that commit.
export const convexTrackFreezes = (rows: readonly Doc<'trackFreezes'>[]): TrackFreeze[] => rows.flatMap((storeRow) => {
  const row = deep(storeRow)
  const { renderedBpm, renderedWith, segments, windows, clipWindows, lockedInputsFingerprint, clipsFingerprintAtFreeze } = row

  if (
    row.state !== 'frozen' || renderedBpm === undefined || !renderedWith || !segments || !windows || !clipWindows
    || lockedInputsFingerprint === undefined || clipsFingerprintAtFreeze === undefined
  ) return []

  return [{
    version: 1,
    id: row.freezeId,
    trackId: row.trackId,
    renderedBpm,
    renderedWith,
    segments,
    windows,
    clipWindowIds: Object.fromEntries(clipWindows.map((entry) => [entry.clipKey, entry.windowId])),
    lockedInputsFingerprint,
    clipsFingerprintAtFreeze,
    vst3: [],
    createdAt: row.createdAt,
    createdBy: row.startedBy,
  }]
})
