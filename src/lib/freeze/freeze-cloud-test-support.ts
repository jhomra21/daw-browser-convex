import { expect } from 'bun:test'
import { convexTest } from 'convex-test'
import { createAudioEffectInstanceId } from '@daw-browser/shared'
import { api } from '../../../convex/_generated/api'
import schema from '../../../convex/schema'
import { readTrackFreezeFingerprints } from '../../../convex/trackFreezeFingerprints'
import { convexApi, convexClient } from '~/lib/convex'
import { readLocalAssetBytes } from '~/lib/local-assets'
import { setLocalEffect, setLocalEffectInstance } from '~/lib/local-effects'
import { createLocalProject } from '~/lib/local-project-db'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'
import type { RuntimeTrack } from '~/lib/timeline-runtime-types'
import type { Deps } from '~/lib/undo/exec'
import type { HistoryEntry } from '~/lib/undo/types'
import { chord, createFreezeRenderHarness, keysReverb, keysSynth, TEST_BPM } from '~/test-support/freeze-render-harness'
import { convexTrackFreezes } from './convex-track-freezes'
import { createFreezeController } from './freeze-controller'
import { createOpfsFreezeSpool } from './freeze-output-targets'
import { listLocalTrackFreezes } from './local-track-freeze-store'
import { projectTrackFreezes } from './project-track-freezes'

// The shared world of the Flatten and delete-undo end-to-end tests: a real local freeze render, played again from Convex rows.
const noop = () => {}

export const depsFor = (projectId: string, tracks: RuntimeTrack[]): Deps => ({
  convexClient,
  convexApi,
  getTracks: () => tracks,
  getHistoryEntries: () => [],
  projectId,
  userId: 'user',
  persistLocalMix: noop,
  grantTrackWrite: noop,
  grantClipWrite: noop,
  actions: {
    insertLocalTrack: noop, removeLocalTrack: noop, insertLocalClip: noop, replaceLocalClip: noop, removeLocalClips: noop,
    commitClipMoves: noop, commitClipTiming: noop, commitClipAudioWarp: noop, commitClipFades: noop, commitClipMidi: noop,
    rescheduleChangedClips: noop, cancelTrackVolumeWrite: noop, cancelTrackRoutingWrite: noop, cancelTrackMixWrite: noop,
    applyTrackVolume: noop, applyTrackMixState: noop, applyTrackRouting: noop, applyTrackPatch: noop, applyAutomationEnvelope: noop,
  },
})

export const freezeKeys = async () => {
  const project = await createLocalProject(`Flatten e2e ${crypto.randomUUID()}`)
  const projectId = project.id
  const repository = createLocalTimelineRepository(projectId)
  const aux = await repository.createTrack({ kind: 'audio', name: 'Aux', channelRole: 'return' })
  const keys = await repository.createTrack({ kind: 'instrument', name: 'Keys', sends: [{ targetId: aux.id, amount: 0.5 }] })
  const midi = { wave: 'sine' as const, notes: chord }
  const first = await repository.createClip({ trackId: keys.id, startSec: 1, duration: 1, name: 'A', midi })
  const second = await repository.createClip({ trackId: keys.id, startSec: 30, duration: 1, name: 'B', midi })

  await setLocalEffect(projectId, keys.id, 'instrument', { kind: 'synth', instanceId: `synth:${keys.id}`, params: keysSynth() })
  await setLocalEffectInstance(projectId, keys.id, 'reverb', keysReverb(), { instanceId: createAudioEffectInstanceId() })

  let tracks: RuntimeTrack[] = []
  let bpm = TEST_BPM

  const refresh = async () => {
    const snapshot = await repository.loadSnapshot()

    tracks = projectTrackFreezes(snapshot.tracks.map((row): RuntimeTrack => ({
      ...row,
      clips: snapshot.clips.filter((clip) => clip.trackId === row.id).map((clip) => ({ ...clip, buffer: null })),
    })), snapshot.freezes ?? [])

    return tracks
  }

  await refresh()

  const harness = createFreezeRenderHarness({
    projectId,
    getTracks: () => tracks,
    getBpm: () => bpm,
    readAssetFile: async (assetKey) => {
      const result = await readLocalAssetBytes(projectId, assetKey)

      return result.status === 'ready' ? result.file : undefined
    },
  })

  const history: HistoryEntry[] = []
  const spool = createOpfsFreezeSpool()

  const controller = createFreezeController({
    projectId,
    project: { kind: 'local' },
    runtime: 'browser',
    exportService: harness.service,
    readTrack: async (trackId) => (await refresh()).find((track) => track.id === trackId),
    getSidechainRoutes: () => [],
    getBpm: () => TEST_BPM,
    listExternalProcessorTargetIds: async () => new Set<string>(),
    spool,
    pushHistory: (entry) => history.push(entry),
  })

  expect((await controller.freeze(keys.id)).type).toBe('frozen')
  history.length = 0

  const exportAt = async (atBpm: number) => {
    bpm = atBpm
    await refresh()

    return harness.exportProject(spool)
  }

  return { projectId, repository, keys, first, second, refresh, history, exportAt, controller }
}

export const modules = {
  './_generated/api.ts': () => import('../../../convex/_generated/api'),
  './assets.ts': () => import('../../../convex/assets'),
  './automation.ts': () => import('../../../convex/automation'),
  './clips.ts': () => import('../../../convex/clips'),
  './control.ts': () => import('../../../convex/control'),
  './effects.ts': () => import('../../../convex/effects'),
  './projects.ts': () => import('../../../convex/projects'),
  './r2Deletes.ts': () => import('../../../convex/r2Deletes'),
  './timeline.ts': () => import('../../../convex/timeline'),
  './trackFreezes.ts': () => import('../../../convex/trackFreezes'),
  './tracks.ts': () => import('../../../convex/tracks'),
}

export const seedCloudFrozenProject = async (local: Awaited<ReturnType<typeof freezeKeys>>, projectId: string) => {
  const [localFreeze] = await listLocalTrackFreezes(local.projectId)

  if (!localFreeze) throw new Error('The local freeze is missing.')

  const t = convexTest(schema, modules)
  const user = t.withIdentity({ subject: 'owner-1' })
  await user.mutation(api.projects.createOwnedRoom, { projectId })

  const localSnapshot = await local.repository.loadSnapshot()
  const localClips = localSnapshot.clips.filter((clip) => clip.trackId === local.keys.id)
  const render = localFreeze.renderedWith

  const keys = await t.run(async (ctx) => {
    for (const segment of localFreeze.segments) {
      await ctx.db.insert('samples', {
        projectId, assetKey: segment.assetKey, sourceKind: 'freeze', name: `${segment.assetKey}.wav`, mimeType: 'audio/wav', sizeBytes: 1, contentSha256: 'a'.repeat(64),
        r2Key: `asset-namespaces/test/${segment.assetKey}`, duration: segment.durationSec, sampleRate: segment.sampleRate, channelCount: segment.channelCount, ownerUserId: 'owner-1', createdAt: 1, updatedAt: 1,
      })
    }

    const trackId = await ctx.db.insert('tracks', { projectId, name: 'Keys', index: 0, kind: 'instrument' })
    await ctx.db.insert('mixerChannels', { projectId, trackId, volume: 0.8, channelRole: 'track', sends: [] })
    await ctx.db.insert('ownerships', { projectId, ownerUserId: 'owner-1', trackId })

    for (const clip of localClips) {
      const clipId = await ctx.db.insert('clips', { projectId, trackId, historyRef: clip.historyRef, startSec: clip.startSec, duration: clip.duration, name: clip.name, color: clip.color, midi: clip.midi })
      await ctx.db.insert('ownerships', { projectId, ownerUserId: 'owner-1', clipId })
    }

    return trackId
  })

  const fingerprints = await t.run(async (ctx) => {
    const track = await ctx.db.get(keys)

    if (!track) throw new Error('Keys is missing.')
    const { lockedInputsFingerprint, clipsFingerprint } = await readTrackFreezeFingerprints(ctx, track, { sampleRate: render.sampleRate, tail: render.tail })

    return { lockedInputsFingerprint, clipsFingerprint }
  })

  await t.run(async (ctx) => {
    await ctx.db.insert('trackFreezes', {
      projectId, trackId: keys, freezeId: localFreeze.id, state: 'frozen', startedBy: 'owner-1', createdAt: 1, renderedBpm: localFreeze.renderedBpm, renderedWith: render,
      segments: localFreeze.segments, windows: localFreeze.windows,
      clipWindows: Object.entries(localFreeze.clipWindowIds).map(([clipKey, windowId]) => ({ clipKey, windowId })),
      lockedInputsFingerprint: fingerprints.lockedInputsFingerprint, clipsFingerprintAtFreeze: fingerprints.clipsFingerprint,
    })
  })

  return { projectId, t, user, keys, localClips, localFreeze }
}

type CloudWorld = Pick<Awaited<ReturnType<typeof seedCloudFrozenProject>>, 't'>['t']

// The cloud project as the client reads it: Convex rows projected onto runtime tracks, a committed freeze playing as audio.
export const createCloudExporter = (localProjectId: string, projectId: string, t: CloudWorld) => {
  let bpm = TEST_BPM

  const readTracks = async (): Promise<RuntimeTrack[]> => {
    const rows = await t.run(async (ctx) => ({
      tracks: await ctx.db.query('tracks').collect(),
      clips: await ctx.db.query('clips').collect(),
      freezes: await ctx.db.query('trackFreezes').collect(),
    }))

    return projectTrackFreezes(rows.tracks.map((track): RuntimeTrack => ({
      id: String(track._id), historyRef: track.historyRef, name: track.name, volume: 0.8, kind: track.kind === 'instrument' ? 'instrument' : 'audio', channelRole: 'track', sends: [],
      clips: rows.clips.filter((clip) => clip.trackId === track._id).map((clip) => ({
        id: String(clip._id), historyRef: clip.historyRef, name: clip.name ?? '', color: clip.color ?? '', startSec: clip.startSec, duration: clip.duration, leftPadSec: clip.leftPadSec, bufferOffsetSec: clip.bufferOffsetSec,
        sourceAssetKey: clip.sourceAssetKey, sourceDurationSec: clip.sourceDurationSec, sourceSampleRate: clip.sourceSampleRate, sourceChannelCount: clip.sourceChannelCount,
        audioWarp: clip.audioWarp, fades: clip.fades, midi: clip.midi, buffer: null,
      })),
    })), convexTrackFreezes(rows.freezes))
  }

  let tracks: RuntimeTrack[] = []

  const harness = createFreezeRenderHarness({
    projectId,
    getTracks: () => tracks,
    getBpm: () => bpm,
    readAssetFile: async (assetKey) => {
      const result = await readLocalAssetBytes(localProjectId, assetKey)

      return result.status === 'ready' ? result.file : undefined
    },
  })

  const spool = createOpfsFreezeSpool()

  const exportAt = async (atBpm: number) => {
    bpm = atBpm
    tracks = await readTracks()

    return harness.exportProject(spool)
  }

  return { readTracks, exportAt }
}
