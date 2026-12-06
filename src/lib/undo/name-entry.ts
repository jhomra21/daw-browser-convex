import { commitProjectAction } from '~/lib/project-control-commit'
import { storedTimelineName, timelineRenameAction } from '~/lib/timeline-rename'
import type { Deps } from './exec'
import { isLocalHistoryProject } from './history-persistence'
import { buildHistoryRefIndex, resolveClipId, resolveTrackId } from './refs'
import type { NameHistoryEntry } from './types'

// Replays one rename through the project control path, so history shares the revision, keys and sync of a live edit.
export const applyNameEntry = async (entry: NameHistoryEntry, deps: Deps, direction: 'undo' | 'redo') => {
  const control = deps.controlClient

  if (!control) throw new Error('Control client is unavailable for name history.')
  const { target: kind, ref, from, to } = entry.data
  const index = buildHistoryRefIndex(deps.getHistoryEntries(), deps.getTracks())
  const id = kind === 'track' ? resolveTrackId(index, ref) : resolveClipId(index, ref)

  if (id === undefined) throw new Error(`${kind === 'track' ? 'Track' : 'Clip'} not found for name-change history entry`)
  const target = { kind, id }
  const [expected, name] = direction === 'undo' ? [to, from] : [from, to]

  // Like a locator edit, a rename replays only over the name it made or replaced. A name someone else changed since is theirs: nothing is written.
  await commitProjectAction(control, deps.projectId, (snapshot) => (
    storedTimelineName(snapshot, target) === expected ? timelineRenameAction(target, name) : undefined
  ))

  if (isLocalHistoryProject(deps)) await deps.actions.refreshLocalTimeline?.()
}
