import { expect, test } from 'bun:test'
import { convexTest } from 'convex-test'
import { api } from '../convex/_generated/api'
import schema from '../convex/schema'
import { timelineOperationFailure } from './timeline-operation-executor'

// The route maps a failed send write through timelineOperationFailure, so a lock refusal must be a 403 the outbox treats as permanent.
const modules = {
  '../convex/_generated/api.ts': () => import('../convex/_generated/api'),
  '../convex/projects.ts': () => import('../convex/projects'),
  '../convex/r2Deletes.ts': () => import('../convex/r2Deletes'),
  '../convex/timeline.ts': () => import('../convex/timeline'),
  '../convex/tracks.ts': () => import('../convex/tracks'),
}

const owner = 'send-lock-owner'
const projectId = 'send-lock-project'

test('a send refused because the track is locked maps to a permanent failure the outbox dead-letters', async () => {
  const t = convexTest(schema, modules)
  await t.withIdentity({ subject: owner }).mutation(api.projects.createOwnedRoom, { projectId })

  const ids = await t.run(async (ctx) => {
    const addTrack = async (name: string, index: number, channelRole: string, lockedBy?: string) => {
      const id = await ctx.db.insert('tracks', { projectId, name, index, kind: 'audio' })
      await ctx.db.insert('mixerChannels', {
        projectId, trackId: id, volume: 0.8, channelRole, sends: [],
        lockedBy, lockedAt: lockedBy ? Date.now() : undefined,
      })
      await ctx.db.insert('ownerships', { projectId, ownerUserId: owner, trackId: id })

      return id
    }

    return { locked: await addTrack('Locked', 0, 'track', 'someone-else'), returnA: await addTrack('Return A', 1, 'return') }
  })

  const refusal = await t.withIdentity({ subject: owner }).mutation(api.tracks.serverSetSendAmount, {
    trackId: String(ids.locked), targetId: String(ids.returnA), amount: 0.5,
  }).then(() => undefined, (error: Error) => error)

  expect(timelineOperationFailure(refusal)).toMatchObject({ status: 403, message: 'Track locked by another user' })
})
