import { expect, test } from 'bun:test'
import 'fake-indexeddb/auto'
import { convexTest } from 'convex-test'

import { convexApi, convexClient } from '~/lib/convex'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'
import { installFetch } from '~/test-support/install-fetch'
import { installHermeticWindow } from '~/lib/test/hermetic-browser-environment'
import { createFlushedRoot as createRoot, flushChain } from '~/test-support/create-flushed-root'
import type { Track } from '@daw-browser/timeline-core/types'
import { api } from '../../../convex/_generated/api'
import schema from '../../../convex/schema'
import { useTimelineMixerController } from '~/hooks/useTimelineMixerController'
import { AUDIO_EFFECT_PARAMS_VERSION } from '@daw-browser/shared'
import { normalizePersistedHistory } from './persisted-history'
import { buildTrackDeleteHistoryEntry } from './builders'
import { execRedo, execUndo } from './exec'
import type { Deps } from './exec'
import type { HistoryEntry } from './types'

const projectId = 'cloud:history-track-pan'

const panTrack = (pan: number): Track => ({
  id: 'track-1',
  historyRef: 'track-1',
  name: 'Track 1',
  volume: 0.8,
  pan,
  clips: [],
})

const dependencies = (
  entry: HistoryEntry,
  tracks: () => Track[],
  applyTrackPan: (trackId: Track['id'], pan: number, scope?: 'local' | 'shared') => void,
  client = convexClient,
): Deps => ({
  convexClient: client,
  convexApi,
  getTracks: tracks,
  getHistoryEntries: () => [entry],
  projectId: entry.projectId,
  userId: 'user',
  persistLocalMix: () => {},
  grantTrackWrite: () => {},
  grantClipWrite: () => {},
  actions: {
    insertLocalTrack: () => {},
    removeLocalTrack: () => {},
    insertLocalClip: () => {},
    replaceLocalClip: () => {},
    removeLocalClips: () => {},
    commitClipMoves: () => {},
    commitClipTiming: () => {},
    commitClipAudioWarp: () => {},
    commitClipFades: () => {},
    commitClipMidi: () => {},
    rescheduleChangedClips: () => {},
    cancelTrackVolumeWrite: () => {},
    cancelTrackPanWrite: () => {},
    cancelTrackRoutingWrite: () => {},
    cancelTrackMixWrite: () => {},
    applyTrackVolume: () => {},
    applyTrackPan,
    applyTrackMixState: () => {},
    applyTrackRouting: () => {},
    applyTrackPatch: () => {},
    applyAutomationEnvelope: () => {},
  },
})

test('undoes and redoes track pan in a local project', async () => {
  const projectId = 'project:track-pan-history-local'
  const repository = createLocalTimelineRepository(projectId)
  await repository.createTrack({ id: 'track-1' })
  await repository.updateTrack({ trackId: 'track-1', pan: 0.75 })

  const entry: HistoryEntry = {
    type: 'track-pan',
    projectId,
    data: { trackRef: 'track-1', scope: 'shared', from: -0.5, to: 0.75 },
  }

  let tracks = [panTrack(0.75)]
  const applied: number[] = []

  const deps = dependencies(entry, () => tracks, (_trackId, pan) => {
    applied.push(pan)
    tracks = tracks.map((track) => ({ ...track, pan }))
  })

  await execUndo(entry, deps)
  expect((await repository.loadSnapshot()).tracks[0]?.pan).toBe(-0.5)
  expect(tracks[0]?.pan).toBe(-0.5)

  await execRedo(entry, deps)
  expect((await repository.loadSnapshot()).tracks[0]?.pan).toBe(0.75)
  expect(tracks[0]?.pan).toBe(0.75)
  expect(applied).toEqual([-0.5, 0.75])
})

test('cloud undo and redo persist track pan through Convex', async () => {
  const modules = {
    './_generated/api.ts': () => import('../../../convex/_generated/api'),
    './assets.ts': () => import('../../../convex/assets'),
    './resumableAssetUploads.ts': () => import('../../../convex/resumableAssetUploads'),
    './control.ts': () => import('../../../convex/control'),
    './projects.ts': () => import('../../../convex/projects'),
    './r2Deletes.ts': () => import('../../../convex/r2Deletes'),
    './tracks.ts': () => import('../../../convex/tracks'),
  }

  const cloudProjectId = `cloud-track-pan-${crypto.randomUUID()}`
  const t = convexTest(schema, modules)
  const user = t.withIdentity({ subject: 'track-pan-user' })
  await user.mutation(api.projects.createOwnedRoom, { projectId: cloudProjectId })

  const created = await user.mutation(api.tracks.serverCreate, {
    projectId: cloudProjectId,
    name: 'Track',
    index: 0,
  })

  const trackId = created

  if (!trackId) throw new Error('Expected cloud track creation to return its track ID.')

  await user.mutation(api.tracks.serverSetPan, { trackId, pan: 0.75 })

  const client = Object.assign(Object.create(convexClient), {
    mutation: user.mutation.bind(user),
  })

  const entry: HistoryEntry = {
    type: 'track-pan',
    projectId: cloudProjectId,
    data: { trackRef: trackId, scope: 'shared', from: -0.5, to: 0.75 },
  }

  const tracks = [{ ...panTrack(0.75), id: trackId, historyRef: trackId }]
  const applied: number[] = []

  const deps = dependencies(entry, () => tracks, (_trackId, pan) => {
    applied.push(pan)
    const track = tracks[0]

    if (track) track.pan = pan
  }, client)

  const readPan = async () => t.run(async (ctx) => {
    const normalizedTrackId = ctx.db.normalizeId('tracks', trackId)

    if (!normalizedTrackId) throw new Error('Expected cloud track ID to resolve.')

    const channel = await ctx.db.query('mixerChannels')
      .withIndex('by_track', (query) => query.eq('trackId', normalizedTrackId))
      .first()

    return channel?.pan
  })

  await execUndo(entry, deps)
  expect(await readPan()).toBe(-0.5)
  await execRedo(entry, deps)
  expect(await readPan()).toBe(0.75)
  expect(applied).toEqual([-0.5, 0.75])
})

test('keeps old persisted history readable and rejects unknown entry kinds', () => {
  const oldHistory = {
    version: 2,
    effectParamsVersions: AUDIO_EFFECT_PARAMS_VERSION,
    undo: [{ type: 'track-volume', projectId, data: { trackRef: 'track-1', scope: 'local', from: 0.5, to: 0.8 } }],
    redo: [{ type: 'old-track-pan', projectId, data: { trackRef: 'track-1', from: 0, to: 1 } }],
  }

  expect(normalizePersistedHistory(oldHistory)).toEqual({
    undo: [{ type: 'track-volume', projectId, data: { trackRef: 'track-1', scope: 'local', from: 0.5, to: 0.8 } }],
    redo: [],
  })
})

test('persists drag previews in a batch and records one history entry per gesture', async () => {
  const history: HistoryEntry[] = []
  const projectId = 'project:track-pan-gesture'
  const repository = createLocalTimelineRepository(projectId)
  await repository.createTrack({ id: 'track-1' })
  await repository.updateTrack({ trackId: 'track-1', pan: 0.2 })
  const restoreWindow = installHermeticWindow({ clearTimeout, setTimeout })
  let dispose: () => void = () => undefined
  let controller: ReturnType<typeof useTimelineMixerController> | undefined

  try {
    createRoot((cleanup) => {
      dispose = cleanup
      controller = useTimelineMixerController({
      projectId: () => projectId,
      userId: () => 'user',
      syncMix: () => false,
      tracks: () => [panTrack(0.2)],
      localMix: { byTrackId: () => ({}), apply: () => {}, persist: () => {} },
      optimisticTrackIds: () => new Set(),
      canWriteTrack: () => true,
      pushHistory: (entry) => history.push(entry),
      serverTrackState: () => null,
    })
    })

    if (!controller) throw new Error('Expected mixer controller initialization.')
    flushChain()
    controller.applyTrackPan('track-1', 0.3)
    controller.applyTrackPan('track-1', -0.1)
    controller.applyTrackPan('track-1', -0.4)
    flushChain()
    expect(history).toHaveLength(0)
    expect(controller.pendingSharedTrackPans().get('track-1')).toBe(-0.4)
    controller.setTrackPan('track-1', -0.4)
    await Bun.sleep(200)
    expect((await repository.loadSnapshot()).tracks[0]?.pan).toBe(-0.4)
    expect(history).toHaveLength(1)
    expect(history[0]).toMatchObject({
      type: 'track-pan',
      data: { trackRef: 'track-1', scope: 'shared', from: 0.2, to: -0.4 },
    })

    controller.applyTrackPan('track-1', -0.2)
    controller.setTrackPan('track-1', -0.2)
    await Bun.sleep(200)
    expect((await repository.loadSnapshot()).tracks[0]?.pan).toBe(-0.2)
    expect(history).toHaveLength(2)
    expect(history[1]).toMatchObject({
      type: 'track-pan',
      data: { trackRef: 'track-1', scope: 'shared', from: -0.4, to: -0.2 },
    })
  } finally {
    dispose()
    restoreWindow()
  }
})

test('undoing track deletion restores the saved pan value', async () => {
  const deletedProjectId = 'project:track-pan-delete'
  const repository = createLocalTimelineRepository(deletedProjectId)
  await repository.createTrack({ id: 'track-1' })
  await repository.updateTrack({ trackId: 'track-1', pan: -0.6 })
  await repository.deleteTrack('track-1')
  const deletedTrack = panTrack(-0.6)

  const entry = buildTrackDeleteHistoryEntry({
    projectId: deletedProjectId,
    track: deletedTrack,
    tracks: [deletedTrack],
  })

  const restored: Track[] = []
  const deps = dependencies(entry, () => [], () => {})

  const actions = {
    ...deps.actions,
    insertLocalTrack: (track: Track) => restored.push(track),
  }

  const deleteDeps: Deps = { ...deps, actions }
  const restoreFetch = installFetch(async () => new Response(JSON.stringify({ status: 'applied' })))

  try {
    await execUndo(entry, deleteDeps)
  } finally {
    restoreFetch()
  }

  expect(restored[0]?.pan).toBe(-0.6)
  expect((await repository.loadSnapshot()).tracks[0]?.pan).toBe(-0.6)
})
