import type { SnapshotTrackFreeze } from '@daw-browser/control'
import type { TrackFreeze } from '@daw-browser/timeline-core/track-freeze'

// The stored record of a snapshot freeze. Clip windows are stored under each clip's `historyRef`, which the control snapshot does not carry.
export const localTrackFreezeRecord = (
  freeze: SnapshotTrackFreeze,
  clipKeyById: ReadonlyMap<string, string>,
  existing: TrackFreeze | undefined,
  timestamp: number,
): TrackFreeze => ({
  version: 1,
  id: freeze.id,
  trackId: freeze.trackId,
  renderedBpm: freeze.renderedBpm,
  renderedWith: freeze.renderedWith,
  segments: freeze.segments.map(({ assetId, ...segment }) => ({ ...segment, assetKey: assetId })),
  windows: freeze.windows,
  clipWindowIds: Object.fromEntries(Object.entries(freeze.clipWindowIds).flatMap(([clipId, windowId]) => {
    const key = clipKeyById.get(clipId)

    return key === undefined ? [] : [[key, windowId]]
  })),
  lockedInputsFingerprint: freeze.fingerprints.lockedInputs,
  clipsFingerprintAtFreeze: freeze.fingerprints.clips,
  vst3: freeze.vst3,
  createdAt: existing?.id === freeze.id ? existing.createdAt : timestamp,
  createdBy: existing?.id === freeze.id ? existing.createdBy : undefined,
})
