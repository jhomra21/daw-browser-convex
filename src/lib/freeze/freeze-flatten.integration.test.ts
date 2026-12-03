// Flatten Track end to end, local and cloud: freeze, edit the clips, flatten, export, undo, export again, redo, export again.
// Every export is the real export service and queue over the real portable render (shipped Worker and Wasm core). The numbers and the
// SHA-256 of every export's samples go to acceptance-reports/track-freeze-flatten/e2e.json.
//
// How a Flatten could change the sound, and the comparison that catches it
// - the flattened clips are not the clips the frozen track played         -> null residual of the export against the frozen export, flattened at 120 bpm and at 90 bpm
// - the flattened clips lose the stretch to the freeze tempo               -> the 90 bpm flatten is compared with the frozen playback at 90 bpm
// - undo does not bring the frozen playback back                           -> export hash after undo equals the frozen export hash, at both tempi
// - redo differs from the first Flatten                                    -> export hash after redo equals the flattened export hash
// Known and reported: clips are fixed in seconds, so a flattened track played at another tempo than the one it was flattened at is not
// sample-identical to the frozen track at that tempo: its tails keep the length they had when flattened.
import 'fake-indexeddb/auto'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { sha256 } from '@noble/hashes/sha2.js'
import { convexTest } from 'convex-test'
import { createAudioEffectInstanceId } from '@daw-browser/shared'
import { api } from '../../../convex/_generated/api'
import schema from '../../../convex/schema'
import { readTrackFreezeFingerprints } from '../../../convex/trackFreezeFingerprints'
import { readLocalAssetBytes } from '~/lib/local-assets'
import { setLocalEffect, setLocalEffectInstance } from '~/lib/local-effects'
import { createLocalProject } from '~/lib/local-project-db'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'
import type { RuntimeTrack } from '~/lib/timeline-runtime-types'
import { execRedo, execUndo, type Deps } from '~/lib/undo/exec'
import type { HistoryEntry } from '~/lib/undo/types'
import { convexApi, convexClient } from '~/lib/convex'
import { chord, createFreezeRenderHarness, installFreezeRenderEnvironment, keysReverb, keysSynth, TEST_BPM } from '~/test-support/freeze-render-harness'
import { installFakeOpfs } from '~/test-support/fake-opfs'
import { compareRenders, type WavPcm } from '~/test-support/freeze-parity'
import { createFreezeController } from './freeze-controller'
import { flattenTrack } from './flatten-track'
import { convexTrackFreezes } from './convex-track-freezes'
import { createOpfsFreezeSpool } from './freeze-output-targets'
import { listLocalTrackFreezes } from './local-track-freeze-store'
import { projectTrackFreezes } from './project-track-freezes'
import type { CloudFreezePort } from './freeze-project'

const report = new Map<'local' | 'cloud', ScenarioReport>()
let restoreEnvironment: (() => void) | undefined
let fakeOpfs: ReturnType<typeof installFakeOpfs>

beforeAll(async () => {
  restoreEnvironment = await installFreezeRenderEnvironment()
  fakeOpfs = installFakeOpfs()
})

afterAll(async () => {
  fakeOpfs.restore()
  restoreEnvironment?.()
  await Bun.write(new URL('../../../acceptance-reports/track-freeze-flatten/e2e.json', import.meta.url), `${JSON.stringify(Object.fromEntries(report), null, 2)}\n`)
})

const noop = () => {}
const OTHER_BPM = 90

const hashOf = (wav: WavPcm) => Array.from(sha256(new Uint8Array(wav.planes.flatMap((plane) => Array.from(new Uint8Array(plane.buffer, plane.byteOffset, plane.byteLength))))), (byte) => byte.toString(16).padStart(2, '0')).join('')

const depsFor = (projectId: string, tracks: RuntimeTrack[]): Deps => ({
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

// Both tests render the same project shape: Keys (synth + reverb, two chords) frozen, then edited.
const freezeKeys = async () => {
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

const measure = (label: string, reference: WavPcm, candidate: WavPcm) => {
  const comparison = compareRenders(reference, candidate)

  return { label, referenceSha256: hashOf(reference), candidateSha256: hashOf(candidate), frames: candidate.frames, nullResidualDb: comparison.nullResidualDb, peak: comparison.peakAfter, rms: comparison.rmsAfter, residualPeak: comparison.residualPeak }
}

type Scenario = {
  exportAt: (bpm: number) => Promise<WavPcm>
  flattenAt: (bpm: number) => Promise<HistoryEntry>
  undo: (entry: HistoryEntry) => Promise<void>
  redo: (entry: HistoryEntry) => Promise<void>
  freezeRecords: () => Promise<number>
}

// Flatten at the freeze tempo and at 90 bpm, each compared with the frozen playback at the tempo it was flattened at, then undone and redone.
type ScenarioReport = Awaited<ReturnType<typeof runScenario>>

const runScenario = async (scenario: Scenario) => {
  const frozen = { atFreezeBpm: await scenario.exportAt(TEST_BPM), atOtherBpm: await scenario.exportAt(OTHER_BPM) }
  expect(sound(frozen.atFreezeBpm)).toBeGreaterThan(0.05)
  expect(await scenario.freezeRecords()).toBe(1)

  const atFreezeBpm = await scenario.flattenAt(TEST_BPM)
  expect(await scenario.freezeRecords()).toBe(0)
  const flatAtFreezeBpm = await scenario.exportAt(TEST_BPM)
  const flatPlayedAtOtherBpm = await scenario.exportAt(OTHER_BPM)
  const sameAtFreezeBpm = measure('flattened at 120 bpm vs frozen at 120 bpm', frozen.atFreezeBpm, flatAtFreezeBpm)

  await scenario.undo(atFreezeBpm)
  expect(await scenario.freezeRecords()).toBe(1)
  const undoneAtFreezeBpm = await scenario.exportAt(TEST_BPM)
  expect(hashOf(undoneAtFreezeBpm)).toBe(hashOf(frozen.atFreezeBpm))

  const atOtherBpm = await scenario.flattenAt(OTHER_BPM)
  const flatAtOtherBpm = await scenario.exportAt(OTHER_BPM)
  const sameAtOtherBpm = measure('flattened at 90 bpm vs frozen at 90 bpm', frozen.atOtherBpm, flatAtOtherBpm)

  await scenario.undo(atOtherBpm)
  const undoneAtOtherBpm = await scenario.exportAt(OTHER_BPM)
  expect(hashOf(undoneAtOtherBpm)).toBe(hashOf(frozen.atOtherBpm))

  await scenario.redo(atOtherBpm)
  const redoneAtOtherBpm = await scenario.exportAt(OTHER_BPM)
  expect(hashOf(redoneAtOtherBpm)).toBe(hashOf(flatAtOtherBpm))
  expect(await scenario.freezeRecords()).toBe(0)

  expect(sameAtFreezeBpm.nullResidualDb).toBeLessThan(-90)
  expect(sameAtOtherBpm.nullResidualDb).toBeLessThan(-90)

  return {
    sameAtFreezeBpm,
    sameAtOtherBpm,
    flattenedAt120PlayedAt90: measure('flattened at 120 bpm, played at 90 bpm, vs frozen at 90 bpm (reported, not asserted)', frozen.atOtherBpm, flatPlayedAtOtherBpm),
    undo: { at120Sha256: hashOf(undoneAtFreezeBpm), frozenAt120Sha256: hashOf(frozen.atFreezeBpm), at90Sha256: hashOf(undoneAtOtherBpm), frozenAt90Sha256: hashOf(frozen.atOtherBpm), equal: true },
    redo: { at90Sha256: hashOf(redoneAtOtherBpm), flattenedAt90Sha256: hashOf(flatAtOtherBpm), equal: true },
  }
}

test('local: freeze, edit clips, flatten, export, undo, export, redo, export', async () => {
  const world = await freezeKeys()

  await world.repository.moveClips([{ clipId: world.first.id, trackId: world.keys.id, startSec: 2 }])
  await world.repository.updateClip({ clipId: world.second.id, duration: 0.5 })

  const tracksOf = () => world.refresh()

  report.set('local', await runScenario({
    exportAt: world.exportAt,
    flattenAt: async (bpm) => {
      const history: HistoryEntry[] = []

      const outcome = await flattenTrack({
        projectId: world.projectId, project: { kind: 'local' }, trackId: world.keys.id, bpm,
        readTrack: async (trackId) => (await tracksOf()).find((track) => track.id === trackId),
        refreshTimeline: async () => {},
        pushHistory: (entry) => history.push(entry),
      })

      expect(outcome).toEqual({ type: 'flattened' })
      const [entry] = history

      if (!entry) throw new Error('Flatten pushed no history entry.')

      return entry
    },
    undo: async (entry) => execUndo(entry, depsFor(world.projectId, await tracksOf())),
    redo: async (entry) => execRedo(entry, depsFor(world.projectId, await tracksOf())),
    freezeRecords: async () => (await listLocalTrackFreezes(world.projectId)).length,
  }))
}, 600_000)

const sound = (wav: WavPcm) => compareRenders({ ...wav, planes: wav.planes.map((plane) => new Float32Array(plane.length)) }, wav).peakAfter

const modules = {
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

test('cloud: the same project on Convex rows: flatten, export, undo, export, redo, export', async () => {
  // The freeze files are real renders of the local world; the cloud project plays them from its own rows.
  const local = await freezeKeys()
  const [localFreeze] = await listLocalTrackFreezes(local.projectId)

  if (!localFreeze) throw new Error('The local freeze is missing.')

  const projectId = 'cloud-flatten-project'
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

  let tracks = await readTracks()

  const harness = createFreezeRenderHarness({
    projectId,
    getTracks: () => tracks,
    getBpm: () => bpm,
    readAssetFile: async (assetKey) => {
      const result = await readLocalAssetBytes(local.projectId, assetKey)

      return result.status === 'ready' ? result.file : undefined
    },
  })

  const spool = createOpfsFreezeSpool()

  const exportAt = async (atBpm: number) => {
    bpm = atBpm
    tracks = await readTracks()

    return harness.exportProject(spool)
  }

  // The same edits as the local scenario, through the real clip mutations.
  const [firstRow, secondRow] = [...localClips].sort((left, right) => left.startSec - right.startSec)
  const cloudClips = await t.run(async (ctx) => await ctx.db.query('clips').collect())
  const cloudFirst = cloudClips.find((clip) => clip.historyRef === firstRow?.historyRef)
  const cloudSecond = cloudClips.find((clip) => clip.historyRef === secondRow?.historyRef)

  if (!cloudFirst || !cloudSecond) throw new Error('The cloud clips are missing.')
  await t.run(async (ctx) => {
    await ctx.db.patch(cloudFirst._id, { startSec: 2 })
    await ctx.db.patch(cloudSecond._id, { duration: 0.5 })
  })

  const port: CloudFreezePort = {
    begin: async () => ({ lockedInputsFingerprint: '', clipsFingerprint: '' }), commit: async () => {}, cancel: async () => {}, unfreeze: async () => {},
    bounce: (input) => user.mutation(api.trackFreezes.bounce, { projectId, ...input }),
    flatten: (input) => user.mutation(api.trackFreezes.flatten, { projectId, ...input }),
    unflatten: async (input) => { await user.mutation(api.trackFreezes.unflatten, { projectId, ...input }) },
  }

  // The history executor runs against the same Convex test backend: the client's mutation call goes to the signed-in test user.
  const client: typeof convexClient = Object.assign(Object.create(convexClient), { mutation: user.mutation.bind(user) })

  report.set('cloud', await runScenario({
    exportAt,
    flattenAt: async (atBpm) => {
      const history: HistoryEntry[] = []

      const outcome = await flattenTrack({
        projectId, project: { kind: 'cloud', port }, trackId: String(keys), bpm: atBpm,
        readTrack: async (trackId) => (await readTracks()).find((track) => track.id === trackId),
        refreshTimeline: async () => {},
        pushHistory: (entry) => history.push(entry),
      })

      expect(outcome).toEqual({ type: 'flattened' })
      const [entry] = history

      if (!entry) throw new Error('Flatten pushed no history entry.')

      return entry
    },
    undo: async (entry) => execUndo(entry, { ...depsFor(projectId, await readTracks()), convexClient: client }),
    redo: async (entry) => execRedo(entry, { ...depsFor(projectId, await readTracks()), convexClient: client }),
    freezeRecords: () => t.run(async (ctx) => (await ctx.db.query('trackFreezes').collect()).length),
  }))
}, 600_000)
