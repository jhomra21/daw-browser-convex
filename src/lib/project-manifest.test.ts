import 'fake-indexeddb/auto'
import { expect, test } from 'bun:test'
import { createLocalProject, openLocalProjectDb } from './local-project-db'
import { isProjectManifestSyncStateKey, buildProjectManifest } from './project-manifest'

test('the manifest never contains cloud-move rows', async () => {
  const project = await createLocalProject(`Manifest ${crypto.randomUUID()}`)
  const db = await openLocalProjectDb(project.id)
  await db.put('syncState', { key: 'cloud-move:state', value: { cloudProjectId: 'c' }, updatedAt: 1 })
  await db.put('syncState', { key: 'cloud-move:done', value: { cloudProjectId: 'c', movedAt: 1 }, updatedAt: 1 })
  await db.put('syncState', { key: 'keep:me', value: 1, updatedAt: 1 })

  const manifest = await buildProjectManifest(project.id)

  expect(manifest.syncState.map((row) => row.key)).toContain('keep:me')
  expect(manifest.syncState.some((row) => row.key.startsWith('cloud-move:'))).toBe(false)
  expect(isProjectManifestSyncStateKey('cloud-move:cursor:3')).toBe(false)
})
