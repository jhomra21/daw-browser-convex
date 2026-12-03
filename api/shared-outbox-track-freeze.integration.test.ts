import { expect, test } from 'bun:test'
import { convexTest } from 'convex-test'
import 'fake-indexeddb/auto'
import { AUDIO_EFFECT_CONTRACTS, parseSharedTimelineOperation } from '@daw-browser/shared'
import { api } from '../convex/_generated/api'
import schema from '../convex/schema'
import { executeTimelineOperation, timelineOperationFailure } from './timeline-operation-executor'
import { installFetch } from '../src/test-support/install-fetch'
import { openLocalProjectDb } from '../src/lib/local-project-db'
import { flushSharedOutbox } from '../src/lib/shared-outbox'

// A collaborator's edit of a frozen surface must end as a dead letter, never as a retry loop.
const modules = {
  '../convex/_generated/api.ts': () => import('../convex/_generated/api'),
  '../convex/clips.ts': () => import('../convex/clips'),
  '../convex/effects.ts': () => import('../convex/effects'),
  '../convex/projects.ts': () => import('../convex/projects'),
  '../convex/timeline.ts': () => import('../convex/timeline'),
  '../convex/trackFreezes.ts': () => import('../convex/trackFreezes'),
  '../convex/tracks.ts': () => import('../convex/tracks'),
}

const owner = 'freeze-owner'
const collaborator = 'freeze-collaborator'
const projectId = 'freeze-outbox-project'

const seed = async () => {
  const t = convexTest(schema, modules)
  await t.withIdentity({ subject: owner }).mutation(api.projects.createOwnedRoom, { projectId })
  const editor = t.withIdentity({ subject: collaborator })

  const ids = await t.run(async (ctx) => {
    await ctx.db.insert('ownerships', { projectId, ownerUserId: collaborator, role: 'editor' })
    const trackId = await ctx.db.insert('tracks', { projectId, name: 'Frozen', index: 0, kind: 'audio' })
    await ctx.db.insert('mixerChannels', { projectId, trackId, volume: 0.8, channelRole: 'track', sends: [] })
    await ctx.db.insert('ownerships', { projectId, ownerUserId: owner, trackId })

    const clipId = await ctx.db.insert('clips', {
      projectId, trackId, startSec: 0, duration: 10, sourceAssetKey: 'asset-1', sourceKind: 'upload',
      sourceDurationSec: 40, sourceSampleRate: 48_000, sourceChannelCount: 2,
    })

    await ctx.db.insert('ownerships', { projectId, ownerUserId: owner, clipId })

    return { trackId, clipId }
  })

  await t.withIdentity({ subject: owner }).mutation(api.effects.serverSetProcessorParams, {
    projectId, trackId: ids.trackId, effect: 'utility', instanceId: 'utility-1', params: AUDIO_EFFECT_CONTRACTS.utility.createDefaultParams(),
  })

  await t.run((ctx) => ctx.db.insert('trackFreezes', {
    projectId, trackId: ids.trackId, freezeId: 'freeze-1', state: 'frozen', startedBy: owner, createdAt: 1,
    renderedBpm: 120,
    renderedWith: { runtime: 'browser', timeSignature: { numerator: 4, denominator: 4 }, sampleRate: 48_000, tail: { thresholdDbfs: -60, holdSec: 0.5, maximumSec: 10 } },
    segments: [{ id: 'seg-1', assetKey: 'freeze-asset-1', startSec: 0, durationSec: 40, sampleRate: 48_000, channelCount: 2 }],
    windows: [{ id: 'w1', segmentId: 'seg-1', contentOriginFileSec: 0, bodyEndFileSec: 10, tailEndFileSec: 12 }],
    clipWindows: [{ clipKey: String(ids.clipId), windowId: 'w1' }],
    lockedInputsFingerprint: 'locked', clipsFingerprintAtFreeze: 'clips',
  }))

  return { editor, ...ids }
}

test('frozen-surface edits dead-letter on the first attempt, the rest of the queue still publishes', async () => {
  const { editor, trackId, clipId } = await seed()
  const db = await openLocalProjectDb(projectId)
  const timestamp = Date.now()
  const calls: string[] = []

  const rows = [
    ['device', 'effects.removeAudioEffect', { targetType: 'track', trackId: String(trackId), effect: 'utility', instanceId: 'utility-1' }],
    ['clip-setting', 'clips.setGain', { clipId: String(clipId), gain: 0.5 }],
    ['mixer', 'tracks.setVolume', { trackId: String(trackId), volume: 0.3 }],
  ] as const

  for (const [order, [id, kind, payload]] of rows.entries()) {
    await db.put('syncState', {
      key: `shared-outbox:${id}`,
      value: { id, kind, projectId, userId: collaborator, payload, status: 'pending', attempts: 0, nextAttemptAt: timestamp, createdAt: timestamp + order, updatedAt: timestamp },
      updatedAt: timestamp,
    })
  }

  // The route's own mapping from a failed Convex mutation to an HTTP status, with a real Convex backend behind it.
  const restoreFetch = installFetch(async (...arguments_: Parameters<typeof globalThis.fetch>) => {
    const [, init] = arguments_
    const operation = parseSharedTimelineOperation(JSON.parse(init?.body?.toString() ?? 'null'))

    if (!operation) return new Response('invalid operation', { status: 400 })
    calls.push(operation.kind)

    try {
      // convex-test's client mirrors ConvexHttpClient at runtime but its generic query/mutation signatures are not assignable
      // to ConvexHttpClient's (checked: an adapter with the same generics fails on FunctionReference_future too).
      // @ts-expect-error
      return Response.json(await executeTimelineOperation({ convex: editor, projectId }, operation))
    } catch (error) {
      const failure = timelineOperationFailure(error)

      return Response.json({ error: failure.message }, { status: failure.status })
    }
  })

  try {
    expect(await flushSharedOutbox(projectId, collaborator)).toEqual({ pending: 0, failed: 2 })
  } finally {
    restoreFetch()
  }

  for (const id of ['device', 'clip-setting']) {
    expect((await db.get('syncState', `shared-outbox:${id}`))?.value).toMatchObject({ status: 'dead-letter', attempts: 1 })
  }

  expect((await db.get("syncState", "shared-outbox:device"))?.value).toMatchObject({ lastError: expect.stringMatching(/^Permanent failure: .*frozen/i) })
  expect(calls).toEqual(['effects.removeAudioEffect', 'clips.setGain', 'tracks.setVolume'])
})

test('an error that is not a typed refusal still maps to a retryable failure', () => {
  expect(timelineOperationFailure(new Error('network down'))).toEqual({ status: 500, message: 'Timeline operation failed' })
})
