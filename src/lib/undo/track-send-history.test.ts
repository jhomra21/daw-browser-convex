import { expect, test } from 'bun:test'
import 'fake-indexeddb/auto'
import { convexTest } from 'convex-test'

import { convexApi, convexClient } from '~/lib/convex'
import { api } from '../../../convex/_generated/api'
import schema from '../../../convex/schema'
import { execRedo, execUndo } from './exec'
import type { Deps } from './exec'
import type { HistoryEntry } from './types'
import type { Track } from '@daw-browser/timeline-core/types'

// How undoing a send could fail on a cloud project
// - undo writes the entry's whole routing and erases a collaborator's later change to another send -> only-that-send
test('undoing and redoing a send writes only that send', async () => {
  const modules = {
    './_generated/api.ts': () => import('../../../convex/_generated/api'),
    './assets.ts': () => import('../../../convex/assets'),
    './resumableAssetUploads.ts': () => import('../../../convex/resumableAssetUploads'),
    './control.ts': () => import('../../../convex/control'),
    './projects.ts': () => import('../../../convex/projects'),
    './r2Deletes.ts': () => import('../../../convex/r2Deletes'),
    './tracks.ts': () => import('../../../convex/tracks'),
  }

  const projectId = `cloud-send-history-${crypto.randomUUID()}`
  const t = convexTest(schema, modules)
  const user = t.withIdentity({ subject: 'send-history-user' })
  await user.mutation(api.projects.createOwnedRoom, { projectId })
  const create = (name: string, index: number, channelRole?: 'return') => user.mutation(api.tracks.serverCreate, { projectId, name, index, channelRole })
  const source = await create('Source', 0)
  const returnA = await create('A', 1, 'return')
  const returnB = await create('B', 2, 'return')

  if (!source || !returnA || !returnB) throw new Error('Expected cloud tracks.')

  // The user set A to 0.9; a collaborator then set B to 0.7.
  await user.mutation(api.tracks.serverSetSendAmount, { trackId: source, targetId: returnA, amount: 0.9 })
  await user.mutation(api.tracks.serverSetSendAmount, { trackId: source, targetId: returnB, amount: 0.7 })

  const entry: HistoryEntry = {
    type: 'track-routing',
    projectId,
    data: {
      trackRef: source,
      from: { sends: [{ targetTrackRef: returnA, amount: 0.5 }, { targetTrackRef: returnB, amount: 0.25 }] },
      to: { sends: [{ targetTrackRef: returnA, amount: 0.9 }, { targetTrackRef: returnB, amount: 0.25 }] },
    },
  }

  const roles = { [source]: 'track', [returnA]: 'return', [returnB]: 'return' } as const

  const current: Track[] = [source, returnA, returnB].map((id) => ({
    id, historyRef: id, name: id, volume: 0.8, clips: [], channelRole: roles[id],
    sends: id === source ? [{ targetId: returnA, amount: 0.9 }, { targetId: returnB, amount: 0.7 }] : undefined,
  }))

  const client = Object.assign(Object.create(convexClient), { mutation: user.mutation.bind(user) })
  const noop = () => {}

  const deps: Deps = {
    convexClient: client,
    convexApi,
    getTracks: () => current,
    getHistoryEntries: () => [entry],
    projectId,
    userId: 'user',
    persistLocalMix: noop,
    grantTrackWrite: noop,
    grantClipWrite: noop,
    actions: {
      insertLocalTrack: noop, removeLocalTrack: noop, insertLocalClip: noop, replaceLocalClip: noop, removeLocalClips: noop,
      commitClipMoves: noop, commitClipTiming: noop, commitClipAudioWarp: noop, commitClipFades: noop, commitClipMidi: noop,
      rescheduleChangedClips: noop, cancelTrackVolumeWrite: noop, cancelTrackPanWrite: noop, cancelTrackRoutingWrite: noop,
      cancelTrackMixWrite: noop, applyTrackVolume: noop, applyTrackPan: noop, applyTrackMixState: noop,
      applyTrackRouting: noop, applyTrackPatch: noop, applyAutomationEnvelope: noop,
    },
  }

  const readSends = () => t.run(async (ctx) => {
    const id = ctx.db.normalizeId('tracks', source)

    if (!id) throw new Error('Expected the source track.')

    const channel = await ctx.db.query('mixerChannels').withIndex('by_track', (query) => query.eq('trackId', id)).first()

    return channel?.sends.map((send) => ({ targetId: String(send.targetId), amount: send.amount }))
  })

  await execUndo(entry, deps)
  expect(await readSends()).toEqual([{ targetId: returnA, amount: 0.5 }, { targetId: returnB, amount: 0.7 }])
  await execRedo(entry, deps)
  expect(await readSends()).toEqual([{ targetId: returnA, amount: 0.9 }, { targetId: returnB, amount: 0.7 }])
})
