import { afterEach, expect, test } from 'bun:test'
import type { JsonValueInput } from '@daw-browser/shared'
import { createShareInvite, listProjectMembers } from './cloud-projects-api'

const originalFetch = globalThis.fetch
const requests: { url: string; body: unknown }[] = []

const stubFetch = (response: JsonValueInput) => {
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({ url: String(input), body: JSON.parse(String(init?.body ?? 'null')) })

      return Response.json(response)
    },
    { preconnect: originalFetch.preconnect },
  )
}

afterEach(() => {
  globalThis.fetch = originalFetch
  requests.length = 0
})

test('a share invite is created for the role it is asked for', async () => {
  stubFetch({ token: 'tok' })

  expect(await createShareInvite('project-1', 'editor')).toBe('tok')
  expect(await createShareInvite('project-1', 'viewer')).toBe('tok')
  expect(requests.map((request) => request.body)).toEqual([
    { projectId: 'project-1', role: 'editor' },
    { projectId: 'project-1', role: 'viewer' },
  ])
})

test('listed members keep their display name when the server sends one', async () => {
  stubFetch({ members: [{ userId: 'a', role: 'editor', name: 'Ada' }, { userId: 'b', role: 'viewer' }] })

  expect(await listProjectMembers('project-1')).toEqual([
    { userId: 'a', role: 'editor', name: 'Ada' },
    { userId: 'b', role: 'viewer' },
  ])
})
