import { expect, test } from 'bun:test'
import 'fake-indexeddb/auto'

import { convexApi, convexClient } from '~/lib/convex'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'
import { installFetch } from '~/test-support/install-fetch'
import { createFlushedRoot as createRoot } from '~/test-support/create-flushed-root'
import { flushChain } from '~/test-support/create-flushed-root'
import type { Track } from '@daw-browser/timeline-core/types'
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
): Deps => ({
  convexClient,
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

test('undoes and redoes track pan for local and cloud projects', async () => {
  for (const scope of ['local', 'shared'] as const) {
    const currentProjectId = scope === 'local' ? 'project:track-pan-history-local' : projectId
    const repository = scope === 'local' ? createLocalTimelineRepository(currentProjectId) : undefined

    if (repository) {
      await repository.createTrack({ id: 'track-1' })
      await repository.updateTrack({ trackId: 'track-1', pan: 0.75 })
    }

    const entry: HistoryEntry = {
      type: 'track-pan',
      projectId: currentProjectId,
      data: { trackRef: 'track-1', scope, from: -0.5, to: 0.75 },
    }
    let tracks = [panTrack(0.75)]
    const applied: number[] = []
    const calls: unknown[] = []
    const restoreFetch = installFetch(async (_url, init) => {
      calls.push(JSON.parse(String(init?.body)))

      return new Response(JSON.stringify({ status: 'applied' }))
    })

    try {
      const deps = dependencies(entry, () => tracks, (_trackId, pan) => {
        applied.push(pan)
        tracks = tracks.map((track) => ({ ...track, pan }))
      })
      await execUndo(entry, deps)

      if (repository) expect((await repository.loadSnapshot()).tracks[0]?.pan).toBe(-0.5)
      expect(tracks[0]?.pan).toBe(-0.5)

      await execRedo(entry, deps)

      if (repository) expect((await repository.loadSnapshot()).tracks[0]?.pan).toBe(0.75)
      expect(tracks[0]?.pan).toBe(0.75)
      expect(applied).toEqual([-0.5, 0.75])

      if (scope === 'shared') {
        expect(calls).toHaveLength(2)
      } else {
        expect(calls).toHaveLength(0)
      }
    } finally {
      restoreFetch()
    }
  }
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

test('records one track-pan history entry for a drag gesture', () => {
  const history: HistoryEntry[] = []

  const dispose = createRoot(() => {
    const controller = useTimelineMixerController({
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

    controller.applyTrackPan('track-1', 0.3)
    controller.applyTrackPan('track-1', -0.1)
    controller.applyTrackPan('track-1', -0.4)
    flushChain()
    expect(history).toHaveLength(0)
    expect(controller.pendingSharedTrackPans().get('track-1')).toBe(-0.4)

    controller.setTrackPan('track-1', -0.4)
    flushChain()
    expect(history).toHaveLength(1)
    expect(history[0]).toMatchObject({
      type: 'track-pan',
      data: { trackRef: 'track-1', scope: 'shared', from: 0.2, to: -0.4 },
    })

  })
  dispose()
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
