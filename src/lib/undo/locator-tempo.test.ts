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

const verse = { id: 'locator-verse', timeSec: 4, name: 'Verse' } satisfies ProjectLocator
const moved = { ...verse, timeSec: 6 }

// A locator edit made at 120 BPM and replayed after the project went to 90: the locator follows its beat.
test('a locator edit undone and redone at another tempo lands on the beat it was made at', async () => {
  const project = await createLocalProject(`Locator tempo ${crypto.randomUUID()}`)
  const control = createProjectControlClient({ projectId: project.id, convexClient, convexApi })
  await commitProjectAction(control, project.id, () => ({ kind: 'locator.add', locator: { ...verse, timeSec: 4 * 120 / 90 } }))

  const deps: Deps = {
    convexClient, convexApi, getTracks: () => [], getHistoryEntries: () => [], projectId: project.id, userId: 'user',
    persistLocalMix: () => undefined, grantTrackWrite: () => undefined, grantClipWrite: () => undefined,
    controlClient: control, actions: unusedHistoryActions, getBpm: () => 90,
  }

  const entry = { ...buildLocatorHistoryEntry({ projectId: project.id, before: verse, after: moved }), basisTempoBpm: 120 }
  const timeSec = async () => (await control.snapshotV2()).locators.map((locator) => locator.timeSec)
  await execUndo(entry, deps)
  expect(await timeSec()).toEqual([expect.closeTo(4 * 120 / 90, 9)])
  await execRedo(entry, deps)
  expect(await timeSec()).toEqual([expect.closeTo(6 * 120 / 90, 9)])
})
