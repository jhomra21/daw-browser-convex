import 'fake-indexeddb/auto'
import { createRoot, flush } from 'solid-js'
import { expect, test } from 'bun:test'
import type { ProjectLocator } from '@daw-browser/shared'
import { convexApi, convexClient } from '~/lib/convex'
import { createLocalProject } from '~/lib/local-project-db'
import { createProjectControlClient, type ProjectControlClient } from '~/lib/project-control-client'
import { commitProjectAction } from '~/lib/project-control-commit'
import type { HistoryEntry } from '~/lib/undo/types'
import { createTimelineLocators } from './create-timeline-locators'

const verse = { id: 'locator-verse', timeSec: 2, name: 'Verse' } satisfies ProjectLocator

// A control client whose first read after a commit is held until released, or fails: the post-commit read an edit must not depend on.
const slowReads = (control: ProjectControlClient, mode: 'hold' | 'fail') => {
  let release = () => {}
  const released = new Promise<void>((resolve) => { release = resolve })
  let committed = false
  let spent = false

  const wrapped: ProjectControlClient = {
    ...control,
    commitV1: async (request) => {
      const result = await control.commitV1(request)
      committed = true

      return result
    },
    snapshotV2: async () => {
      if (committed && !spent) {
        spent = true

        if (mode === 'fail') throw new Error('The read failed.')
        await released
      }

      return control.snapshotV2()
    },
  }

  return { wrapped, release }
}

const setup = async (mode: 'hold' | 'fail') => {
  const project = await createLocalProject(`Locator edits ${crypto.randomUUID()}`)
  const real = createProjectControlClient({ projectId: project.id, convexClient, convexApi })
  await commitProjectAction(real, project.id, () => ({ kind: 'locator.add', locator: verse }))
  const { wrapped, release } = slowReads(real, mode)
  const pushed: HistoryEntry[] = []
  const notices: string[] = []

  const model = createRoot(() => createTimelineLocators({
    projectId: () => project.id,
    control: () => wrapped,
    cloudLocators: () => undefined,
    canEdit: () => true,
    pushHistory: (entry) => { pushed.push(entry) },
    trackEdit: (edit) => edit,
    playheadSec: () => 0,
    endSec: () => 20,
    locate: () => undefined,
    notify: (_title, message) => { notices.push(message) },
  }))

  flush()

  return { real, model, pushed, notices, release }
}

const changes = (entries: readonly HistoryEntry[]) => entries.map((entry) => entry.type === 'locator-change' ? entry.data : undefined)

test('a move and a rename in flight together leave two history entries, in commit order, each from its own commit', async () => {
  const { real, model, pushed, release } = await setup('hold')
  const moved = { ...verse, timeSec: 5 }
  const renamed = { ...moved, name: 'Bridge' }

  const move = model.ruler.move(verse, 5)
  await Bun.sleep(30)
  const rename = model.ruler.rename(verse, 'Bridge')
  await Bun.sleep(30)
  release()
  expect(await Promise.all([move, rename])).toEqual([true, true])

  expect(changes(pushed)).toEqual([{ before: verse, after: moved }, { before: moved, after: renamed }])
  expect((await real.snapshotV2()).locators).toEqual([renamed])
})

test('a saved edit keeps its undo entry when the read after the commit fails', async () => {
  const { real, model, pushed, notices } = await setup('fail')
  const moved = { ...verse, timeSec: 5 }

  expect(await model.ruler.move(verse, 5)).toBe(true)
  expect(changes(pushed)).toEqual([{ before: verse, after: moved }])
  expect(notices).toEqual([])
  expect((await real.snapshotV2()).locators).toEqual([moved])
})
