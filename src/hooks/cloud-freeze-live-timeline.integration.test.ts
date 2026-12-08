// A cloud freeze starts as a rendering row and commits by rewriting that row. Failure caught: the open cloud project kept
// drawing the track unfrozen after the commit (no frozen state, a second Freeze accepted and then refused by the server).
import '~/test-support/offline-convex-client'
import '~/test-support/query-client-browser-mode'
import { expect, test } from 'bun:test'
import { convexTest } from 'convex-test'
import { createComponent, createMemo, flush } from 'solid-js'
import { QueryClient, QueryClientProvider } from '@tanstack/solid-query'
import { api } from '../../convex/_generated/api'
import schema from '../../convex/schema'
import { convexApi, useConvexQuery } from '~/lib/convex'
import { modules } from '~/lib/freeze/freeze-cloud-test-support'
import { resolveTimelineTracks } from '~/lib/resolve-timeline-tracks'
import { createFlushedRoot, mountElement } from '~/test-support/create-flushed-root'

const projectId = 'project-1'
const queryKey = ['convex', 'timeline-full-view-authed', projectId]

test('a cloud freeze that commits reaches the open timeline through the query layer', async () => {
  const t = convexTest(schema, modules)
  const owner = t.withIdentity({ subject: 'owner-1' })
  await owner.mutation(api.projects.createOwnedRoom, { projectId })

  const freezeRow = await t.run(async (ctx) => {
    const trackId = await ctx.db.insert('tracks', { projectId, name: 'Keys', index: 0, kind: 'audio' })
    await ctx.db.insert('mixerChannels', { projectId, trackId, volume: 0.8, channelRole: 'track', sends: [] })
    await ctx.db.insert('ownerships', { projectId, ownerUserId: 'owner-1', trackId })

    return { trackId, rowId: await ctx.db.insert('trackFreezes', { projectId, trackId, freezeId: 'freeze-1', state: 'rendering', startedBy: 'owner-1', createdAt: 1 }) }
  })

  const rendering = await owner.query(api.timeline.fullView, { projectId })

  await t.run(async (ctx) => {
    await ctx.db.patch(freezeRow.rowId, {
      state: 'frozen', renderedBpm: 120,
      renderedWith: { runtime: 'browser', timeSignature: { numerator: 4, denominator: 4 }, sampleRate: 48000, tail: { thresholdDbfs: -60, holdSec: 0.5, maximumSec: 8 } },
      segments: [{ id: 'segment-1', assetKey: 'asset-1', startSec: 0, durationSec: 4, sampleRate: 48000, channelCount: 2 }],
      windows: [{ id: 'window-1', segmentId: 'segment-1', contentOriginFileSec: 0, bodyEndFileSec: 2, tailEndFileSec: 3 }],
      clipWindows: [], lockedInputsFingerprint: 'locked', clipsFingerprintAtFreeze: 'clips',
    })
  })

  const frozen = await owner.query(api.timeline.fullView, { projectId })

  const client = new QueryClient()
  client.setQueryData(queryKey, rendering)

  const frozenTrackIds = createFlushedRoot(() => {
    const read = { frozenTrackIds: () => new Set<string>() }

    mountElement(() => createComponent(QueryClientProvider, {
      client,
      get children() {
        const fullView = useConvexQuery(convexApi.timeline.fullViewAuthed, () => ({ projectId }), () => ['timeline-full-view-authed', projectId])

        read.frozenTrackIds = createMemo(() => new Set(resolveTimelineTracks({
          projectId,
          server: { data: fullView.data, localSnapshot: null },
          client: {
            mix: { syncMix: true, writableTrackIds: new Set(), localByTrackId: {}, pendingSharedTrackVolumes: new Map(), pendingSharedTrackPans: new Map(), pendingSharedTrackRouting: new Map(), pendingSharedMixByTrackId: new Map() },
            tracks: { pendingEntriesById: new Map(), removedIds: new Set(), pendingLocksById: new Map(), historyRefsById: new Map(), namesByHistoryRef: new Map() },
            clips: { pendingCreatesById: new Map(), removedIds: new Set(), committedEditsById: new Map(), draftEditsById: new Map(), previewByTrackId: new Map(), historyRefsById: new Map() },
          },
          buffers: { getBuffer: () => undefined, getMediaStatus: () => undefined },
        }).filter((track) => track.freeze).map((track) => track.id)))

        return undefined
      },
    }))

    return () => read.frozenTrackIds()
  })

  flush()
  expect([...frozenTrackIds()]).toEqual([])

  client.setQueryData(queryKey, frozen)
  flush()
  expect([...frozenTrackIds()]).toEqual([String(freezeRow.trackId)])
}, 30_000)
