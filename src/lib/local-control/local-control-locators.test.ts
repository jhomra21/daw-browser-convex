import 'fake-indexeddb/auto'
import { expect, test } from 'bun:test'
import { z } from 'zod'
import { projectSnapshotSchemaV2, type ControlActionV1 } from '@daw-browser/control'
import type { ProjectLocator } from '@daw-browser/shared'
import { createLocalProject, openLocalProjectDb } from '~/lib/local-project-db'
import { createLocalControlService } from './local-control-service'

type LocatorRequest = { version: 'v1'; projectId: string; idempotencyKey?: string; expectedRevision?: number; actions: ControlActionV1[] }

const wire = (value: LocatorRequest) => z.json().parse(JSON.parse(JSON.stringify(value)))

const actor = { subject: 'local:00000000-0000-4000-8000-000000000000' }

const verse = { id: 'locator-verse', timeSec: 8, name: 'Verse' } satisfies ProjectLocator

const setup = async () => {
  const project = await createLocalProject(`Locators ${crypto.randomUUID()}`)
  const service = createLocalControlService({ actor })
  let key = 0

  const commit = (actions: ControlActionV1[], expectedRevision?: number) => service.commit(wire({
    version: 'v1', projectId: project.id, idempotencyKey: `locator-commit-${key++}`, expectedRevision, actions,
  }))

  const snapshot = async () => projectSnapshotSchemaV2.parse(await service.snapshotV2({ projectId: project.id }))
  const storedRows = async () => (await openLocalProjectDb(project.id)).getAllFromIndex('entities', 'by-kind', 'locator')

  return { project, service, commit, snapshot, storedRows }
}

test('add, update and remove store one locator entity each and read back through the V2 snapshot', async () => {
  const { project, service, commit, snapshot, storedRows } = await setup()
  const before = await snapshot()
  expect(before.locators).toEqual([])

  const request: LocatorRequest = { version: 'v1', projectId: project.id, expectedRevision: before.project.revision, actions: [{ kind: 'locator.add', locator: verse }] }
  expect((await service.preview(wire(request))).applied).toBe(true)
  expect(await storedRows()).toEqual([])

  await commit(request.actions, before.project.revision)
  const added = await snapshot()
  expect(added.locators).toEqual([verse])
  expect(added.project.revision).toBe(before.project.revision + 1)
  expect(await storedRows()).toEqual([expect.objectContaining({ kind: 'locator', id: 'locator-verse', value: verse })])
  // Reading again must not look like drift: the stored digest covers the locators.
  expect((await snapshot()).project.revision).toBe(added.project.revision)

  await commit([{ kind: 'locator.add', locator: { id: 'locator-intro', timeSec: 0 } }])
  await commit([{ kind: 'locator.update', locator: { id: 'locator-verse', timeSec: 2 } }])
  expect((await snapshot()).locators).toEqual([{ id: 'locator-intro', timeSec: 0 }, { id: 'locator-verse', timeSec: 2 }])
  expect((await storedRows()).find((row) => row.id === 'locator-verse')?.value).toEqual({ id: 'locator-verse', timeSec: 2 })

  await commit([{ kind: 'locator.remove', locatorId: 'locator-intro' }])
  await commit([{ kind: 'locator.remove', locatorId: 'locator-verse' }])
  expect((await snapshot()).locators).toEqual([])
  expect(await storedRows()).toEqual([])
  expect((await service.history({ projectId: project.id, limit: 10 })).entries).toHaveLength(5)
})

test('V1 reads never see locators and a locator-free project keeps its digest', async () => {
  const { project, service, commit, snapshot } = await setup()
  const revision = (await snapshot()).project.revision

  expect((await snapshot()).project.revision).toBe(revision)
  await commit([{ kind: 'locator.add', locator: verse }])

  expect('locators' in (await service.snapshot({ projectId: project.id }))).toBe(false)
  expect((await snapshot()).locators).toHaveLength(1)
})

test('typed refusals: duplicate add, unknown update and remove, stale revision', async () => {
  const { commit, snapshot } = await setup()
  await commit([{ kind: 'locator.add', locator: verse }])
  const stale = await snapshot()

  await expect(commit([{ kind: 'locator.add', locator: verse }])).rejects.toMatchObject({ data: { code: 'validation' } })
  await expect(commit([{ kind: 'locator.update', locator: { id: 'missing', timeSec: 1 } }])).rejects.toMatchObject({ data: { code: 'not-found' } })
  await expect(commit([{ kind: 'locator.remove', locatorId: 'missing' }])).rejects.toMatchObject({ data: { code: 'not-found' } })

  await commit([{ kind: 'locator.update', locator: { id: 'locator-verse', timeSec: 3 } }])
  await expect(commit([{ kind: 'locator.update', locator: { id: 'locator-verse', timeSec: 4 } }], stale.project.revision))
    .rejects.toMatchObject({ data: { code: 'revision-conflict' } })
})

test('locator.remove captures a recovery that recovery.restore replays once; locator.restore is the replay action', async () => {
  const { commit, snapshot } = await setup()
  await commit([{ kind: 'locator.add', locator: verse }])

  const removed = await commit([{ kind: 'locator.remove', locatorId: 'locator-verse' }])
  expect(removed.recoveries).toEqual([expect.objectContaining({ actionIndex: 0, kind: 'locator.remove' })])

  const recoveryId = removed.recoveries[0]?.id ?? ''
  expect((await commit([{ kind: 'recovery.restore', recovery: { id: recoveryId } }])).applied).toBe(true)
  expect((await snapshot()).locators).toEqual([verse])
  await expect(commit([{ kind: 'recovery.restore', recovery: { id: recoveryId } }])).rejects.toBeDefined()

  expect((await commit([{ kind: 'locator.update', locator: { id: 'locator-verse', timeSec: 9 } }])).recoveries).toEqual([])

  await commit([{ kind: 'locator.remove', locatorId: 'locator-verse' }])
  await commit([{ kind: 'locator.restore', locator: verse }])
  expect((await snapshot()).locators).toEqual([verse])
  await expect(commit([{ kind: 'locator.restore', locator: verse }])).rejects.toMatchObject({ data: { code: 'validation' } })
})
