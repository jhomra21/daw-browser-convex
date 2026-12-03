import type { TrackFreeze } from '@daw-browser/timeline-core/track-freeze'
import { clearLocalTrackFreeze, setLocalTrackFreeze } from '~/lib/freeze/local-track-freeze-store'
import type { Deps } from './exec'
import { resolveTrackId, type HistoryRefIndex } from './refs'
import type { TrackFreezeHistoryEntry } from './types'

// Writing the record a direction names makes a replay idempotent: undo twice or redo twice ends in the same state.
// The record's own track id is replaced by the track the ref resolves to now, so a recreated track keeps its freeze.
export const applyTrackFreezeEntry = async (
  entry: TrackFreezeHistoryEntry,
  deps: Deps,
  direction: 'undo' | 'redo',
  context: { refIndex: HistoryRefIndex },
) => {
  const trackId = resolveTrackId(context.refIndex, entry.data.trackRef)

  if (!trackId) throw new Error('Track not found for track-freeze history entry')

  const target: TrackFreeze | null = direction === 'undo' ? entry.data.before : entry.data.after

  if (target === null) await clearLocalTrackFreeze(deps.projectId, trackId)
  else await setLocalTrackFreeze(deps.projectId, { ...target, trackId })
}
