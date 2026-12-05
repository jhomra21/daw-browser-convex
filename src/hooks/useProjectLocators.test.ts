import 'fake-indexeddb/auto'
import { createRoot, createSignal, flush } from 'solid-js'
import { expect, test } from 'bun:test'
import type { ProjectLocator } from '@daw-browser/shared'
import { createLocalProjectEntityRow, openLocalProjectDb } from '~/lib/local-project-db'
import { LOCATOR_ROW_KIND } from '~/lib/local-project-rows'
import { notifyLocalProjectChanged } from '~/lib/local-project-changes'
import { useProjectLocators } from './useProjectLocators'

const settle = async () => { for (let turn = 0; turn < 20; turn++) { await Bun.sleep(1); flush() } }

const late = { id: 'locator-late', timeSec: 30 }
const early = { id: 'locator-early', timeSec: 2, name: 'Early' }
const tie = { id: 'locator-a', timeSec: 30 }

const putLocator = async (projectId: string, locator: ProjectLocator) => {
  const db = await openLocalProjectDb(projectId)
  await db.put('entities', createLocalProjectEntityRow(LOCATOR_ROW_KIND, locator.id, locator, Date.now()))
}

test('a local project lists its locators by time, then ID, and follows committed changes', async () => {
  const projectId = `project:locators-${crypto.randomUUID()}`
  await putLocator(projectId, late)
  await putLocator(projectId, early)
  await putLocator(projectId, tie)

  const locators = createRoot(() => useProjectLocators(() => projectId, () => undefined))
  flush()
  await settle()
  expect(locators()).toEqual([early, tie, late])
  const first = locators()

  notifyLocalProjectChanged(projectId)
  await settle()
  expect(locators()).toBe(first)

  await putLocator(projectId, { id: 'locator-late', timeSec: 1 })
  notifyLocalProjectChanged(projectId)
  await settle()
  expect(locators().map((locator) => locator.id)).toEqual(['locator-late', 'locator-early', 'locator-a'])
})

test('a cloud project lists the timeline view locators sorted, and an equal list delivered again keeps the same array', () => {
  const [cloud, setCloud] = createSignal<readonly ProjectLocator[] | undefined>([late, early])
  const locators = createRoot(() => useProjectLocators(() => 'cloud-project', cloud))
  flush()
  const first = locators()
  expect(first).toEqual([early, late])

  setCloud([{ ...late }, { ...early }])
  flush()
  expect(locators()).toBe(first)

  setCloud(undefined)
  flush()
  expect(locators()).toEqual([])
})
