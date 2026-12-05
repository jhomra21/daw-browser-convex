import 'fake-indexeddb/auto'
import { expect, test } from 'bun:test'
import type { ProjectLocator } from '@daw-browser/shared'
import { convexApi, convexClient } from '~/lib/convex'
import { createLocalProject } from '~/lib/local-project-db'
import { createProjectControlClient } from '~/lib/project-control-client'
import { commitProjectAction } from '~/lib/project-control-commit'
import { unusedHistoryActions } from '~/test-support/unused-history-actions'
import { buildLocatorHistoryEntry } from './builders'
import { execRedo, execUndo, type Deps } from './exec'

const setup = async () => {
  const project = await createLocalProject(`Locator history ${crypto.randomUUID()}`)
  const control = createProjectControlClient({ projectId: project.id, convexClient, convexApi })

  const deps: Deps = {
    convexClient,
    convexApi,
    getTracks: () => [],
    getHistoryEntries: () => [],
    projectId: project.id,
    userId: 'user',
    persistLocalMix: () => undefined,
    grantTrackWrite: () => undefined,
    grantClipWrite: () => undefined,
    controlClient: control,
    // The locator entry only talks to the control client; any other action would be a bug in it.
    actions: unusedHistoryActions,
  }

  return { project, control, deps }
}

const verse = { id: 'locator-verse', timeSec: 8, name: 'Verse' } satisfies ProjectLocator

test('locator-history-entry undoes and redoes add, update and remove through project control', async () => {
  const { project, control, deps } = await setup()
  const locators = async () => (await control.snapshotV2()).locators

  await commitProjectAction(control, project.id, () => ({ kind: 'locator.add', locator: verse }))
  const addEntry = buildLocatorHistoryEntry({ projectId: project.id, before: null, after: verse })
  expect(addEntry.type).toBe('locator-change')
  await execUndo(addEntry, deps)
  expect(await locators()).toEqual([])
  await execRedo(addEntry, deps)
  expect(await locators()).toEqual([verse])

  const moved = { ...verse, timeSec: 12 }
  await commitProjectAction(control, project.id, () => ({ kind: 'locator.update', locator: moved }))
  const updateEntry = buildLocatorHistoryEntry({ projectId: project.id, before: verse, after: moved })
  await execUndo(updateEntry, deps)
  expect(await locators()).toEqual([verse])
  await execRedo(updateEntry, deps)
  expect(await locators()).toEqual([moved])

  await commitProjectAction(control, project.id, () => ({ kind: 'locator.remove', locatorId: verse.id }))
  const removeEntry = buildLocatorHistoryEntry({ projectId: project.id, before: moved, after: null })
  await execUndo(removeEntry, deps)
  expect(await locators()).toEqual([moved])
  await execRedo(removeEntry, deps)
  expect(await locators()).toEqual([])
})

test('a replay survives the locator being edited elsewhere: undo of an add is a no-op when it is already gone', async () => {
  const { project, control, deps } = await setup()
  const entry = buildLocatorHistoryEntry({ projectId: project.id, before: null, after: verse })

  await execUndo(entry, deps)
  expect((await control.snapshotV2()).locators).toEqual([])
})

test('undo and redo of an update do not bring back a locator that was deleted elsewhere', async () => {
  const { project, control, deps } = await setup()
  const moved = { ...verse, timeSec: 12 }

  await commitProjectAction(control, project.id, () => ({ kind: 'locator.add', locator: verse }))
  await commitProjectAction(control, project.id, () => ({ kind: 'locator.update', locator: moved }))
  const updateEntry = buildLocatorHistoryEntry({ projectId: project.id, before: verse, after: moved })
  await commitProjectAction(control, project.id, () => ({ kind: 'locator.remove', locatorId: verse.id }))

  await execUndo(updateEntry, deps)
  expect((await control.snapshotV2()).locators).toEqual([])
  await execRedo(updateEntry, deps)
  expect((await control.snapshotV2()).locators).toEqual([])
})
