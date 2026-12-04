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
