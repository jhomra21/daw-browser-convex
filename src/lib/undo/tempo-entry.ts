import { isLocalId } from '@daw-browser/shared'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'
import { commitKeyedProjectAction } from '~/lib/project-control-commit'
import type { Deps } from './exec'
import type { TempoHistoryEntry } from './types'

// Replays through the same writer as the original change. A cloud replay only applies while its recorded tempo is current.
export const applyTempoEntry = async (entry: TempoHistoryEntry, deps: Deps, direction: 'undo' | 'redo') => {
  const { fromBpm, toBpm } = entry.data

  if (isLocalId('project', deps.projectId)) {
    const change = await createLocalTimelineRepository(deps.projectId).setProjectTempo(direction === 'undo' ? fromBpm : toBpm)

    if (change) await deps.actions.applyProjectTempo?.(change)

    return
  }

  const control = deps.controlClient

  if (!control) throw new Error('Control client is unavailable for tempo history.')
  const [expected, target] = direction === 'undo' ? [toBpm, fromBpm] : [fromBpm, toBpm]

  const { committed } = await commitKeyedProjectAction(control, deps.projectId, (snapshot) => (
    snapshot.project.tempoBpm === expected ? { kind: 'project.settings.set', tempoBpm: target } : undefined
  ))

  if (committed) await deps.actions.applyProjectTempo?.({ fromBpm: expected, toBpm: target })
}
