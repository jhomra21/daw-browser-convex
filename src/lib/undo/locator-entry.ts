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

    if (stored) return { kind: 'locator.update', locator: to }

    // Only an entry that ends with the record absent can put it back (undo of a remove, redo of an add). Replaying an
    // update over a locator someone else deleted is a no-op: the edit it describes has nothing left to change.
    return from === null ? { kind: 'locator.restore', locator: to } : undefined
  })
}
