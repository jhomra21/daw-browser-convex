import { expect, test } from 'bun:test'
import { Hono } from 'hono'
import { exportJWK } from 'jose'
import {
  PROJECT_MANIFEST_SCHEMA_VERSION,
  type ProjectManifest,
} from '@daw-browser/shared'

import type { ApiBindings } from '../app-types'
import type { Session } from '../auth'
import { registerCloudBackupRoutes } from './cloud-backups'

test('accepts a backup manifest with a newly uploaded asset', async () => {
  const keyPair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  )

  const privateJwk = await exportJWK(keyPair.privateKey)

  const user = {
    id: 'user-1',
    name: 'Test User',
    email: 'test@example.com',
    emailVerified: true,
    image: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  } satisfies Session['user']

  const application = new Hono<ApiBindings>()
  application.use('*', async (context, next) => {
    context.set('user', user)

    await next()
  })
  registerCloudBackupRoutes(application)

  const manifest: ProjectManifest = {
    schemaVersion: PROJECT_MANIFEST_SCHEMA_VERSION,
    projectId: 'project-1',
    name: 'Fixture',
    mode: 'backup',
    updatedAt: 100,
    entityCount: 0,
    assetCount: 1,
    entities: [],
    assets: [{
      id: 'asset-1',
      name: 'sample.wav',
      mimeType: 'audio/wav',
      sizeBytes: 5,
      storagePath: 'asset-1.wav',
      createdAt: 100,
      updatedAt: 100,
    }],
    projectState: [],
    syncState: [],
    externalPluginArtifacts: [],
  }

  const form = new FormData()
  form.set('projectId', manifest.projectId)
  form.set('manifest', JSON.stringify(manifest))
  form.set('conflictAction', 'overwrite')
  form.set('asset:asset-1', new File(['audio'], 'sample.wav', { type: 'audio/wav' }))

  const response = await application.request('https://control.example/api/cloud-backups', {
    method: 'POST',
    body: form,
  }, {
    CONVEX_AUTH_PRIVATE_JWK: JSON.stringify(privateJwk),
    VITE_CONVEX_URL: 'https://convex.example',
  })

  const body = await response.json()

  expect(body).not.toEqual({ error: 'Invalid manifest' })
})
