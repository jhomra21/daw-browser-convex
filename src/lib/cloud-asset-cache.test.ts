import 'fake-indexeddb/auto'
import { afterEach, expect, test } from 'bun:test'

import { openLocalProjectDb } from './local-project-db'
import { readLocalOrCloudAssetFile } from './cloud-asset-cache'

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
})

test('reads a backup asset key through the backup asset route', async () => {
  const db = await openLocalProjectDb('project-1')
  await db.put('syncState', {
    key: 'cloud-source:asset:asset-1',
    value: 'projects/project-1/assets/asset-1/uuid-hash.wav',
    updatedAt: 1,
  })
  const requested: string[] = []

  globalThis.fetch = Object.assign(async (input: Parameters<typeof fetch>[0]) => {
    requested.push(String(input))

    return new Response('audio')
  }, { preconnect: originalFetch.preconnect })

  const result = await readLocalOrCloudAssetFile('project-1', 'asset-1')

  expect(requested).toEqual(['/api/cloud-backups/project-1/assets/asset-1'])
  expect(result.status).toBe('ready')
})
