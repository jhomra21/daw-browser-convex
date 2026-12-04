import { expect, mock, test } from 'bun:test'
import { Hono } from 'hono'
import {
  PROJECT_MANIFEST_SCHEMA_VERSION,
  type ProjectManifest,
} from '@daw-browser/shared'

import type { ApiBindings } from '../app-types'
import type { Session } from '../auth'

const user = {
  id: 'user-1',
  name: 'Test User',
  email: 'test@example.com',
  emailVerified: true,
  image: null,
  createdAt: new Date(),
  updatedAt: new Date(),
} satisfies Session['user']

let storedManifest: ProjectManifest | undefined
let createdCloudProject: { projectId: string; name?: string } | undefined
let readerRole: 'owner' | 'editor' | 'viewer' | null = null
let latestBackup: { manifest: ProjectManifest; manifestVersion: string } | null = null

mock.module('../project-access', () => ({
  requireAuthenticatedConvexForApi: async () => ({
    user,
    convex: {
      query: async () => false,
      mutation: async (operation: { _name: string }, args: { manifest?: ProjectManifest; projectId?: string; name?: string }) => {
        void operation

        if (args.manifest) storedManifest = args.manifest

        if (args.projectId) {
          createdCloudProject = { projectId: args.projectId }

          if (args.name !== undefined) createdCloudProject.name = args.name
        }

        return {
          conflict: null,
          manifestVersion: 'version-1',
          queuedDeletedCloudKeys: [],
          status: 'ok',
        }
      },
    },
  }),
  requireProjectDeleteOwnerContextForApi: async () => null,
  requireProjectRoleContextForApi: async () => readerRole && {
    user,
    convex: { query: async () => latestBackup },
  },
}))

mock.module('../r2-delete-queue', () => ({
  deleteR2Keys: async () => undefined,
  drainProjectPrefixDelete: async () => undefined,
  drainR2DeleteQueue: async () => ({ deletedKeys: [] }),
}))

const { registerCloudBackupRoutes } = await import('./cloud-backups')

const createManifest = (asset: ProjectManifest['assets'][number]): ProjectManifest => ({
  schemaVersion: PROJECT_MANIFEST_SCHEMA_VERSION,
  projectId: 'project-1',
  name: 'Fixture',
  mode: 'backup',
  updatedAt: 100,
  entityCount: 0,
  assetCount: 1,
  entities: [],
  assets: [asset],
  projectState: [],
  syncState: [],
  externalPluginArtifacts: [],
})

const backup = async (manifest: ProjectManifest, includeAssetUpload: boolean) => {
  storedManifest = undefined
  const application = new Hono<ApiBindings>()
  application.use('*', async (context, next) => {
    context.set('user', user)
    await next()
  })
  registerCloudBackupRoutes(application)

  const form = new FormData()
  form.set('projectId', manifest.projectId)
  form.set('manifest', JSON.stringify(manifest))
  form.set('conflictAction', 'overwrite')

  if (includeAssetUpload) {
    form.set('asset:asset-1', new File(['audio'], 'sample.wav', { type: 'audio/wav' }))
  }

  return await application.request('https://control.example/api/cloud-backups', {
    method: 'POST',
    body: form,
  }, {
    daw_audio_samples: {
      put: async () => undefined,
    },
  } satisfies ApiBindings['Bindings'])
}

test('creates a cloud project with its requested name', async () => {
  createdCloudProject = undefined
  const application = new Hono<ApiBindings>()
  application.use('*', async (context, next) => {
    context.set('user', user)
    await next()
  })
  registerCloudBackupRoutes(application)

  const response = await application.request('https://control.example/api/cloud-projects', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectId: 'cloud-project-1', name: 'Cloud' }),
  }, {
    daw_audio_samples: { put: async () => undefined },
  } satisfies ApiBindings['Bindings'])

  expect(response.status).toBe(200)
  expect(createdCloudProject).toEqual({ projectId: 'cloud-project-1', name: 'Cloud' })
})

test('accepts and stores a backup manifest with a newly uploaded asset', async () => {
  const manifest = createManifest({
    id: 'asset-1',
    name: 'sample.wav',
    mimeType: 'audio/wav',
    sizeBytes: 5,
    storagePath: 'asset-1.wav',
    createdAt: 100,
    updatedAt: 100,
  })

  const response = await backup(manifest, true)
  const body = await response.json()

  expect(response.status).toBe(200)
  expect(body).toMatchObject({ ok: true })
  expect(storedManifest?.assets[0]?.cloudKey).toStartWith('projects/project-1/assets/asset-1/')
})

test('rejects a cloud key outside the project asset prefix', async () => {
  const manifest = createManifest({
    id: 'asset-1',
    name: 'sample.wav',
    mimeType: 'audio/wav',
    sizeBytes: 5,
    storagePath: 'asset-1.wav',
    createdAt: 100,
    updatedAt: 100,
    cloudKey: 'projects/another-project/assets/asset-1/audio.wav',
  })

  const response = await backup(manifest, false)

  expect(response.status).toBe(400)
  expect(await response.json()).toEqual({ error: 'Invalid manifest' })
})

test('rejects a new asset without an uploaded file part', async () => {
  const manifest = createManifest({
    id: 'asset-1',
    name: 'sample.wav',
    mimeType: 'audio/wav',
    sizeBytes: 5,
    storagePath: 'asset-1.wav',
    createdAt: 100,
    updatedAt: 100,
  })

  const response = await backup(manifest, false)

  expect(response.status).toBe(400)
  expect(await response.json()).toEqual({ error: 'Missing backup asset upload' })
})

const backupAsset = (id: string, cloudKey?: string): ProjectManifest['assets'][number] => ({
  id,
  name: 'sample.wav',
  mimeType: 'audio/wav',
  sizeBytes: 10,
  storagePath: `${id}.wav`,
  createdAt: 100,
  updatedAt: 100,
  cloudKey,
})

const readBackupAsset = async (assetId: string, headers?: Record<string, string>) => {
  const requestedKeys: string[] = []
  const application = new Hono<ApiBindings>()
  application.use('*', async (context, next) => {
    context.set('user', user)
    await next()
  })
  registerCloudBackupRoutes(application)

  const response = await application.request(`https://control.example/api/cloud-backups/project-1/assets/${assetId}`, { headers }, {
    daw_audio_samples: {
      get: async (key: string, options?: { range?: Headers }) => {
        requestedKeys.push(key)
        const bytes = new TextEncoder().encode('0123456789')
        const range = /^bytes=(\d+)-(\d+)$/.exec(options?.range?.get('range') ?? '')
        const offset = range ? Number(range[1]) : undefined
        const length = range ? Number(range[2]) - Number(range[1]) + 1 : undefined

        return {
          body: new Blob([range ? bytes.slice(offset, offset! + length!) : bytes]).stream(),
          size: bytes.byteLength,
          httpMetadata: { contentType: 'audio/wav' },
          range: range ? { offset, length } : undefined,
        }
      },
    },
  } satisfies ApiBindings['Bindings'])

  return { response, requestedKeys }
}

const withBackup = (...assets: ProjectManifest['assets']) => {
  readerRole = 'viewer'
  latestBackup = { manifest: { ...createManifest(assets[0]), assets }, manifestVersion: 'version-1' }
}

test('serves a backup asset to a project member from the key in the latest manifest', async () => {
  const cloudKey = 'projects/project-1/assets/asset-1/uuid-hash.wav'
  withBackup(backupAsset('asset-1', cloudKey))
  const { response, requestedKeys } = await readBackupAsset('asset-1')

  expect(response.status).toBe(200)
  expect(await response.text()).toBe('0123456789')
  expect(response.headers.get('Cache-Control')).toBe('private, no-store')
  expect(requestedKeys).toEqual([cloudKey])
})

test('serves a Range request for a backup asset', async () => {
  withBackup(backupAsset('asset-1', 'projects/project-1/assets/asset-1/uuid-hash.wav'))
  const { response } = await readBackupAsset('asset-1', { Range: 'bytes=2-4' })

  expect(response.status).toBe(206)
  expect(response.headers.get('Content-Range')).toBe('bytes 2-4/10')
  expect(await response.text()).toBe('234')
})

test('refuses a backup asset to a user without access to the project', async () => {
  withBackup(backupAsset('asset-1', 'projects/project-1/assets/asset-1/uuid-hash.wav'))
  readerRole = null
  const { response, requestedKeys } = await readBackupAsset('asset-1')

  expect(response.status).toBe(403)
  expect(requestedKeys).toEqual([])
})

test('does not read R2 for an asset the latest manifest does not list', async () => {
  withBackup(backupAsset('asset-1', 'projects/project-1/assets/asset-1/uuid-hash.wav'))
  const { response, requestedKeys } = await readBackupAsset('asset-2')

  expect(response.status).toBe(404)
  expect(requestedKeys).toEqual([])
})

test('does not read R2 for a manifest asset without a valid project cloud key', async () => {
  withBackup(backupAsset('asset-1'), backupAsset('asset-2', 'projects/another-project/assets/asset-2/x.wav'))

  for (const assetId of ['asset-1', 'asset-2']) {
    const { response, requestedKeys } = await readBackupAsset(assetId)

    expect(response.status).toBe(404)
    expect(requestedKeys).toEqual([])
  }
})
