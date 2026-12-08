// Bounce Track in Place end to end, local and cloud: export, bounce, export, undo, export, redo, export.
// Every export is the real export service and queue over the real portable render (shipped Worker and Wasm core); the bounce renders through
// the same controller path as Freeze. The numbers and the SHA-256 of every export's samples go to acceptance-reports/track-freeze-bounce/e2e.json.
//
// How a Bounce could change the sound, and the comparison that catches it
// - the bounced audio is not what the devices played (mixer, sends, automation, group)  -> null residual of the export after against the export before, at the project tempo
// - undo does not bring the instrument track back                                       -> export hash after undo equals the export hash before
// - redo differs from the first Bounce                                                  -> export hash after redo equals the bounced export hash
// - a frozen state is stored by the bounce                                              -> no freeze record after the bounce, undo or redo
import 'fake-indexeddb/auto'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { convexTest } from 'convex-test'
import { effectRowParamsVersionStamp } from '@daw-browser/shared'
import { api } from '../../../convex/_generated/api'
import schema from '../../../convex/schema'
import type { RuntimeTrack } from '~/lib/timeline-runtime-types'
import { execRedo, execUndo, type Deps } from '~/lib/undo/exec'
import type { HistoryEntry } from '~/lib/undo/types'
import { convexApi, convexClient } from '~/lib/convex'
import { chord, createFreezeRenderHarness, installFreezeRenderEnvironment, keysReverb, keysSynth, TEST_BPM } from '~/test-support/freeze-render-harness'
import { installFakeOpfs } from '~/test-support/fake-opfs'
import { compareRenders, type WavPcm } from '~/test-support/freeze-parity'
import { createLocalBounceWorld, hashOf } from './bounce-test-support'
import { convexTrackFreezes } from './convex-track-freezes'
import { createFreezeController } from './freeze-controller'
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
  await Bun.write(new URL('../../../acceptance-reports/track-freeze-bounce/e2e.json', import.meta.url), `${JSON.stringify(Object.fromEntries(report), null, 2)}\n`)
})

const noop = () => {}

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

const sound = (wav: WavPcm) => compareRenders({ ...wav, planes: wav.planes.map((plane) => new Float32Array(plane.length)) }, wav).peakAfter

const measure = (label: string, reference: WavPcm, candidate: WavPcm) => {
  const comparison = compareRenders(reference, candidate)

  return { label, referenceSha256: hashOf(reference), candidateSha256: hashOf(candidate), frames: candidate.frames, nullResidualDb: comparison.nullResidualDb, peak: comparison.peakAfter, rms: comparison.rmsAfter, residualPeak: comparison.residualPeak }
}

type Scenario = {
  exportProject: () => Promise<WavPcm>
  bounce: () => Promise<HistoryEntry>
  undo: (entry: HistoryEntry) => Promise<void>
  redo: (entry: HistoryEntry) => Promise<void>
  freezeRecords: () => Promise<number>
  trackKind: () => Promise<string>
}

type ScenarioReport = Awaited<ReturnType<typeof runScenario>>

const runScenario = async (scenario: Scenario) => {
  const before = await scenario.exportProject()
  expect(sound(before)).toBeGreaterThan(0.05)
  expect(await scenario.trackKind()).toBe('instrument')

  const entry = await scenario.bounce()
  expect(await scenario.trackKind()).toBe('audio')
  expect(await scenario.freezeRecords()).toBe(0)
  const after = await scenario.exportProject()
  const bounced = measure('export after Bounce vs export before, at 120 bpm', before, after)

  await scenario.undo(entry)
  expect(await scenario.trackKind()).toBe('instrument')
  expect(await scenario.freezeRecords()).toBe(0)
  const undone = await scenario.exportProject()
  expect(hashOf(undone)).toBe(hashOf(before))

  await scenario.redo(entry)
  expect(await scenario.trackKind()).toBe('audio')
  expect(await scenario.freezeRecords()).toBe(0)
  const redone = await scenario.exportProject()
  expect(hashOf(redone)).toBe(hashOf(after))

  expect(bounced.nullResidualDb).toBeLessThan(-60)

  return {
    bounced,
    undo: { sha256: hashOf(undone), beforeSha256: hashOf(before), equal: true },
    redo: { sha256: hashOf(redone), bouncedSha256: hashOf(after), equal: true },
  }
}

test('local: export, bounce, export, undo, export, redo, export', async () => {
  const world = await createLocalBounceWorld()

  report.set('local', await runScenario({
    exportProject: () => world.exportAt(TEST_BPM),
    bounce: async () => {
      expect((await world.controller.bounce(world.keys.id)).type).toBe('bounced')
      const [entry] = world.history

      if (!entry) throw new Error('Bounce pushed no history entry.')

      return entry
    },
    undo: async (entry) => { await execUndo(entry, depsFor(world.projectId, await world.refresh())) },
    redo: async (entry) => { await execRedo(entry, depsFor(world.projectId, await world.refresh())) },
    freezeRecords: async () => (await listLocalTrackFreezes(world.projectId)).length,
    trackKind: async () => (await world.refresh()).find((track) => track.id === world.keys.id)?.kind ?? 'missing',
  }))
}, 600_000)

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

test('cloud: the same project on Convex rows: export, bounce through the controller, export, undo, export, redo, export', async () => {
  const projectId = 'cloud-bounce-project'
  const t = convexTest(schema, modules)
  const user = t.withIdentity({ subject: 'owner-1' })
  await user.mutation(api.projects.createOwnedRoom, { projectId })

  const keys = await t.run(async (ctx) => {
    const trackId = await ctx.db.insert('tracks', { projectId, name: 'Keys', index: 0, kind: 'instrument' })
    await ctx.db.insert('mixerChannels', { projectId, trackId, volume: 0.8, channelRole: 'track', sends: [] })
    await ctx.db.insert('ownerships', { projectId, ownerUserId: 'owner-1', trackId })

    for (const startSec of [1, 30]) {
      const clipId = await ctx.db.insert('clips', { projectId, trackId, historyRef: `clip-${startSec}`, startSec, duration: 1, name: 'Chord', color: '#3366ff', midi: { wave: 'sine', notes: chord } })
      await ctx.db.insert('ownerships', { projectId, ownerUserId: 'owner-1', clipId })
    }

    return trackId
  })

  await user.mutation(api.effects.serverSetTrackInstrument, { projectId, trackId: keys, instrument: { kind: 'synth', instanceId: 'synth-keys', params: keysSynth() } })
  await user.mutation(api.effects.serverSetReverbParams, { projectId, trackId: keys, instanceId: 'reverb-keys', params: keysReverb(), ...effectRowParamsVersionStamp('reverb', keysReverb()) })

  let tracks: RuntimeTrack[] = []
  let cloudRows: Awaited<ReturnType<typeof readRows>>['view'] | undefined

  const readRows = async () => ({
    view: await user.query(api.timeline.fullView, { projectId }),
    rows: await t.run(async (ctx) => ({
      tracks: await ctx.db.query('tracks').collect(),
      clips: await ctx.db.query('clips').collect(),
      freezes: await ctx.db.query('trackFreezes').collect(),
    })),
  })

  const refresh = async () => {
    const { view, rows } = await readRows()
    cloudRows = view

    tracks = projectTrackFreezes(rows.tracks.map((track): RuntimeTrack => ({
      id: String(track._id), historyRef: track.historyRef, name: track.name, volume: 0.8, kind: track.kind === 'instrument' ? 'instrument' : 'audio', channelRole: 'track', sends: [],
      clips: rows.clips.filter((clip) => clip.trackId === track._id).map((clip) => ({
        id: String(clip._id), historyRef: clip.historyRef, name: clip.name ?? '', color: clip.color ?? '', startSec: clip.startSec, duration: clip.duration, leftPadSec: clip.leftPadSec, bufferOffsetSec: clip.bufferOffsetSec,
        sourceAssetKey: clip.sourceAssetKey, sourceDurationSec: clip.sourceDurationSec, sourceSampleRate: clip.sourceSampleRate, sourceChannelCount: clip.sourceChannelCount,
        audioWarp: clip.audioWarp, fades: clip.fades, midi: clip.midi, buffer: null,
      })),
    })), convexTrackFreezes(rows.freezes))

    return tracks
  }

  await refresh()

  // The files the bounce uploads, as the storage server would hold them.
  const uploaded = new Map<string, File>()

  const harness = createFreezeRenderHarness({
    projectId,
    userId: 'owner-1',
    getTracks: () => tracks,
    getCloudRenderRows: () => cloudRows,
    readAssetFile: async (assetKey) => uploaded.get(assetKey),
  })

  const spool = createOpfsFreezeSpool()

  const port: CloudFreezePort = {
    begin: (input) => user.mutation(api.trackFreezes.begin, { projectId, ...input }),
    commit: async () => {},
    cancel: async (input) => { await user.mutation(api.trackFreezes.cancel, { projectId, ...input }) },
    unfreeze: async () => {},
    bounce: (input) => user.mutation(api.trackFreezes.bounce, { projectId, ...input }),
    flatten: (input) => user.mutation(api.trackFreezes.flatten, { projectId, ...input }),
    unflatten: async (input) => { await user.mutation(api.trackFreezes.unflatten, { projectId, ...input }) },
    upload: async ({ assetKey, file }) => {
      if (!assetKey) throw new Error('The upload has no asset key.')
      uploaded.set(assetKey, file)
      await t.run(async (ctx) => {
        await ctx.db.insert('samples', {
          projectId, assetKey, sourceKind: 'freeze', name: `${assetKey}.wav`, mimeType: 'audio/wav', sizeBytes: file.size, contentSha256: 'a'.repeat(64),
          r2Key: `asset-namespaces/test/${assetKey}`, duration: 40, sampleRate: 48_000, channelCount: 2, ownerUserId: 'owner-1', createdAt: 1, updatedAt: 1,
        })
      })

      return { assetKey }
    },
  }

  const history: HistoryEntry[] = []

  const controller = createFreezeController({
    projectId,
    project: { kind: 'cloud', port },
    runtime: 'browser',
    exportService: harness.service,
    readTrack: async (trackId) => (await refresh()).find((track) => track.id === trackId),
    getSidechainRoutes: () => [],
    getBpm: () => TEST_BPM,
    listExternalProcessorTargetIds: async () => new Set<string>(),
    refreshTimeline: async () => {},
    spool,
    pushHistory: (entry) => history.push(entry),
  })

  // The history executor runs against the same Convex test backend: the client's mutation call goes to the signed-in test user.
  const client: typeof convexClient = Object.assign(Object.create(convexClient), { mutation: user.mutation.bind(user) })

  report.set('cloud', await runScenario({
    exportProject: async () => {
      await refresh()

      return harness.exportProject(spool)
    },
    bounce: async () => {
      expect((await controller.bounce(String(keys))).type).toBe('bounced')
      const [entry] = history

      if (!entry) throw new Error('Bounce pushed no history entry.')

      return entry
    },
    undo: async (entry) => { await execUndo(entry, { ...depsFor(projectId, await refresh()), convexClient: client }) },
    redo: async (entry) => { await execRedo(entry, { ...depsFor(projectId, await refresh()), convexClient: client }) },
    freezeRecords: async () => (await readRows()).rows.freezes.length,
    trackKind: async () => (await readRows()).rows.tracks.find((track) => track._id === keys)?.kind ?? 'missing',
  }))
}, 600_000)
