import { Database } from 'bun:sqlite'
import { expect, mock, test } from 'bun:test'
import { Hono } from 'hono'
import type { ApiBindings } from '../app-types'

const database = new Database(':memory:')

database.exec('CREATE TABLE user (id TEXT PRIMARY KEY, name TEXT NOT NULL)')

database.prepare('INSERT INTO user (id, name) VALUES (?, ?)').run('guest-1', 'Ada Guest')

const d1 = {
  prepare: (query: string) => ({
    bind: (...values: unknown[]) => ({
      all: async () => ({ results: database.prepare(query).all(...values.map((value) => String(value))) }),
    }),
  }),
}

mock.module('../project-access', () => ({
  requireProjectRoleContextForApi: async () => ({
    convex: {
      query: async () => [
        { userId: 'guest-1', role: 'editor' },
        { userId: 'deleted-account', role: 'viewer' },
      ],
    },
  }),
  requireAuthenticatedConvexForApi: async () => null,
}))

const { registerShareInviteRoutes } = await import('./share-invites')

test('the member list carries each member display name, and leaves it out when the account has none', async () => {
  const app = new Hono<ApiBindings>()
  registerShareInviteRoutes(app)

  const response = await app.request('/api/projects/project-1/members', {}, { daw_convex_auth: d1 })

  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({
    members: [
      { userId: 'guest-1', role: 'editor', name: 'Ada Guest' },
      { userId: 'deleted-account', role: 'viewer' },
    ],
  })
})
