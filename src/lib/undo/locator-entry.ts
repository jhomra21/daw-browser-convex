import { commitProjectAction } from '~/lib/project-control-commit'
import type { Deps } from './exec'
import type { LocatorHistoryEntry } from './types'

// Replays one locator edit through the project control path, so history shares the revision, keys and sync of a live edit.
export const applyLocatorEntry = async (entry: LocatorHistoryEntry, deps: Deps, direction: 'undo' | 'redo') => {
  const control = deps.controlClient

  if (!control) throw new Error('Control client is unavailable for locator history.')
  const { before, after } = entry.data
  const [from, to] = direction === 'undo' ? [after, before] : [before, after]

  await commitProjectAction(control, deps.projectId, (snapshot) => {
    const stored = snapshot.locators.some((locator) => locator.id === (to ?? from)?.id)

    if (to === null) return stored ? { kind: 'locator.remove', locatorId: from?.id ?? '' } : undefined

    // Putting a record back, whether it was removed or never added yet, restores it as stored.
    return stored ? { kind: 'locator.update', locator: to } : { kind: 'locator.restore', locator: to }
  })
}
