import { expect, test } from 'bun:test'
import { convexTest } from 'convex-test'
import { buildClipCreatePayload, parseSharedTimelineOperation, toDefaultSampleAssetKey } from '@daw-browser/shared'
import { api } from '../convex/_generated/api'
import schema from '../convex/schema'
import { buildSharedClipCreateOperation } from '../src/lib/shared-timeline-operations-api'
import { executeTimelineOperation } from './timeline-operation-executor'

// The route parses the JSON body, then the executor runs the operation against a real Convex backend.
const modules = {
  '../convex/_generated/api.ts': () => import('../convex/_generated/api'),
  '../convex/clips.ts': () => import('../convex/clips'),
  '../convex/projects.ts': () => import('../convex/projects'),
  '../convex/timeline.ts': () => import('../convex/timeline'),
}

const owner = 'clip-create-owner'
const projectId = 'clip-create-project'

const seed = async () => {
  const t = convexTest(schema, modules)
  const asOwner = t.withIdentity({ subject: owner })
  await asOwner.mutation(api.projects.createOwnedRoom, { projectId })

  const trackId = await t.run(async (ctx) => {
    const id = await ctx.db.insert('tracks', { projectId, name: 'Audio', index: 0, kind: 'audio' })
    await ctx.db.insert('mixerChannels', { projectId, trackId: id, volume: 0.8, channelRole: 'track', sends: [] })
    await ctx.db.insert('ownerships', { projectId, ownerUserId: owner, trackId: id })

    return id
  })

  return { t, asOwner, trackId }
}

const dropOperation = (trackId: string, assetKey: string, sampleUrl: string) => {
  const built = buildSharedClipCreateOperation(buildClipCreatePayload({
    projectId,
    trackId,
    clip: {
      startSec: 0,
      duration: 4,
      name: 'Formidable Melodic Loop Piano Verse',
      sampleUrl,
      source: { durationSec: 4, sampleRate: 48_000, channelCount: 2 },
      sourceAssetKey: assetKey,
      sourceKind: 'url',
    },
  }))

  const operation = parseSharedTimelineOperation(JSON.parse(JSON.stringify(built)))

  if (!operation) throw new Error('Expected the clip create operation to parse')

  return operation
}

test('a built-in library sample dropped on a cloud track creates its clip', async () => {
  const { t, asOwner, trackId } = await seed()
  const assetKey = toDefaultSampleAssetKey('Formidable Melodic Loop Piano Verse.wav')
  const operation = dropOperation(String(trackId), assetKey, '/api/default-sample?key=Formidable%20Melodic%20Loop%20Piano%20Verse.wav')

  const clipId = await executeTimelineOperation({ projectId, convex: asOwner }, operation)

  const clips = await t.run((ctx) => ctx.db.query('clips').collect())
  expect(clipId).toBe(clips[0]?._id)
  expect(clips.map((clip) => clip.sourceAssetKey)).toEqual([assetKey])
  expect(clips.map((clip) => clip.sampleUrl)).toEqual(['/api/default-sample?key=Formidable%20Melodic%20Loop%20Piano%20Verse.wav'])
})

test('an asset that is neither a project asset nor a built-in sample is still refused', async () => {
  const { asOwner, trackId } = await seed()
  const operation = dropOperation(String(trackId), 'asset:unknown', '/api/samples/clip-create-project/asset%3Aunknown')

  await expect(executeTimelineOperation({ projectId, convex: asOwner }, operation)).rejects.toThrow()
})
