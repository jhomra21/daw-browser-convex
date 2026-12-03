import { applyTrackFlattenState } from '~/lib/freeze/local-flatten-rows'
import type { Deps } from './exec'
import type { TrackFlattenHistoryEntry } from './types'

// A direction writes the side it names and removes the rows only the other side has, so undoing twice or redoing twice ends in the same project.
export const applyTrackFlattenEntry = async (entry: TrackFlattenHistoryEntry, deps: Deps, direction: 'undo' | 'redo') => {
  const { before, after } = entry.data

  if (direction === 'undo') await applyTrackFlattenState(deps.projectId, before, after)
  else await applyTrackFlattenState(deps.projectId, after, before)

  await deps.actions.refreshLocalTimeline?.()
}
