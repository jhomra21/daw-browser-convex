import { isLocalId } from '@daw-browser/shared'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'
import type { Deps } from './exec'
import type { TempoHistoryEntry } from './types'

// Retimes the project again through the repository, so an undo restores the exact seconds a tempo change moved.
// A project already at the target tempo (an edit made elsewhere since) has nothing to retime.
export const applyTempoEntry = async (entry: TempoHistoryEntry, deps: Deps, direction: 'undo' | 'redo') => {
  if (!isLocalId('project', deps.projectId)) throw new Error('Tempo history is only available for local projects.')
  const { fromBpm, toBpm } = entry.data
  const change = await createLocalTimelineRepository(deps.projectId).setProjectTempo(direction === 'undo' ? fromBpm : toBpm)

  if (change) await deps.actions.applyProjectTempo?.(change)
}
