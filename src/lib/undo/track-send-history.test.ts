import { expect, test } from 'bun:test'
import 'fake-indexeddb/auto'
import { convexTest } from 'convex-test'

import { convexApi, convexClient } from '~/lib/convex'
import { api } from '../../../convex/_generated/api'
import schema from '../../../convex/schema'
import { execRedo, execUndo } from './exec'
import type { Deps } from './exec'
import type { HistoryEntry } from './types'
import type { Track, TrackRouting } from '@daw-browser/timeline-core/types'

// How undoing a send could fail on a cloud project
// - undo writes the entry's whole routing and erases a collaborator's later change to another send -> only-that-send
// - undo cancels the writes of the track's other sends                                          -> cancel-only-that-send
// - undo applies the historical routing locally over a collaborator's send                      -> apply-only-that-send
// - restoring a removed send loses its tap, or falls back to the whole routing                   -> tap-carried
// - undo after the return track was deleted writes the whole routing                             -> no-op
const modules = {
  './_generated/api.ts': () => import('../../../convex/_generated/api'),
  './assets.ts': () => import('../../../convex/assets'),
  './resumableAssetUploads.ts': () => import('../../../convex/resumableAssetUploads'),
  './control.ts': () => import('../../../convex/control'),
  './projects.ts': () => import('../../../convex/projects'),
  './r2Deletes.ts': () => import('../../../convex/r2Deletes'),
  './tracks.ts': () => import('../../../convex/tracks'),
}

type SendSnapshot = Array<{ targetTrackRef: string; amount: number; tap?: 'pre-fx' | 'pre-fader' | 'post-fader' }>

const open = async () => {
  const projectId = `cloud-send-history-${crypto.randomUUID()}`
  const t = convexTest(schema, modules)
  const user = t.withIdentity({ subject: 'send-history-user' })
  await user.mutation(api.projects.createOwnedRoom, { projectId })
  const create = (name: string, index: number, channelRole?: 'return') => user.mutation(api.tracks.serverCreate, { projectId, name, index, channelRole })
  const source = await create('Source', 0)
  const returnA = await create('A', 1, 'return')
  const returnB = await create('B', 2, 'return')

  if (!source || !returnA || !returnB) throw new Error('Expected cloud tracks.')

  const roles = new Map<string, 'track' | 'return'>([[source, 'track'], [returnA, 'return'], [returnB, 'return']])
  const client = Object.assign(Object.create(convexClient), { mutation: user.mutation.bind(user) })
  const noop = () => {}
  const cancelled: Array<[string, string | undefined]> = []
  const applied: Array<{ kind: string; value: unknown }> = []

  const readSends = () => t.run(async (ctx) => {
    const id = ctx.db.normalizeId('tracks', source)

    if (!id) throw new Error('Expected the source track.')

    const channel = await ctx.db.query('mixerChannels').withIndex('by_track', (query) => query.eq('trackId', id)).first()

    return channel?.sends.map((send) => ({ targetId: String(send.targetId), amount: send.amount, tap: send.tap }))
  })

  // `current` is what the client shows now; the entry's own sides are what history remembers.
  const run = async (
    entry: HistoryEntry,
    direction: 'undo' | 'redo',
    current: { sends: TrackRouting['sends']; tracks?: string[] },
  ) => {
    const present = current.tracks ?? [source, returnA, returnB]

    const tracks: Track[] = present.map((id) => ({
      id, historyRef: id, name: id, volume: 0.8, clips: [], channelRole: roles.get(id),
      sends: id === source ? current.sends : undefined,
    }))

    const deps: Deps = {
      convexClient: client,
      convexApi,
      getTracks: () => tracks,
      getHistoryEntries: () => [entry],
      projectId,
      userId: 'user',
      persistLocalMix: noop,
      grantTrackWrite: noop,
      grantClipWrite: noop,
      actions: {
        insertLocalTrack: noop, removeLocalTrack: noop, insertLocalClip: noop, replaceLocalClip: noop, removeLocalClips: noop,
        commitClipMoves: noop, commitClipTiming: noop, commitClipAudioWarp: noop, commitClipFades: noop, commitClipMidi: noop,
        rescheduleChangedClips: noop, cancelTrackVolumeWrite: noop, cancelTrackPanWrite: noop,
        cancelTrackRoutingWrite: (trackId, targetId) => { cancelled.push([trackId, targetId]) },
        cancelTrackMixWrite: noop, applyTrackVolume: noop, applyTrackPan: noop, applyTrackMixState: noop,
        applyTrackRouting: (_trackId, routing) => { applied.push({ kind: 'routing', value: routing }) },
        applyTrackSend: (_trackId, send) => { applied.push({ kind: 'send', value: send }) },
        applyTrackPatch: noop, applyAutomationEnvelope: noop,
      },
    }

    await (direction === 'undo' ? execUndo : execRedo)(entry, deps)
  }

  const entryOf = (from: SendSnapshot, to: SendSnapshot): HistoryEntry => ({
    type: 'track-routing', projectId, data: { trackRef: source, from: { sends: from }, to: { sends: to } },
  })

  return { t, user, source, returnA, returnB, readSends, run, entryOf, cancelled, applied }
}

test('undoing and redoing a send writes only that send', async () => {
  const world = await open()
  const { source, returnA, returnB } = world

  // The user set A to 0.9; a collaborator then set B to 0.7.
  await world.user.mutation(api.tracks.serverSetSendAmount, { trackId: source, targetId: returnA, amount: 0.9 })
  await world.user.mutation(api.tracks.serverSetSendAmount, { trackId: source, targetId: returnB, amount: 0.7 })

  const entry = world.entryOf(
    [{ targetTrackRef: returnA, amount: 0.5 }, { targetTrackRef: returnB, amount: 0.25 }],
    [{ targetTrackRef: returnA, amount: 0.9 }, { targetTrackRef: returnB, amount: 0.25 }],
  )

  const now = [{ targetId: returnA, amount: 0.9 }, { targetId: returnB, amount: 0.7 }]

  await world.run(entry, 'undo', { sends: now })
  expect(await world.readSends()).toEqual([{ targetId: returnA, amount: 0.5, tap: undefined }, { targetId: returnB, amount: 0.7, tap: undefined }])
  await world.run(entry, 'redo', { sends: now })
  expect(await world.readSends()).toEqual([{ targetId: returnA, amount: 0.9, tap: undefined }, { targetId: returnB, amount: 0.7, tap: undefined }])
})

test('undoing a send cancels only that send write and applies only that send', async () => {
  const world = await open()
  const { source, returnA, returnB } = world

  await world.user.mutation(api.tracks.serverSetSendAmount, { trackId: source, targetId: returnA, amount: 0.9 })
  await world.user.mutation(api.tracks.serverSetSendAmount, { trackId: source, targetId: returnB, amount: 0.7 })

  const entry = world.entryOf(
    [{ targetTrackRef: returnA, amount: 0.5 }, { targetTrackRef: returnB, amount: 0.25 }],
    [{ targetTrackRef: returnA, amount: 0.9 }, { targetTrackRef: returnB, amount: 0.25 }],
  )

  await world.run(entry, 'undo', { sends: [{ targetId: returnA, amount: 0.9 }, { targetId: returnB, amount: 0.7 }] })
  expect(world.cancelled).toEqual([[source, returnA]])
  expect(world.applied).toEqual([{ kind: 'send', value: { targetId: returnA, amount: 0.5, tap: 'post-fader' } }])
})

test('undoing the removal of a pre-fx send restores it with its tap and leaves the collaborator send', async () => {
  const world = await open()
  const { source, returnA, returnB } = world

  await world.user.mutation(api.tracks.serverSetSendAmount, { trackId: source, targetId: returnB, amount: 0.7 })

  const entry = world.entryOf(
    [{ targetTrackRef: returnA, amount: 0.5, tap: 'pre-fx' }, { targetTrackRef: returnB, amount: 0.25 }],
    [{ targetTrackRef: returnB, amount: 0.25 }],
  )

  await world.run(entry, 'undo', { sends: [{ targetId: returnB, amount: 0.7 }] })
  expect(await world.readSends()).toEqual([{ targetId: returnA, amount: 0.5, tap: 'pre-fx' }, { targetId: returnB, amount: 0.7, tap: undefined }])
  expect(world.applied).toEqual([{ kind: 'send', value: { targetId: returnA, amount: 0.5, tap: 'pre-fx' } }])
})

test('undoing a send of a deleted return track changes nothing', async () => {
  const world = await open()
  const { source, returnA, returnB } = world

  await world.user.mutation(api.tracks.serverSetSendAmount, { trackId: source, targetId: returnB, amount: 0.7 })

  const entry = world.entryOf(
    [{ targetTrackRef: returnA, amount: 0.5 }, { targetTrackRef: returnB, amount: 0.25 }],
    [{ targetTrackRef: returnB, amount: 0.25 }],
  )

  await world.run(entry, 'undo', { sends: [{ targetId: returnB, amount: 0.7 }], tracks: [source, returnB] })
  expect(await world.readSends()).toEqual([{ targetId: returnB, amount: 0.7, tap: undefined }])
  expect(world.applied).toEqual([])
})
