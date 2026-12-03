// How a browser Freeze and Unfreeze of a Convex project could fail, and the scenario that catches each. The real render
// (shipped Worker and Wasm core), the real export service, the real Convex lifecycle (begin, commit, cancel, unfreeze)
// and the real resumable upload routes over an in-memory R2 bucket. Results, parity numbers included, go to
// acceptance-reports/track-freeze-render/cloud.json.
//
// - the frozen project exports differently from the unfrozen one              -> null residual under the stated tolerance
// - an upload fails after the render                                          -> the lease row is cancelled, no freeze sample row stays
// - cancel mid-render leaves a lease row, a sample row or a spool file        -> none remain
// - a collaborator edits the track while it renders                           -> refused by the server; the commit still goes through
// - Unfreeze drops clip edits made while frozen, or leaves the row            -> the edit stays and the row is gone
import 'fake-indexeddb/auto'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { convexTest } from 'convex-test'
import { readControlErrorV1 } from '@daw-browser/control'
import { api } from '../convex/_generated/api'
import schema from '../convex/schema'
import { convexTrackFreezes } from '../src/lib/freeze/convex-track-freezes'
import { createFreezeController } from '../src/lib/freeze/freeze-controller'
import type { CloudFreezePort } from '../src/lib/freeze/freeze-project'
import { createOpfsFreezeSpool } from '../src/lib/freeze/freeze-output-targets'
import { projectTrackFreezes } from '../src/lib/freeze/project-track-freezes'
import type { RuntimeTrack } from '../src/lib/timeline-runtime-types'
import { installFakeOpfs, listFakeOpfsFiles } from '../src/test-support/fake-opfs'
import { chord, createFreezeRenderHarness, installFreezeRenderEnvironment, keysReverb, keysSynth, TEST_BPM } from '../src/test-support/freeze-render-harness'
import { compareRenders, readFloat32Wav } from '../src/test-support/freeze-parity'
import { createBucket, createUploadFetch, modules } from './freeze-cloud-test-support'

const projectId = 'freeze-render-cloud'
const userA = 'render-user-a'
const userB = 'render-user-b'
const report = new Map<string, object>()
let restoreEnvironment: (() => void) | undefined
let fakeOpfs: ReturnType<typeof installFakeOpfs>

beforeAll(async () => {
  restoreEnvironment = await installFreezeRenderEnvironment()
  // After the environment: it replaces `navigator` with a copy that would not carry the fake storage.
  fakeOpfs = installFakeOpfs()
})

afterAll(async () => {
  fakeOpfs.restore()
  restoreEnvironment?.()
  await Bun.write(new URL('../acceptance-reports/track-freeze-render/cloud.json', import.meta.url), `${JSON.stringify(Object.fromEntries(report), null, 2)}\n`)
})

const refusal = async <Result>(run: () => Promise<Result>) => {
  try {
    await run()
  } catch (error) {
    return readControlErrorV1(error)
  }

  return undefined
}

// Keys: a synth with a reverb and two chords 30 s apart (two groups). Owner A renders, editor B collaborates.
const setup = async (bucketOptions: Parameters<typeof createBucket>[0] = {}) => {
  const t = convexTest(schema, modules)
  const a = t.withIdentity({ subject: userA })
  const b = t.withIdentity({ subject: userB })
  await a.mutation(api.projects.createOwnedRoom, { projectId })
  await t.run((ctx) => ctx.db.insert('ownerships', { projectId, ownerUserId: userB, role: 'editor' }))

  const keys = await t.run(async (ctx) => {
    const id = await ctx.db.insert('tracks', { projectId, name: 'Keys', index: 0, kind: 'instrument' })
    await ctx.db.insert('mixerChannels', { projectId, trackId: id, volume: 0.8, channelRole: 'track', sends: [] })
    await ctx.db.insert('ownerships', { projectId, ownerUserId: userA, trackId: id })

    for (const startSec of [1, 30]) {
      const clipId = await ctx.db.insert('clips', { projectId, trackId: id, startSec, duration: 1, name: `Clip ${startSec}`, midi: { wave: 'sine', notes: chord }, midiOffsetBeats: 0 })
      await ctx.db.insert('ownerships', { projectId, ownerUserId: userA, clipId })
    }

    return id
  })

  await a.mutation(api.effects.serverSetTrackInstrument, { projectId, trackId: String(keys), instrument: { kind: 'synth', instanceId: `synth:${keys}`, params: keysSynth() } })
  await a.mutation(api.effects.serverSetReverbParams, { projectId, trackId: String(keys), instanceId: 'reverb-keys', params: keysReverb() })

  // The reverb mutation takes the lite parameter shape and fills in its own modulation; the row is set to the time-invariant reverb the parity compares.
  await t.run(async (ctx) => {
    const row = await ctx.db.query('effects').withIndex('by_track', (query) => query.eq('trackId', keys)).filter((query) => query.eq(query.field('type'), 'reverb')).unique()

    if (row) await ctx.db.patch(row._id, { params: keysReverb() })
  })

  const store = createBucket(bucketOptions)

  const port: CloudFreezePort = {
    begin: async (input) => { await a.mutation(api.trackFreezes.begin, { projectId, ...input }) },
    commit: async (input) => { await a.mutation(api.trackFreezes.commit, { projectId, ...input }) },
    cancel: async (input) => { await a.mutation(api.trackFreezes.cancel, { projectId, ...input }) },
    unfreeze: async (input) => { await a.mutation(api.trackFreezes.unfreeze, { projectId, ...input }) },
    uploadFetch: createUploadFetch({ t, actor: a, userId: userA, store }),
  }

  let view = await a.query(api.timeline.fullView, { projectId })

  const refresh = async (): Promise<RuntimeTrack[]> => {
    view = await a.query(api.timeline.fullView, { projectId })

    return projectTrackFreezes(view.tracks.map((row): RuntimeTrack => ({
      id: String(row._id),
      name: row.name,
      kind: row.kind === 'instrument' ? 'instrument' : 'audio',
      volume: row.volume ?? 1,
      muted: row.muted,
      soloed: row.soloed,
      channelRole: row.channelRole,
      sends: row.sends,
      clips: view.clips.filter((clip) => clip.trackId === row._id).map((clip) => ({
        id: String(clip._id), historyRef: clip.historyRef, name: clip.name ?? '', color: clip.color ?? '#888888',
        startSec: clip.startSec, duration: clip.duration, midi: clip.midi, midiOffsetBeats: clip.midiOffsetBeats, buffer: null,
      })),
    })), convexTrackFreezes(view.trackFreezes))
  }

  let tracks = await refresh()

  const harness = createFreezeRenderHarness({
    projectId,
    userId: userA,
    getTracks: () => tracks,
    getCloudRenderRows: () => view,
    readAssetFile: async (assetKey) => {
      const sample = (await t.run((ctx) => ctx.db.query('samples').collect())).find((row) => row.assetKey === assetKey)
      const bytes = sample && store.objects.get(sample.r2Key)

      return bytes ? new File([bytes], 'freeze.wav') : undefined
    },
  })

  const submitted: string[] = []

  const service: typeof harness.service = {
    ...harness.service,
    submitPreparedTimelineExport: (prepared, targets) => {
      submitted.push(prepared.snapshot.tracks.map((track) => track.name).join(','))

      return harness.service.submitPreparedTimelineExport(prepared, targets)
    },
  }

  const controller = createFreezeController({
    projectId,
    userId: userA,
    project: { kind: 'cloud', port },
    exportService: service,
    readTrack: async (trackId) => (tracks = await refresh()).find((track) => track.id === trackId),
    getSidechainRoutes: () => [],
    getBpm: () => TEST_BPM,
    listExternalProcessorTargetIds: async () => new Set(),
    spool: createOpfsFreezeSpool(),
    pushHistory: () => undefined,
  })

  const rows = async () => t.run(async (ctx) => ({
    freezes: await ctx.db.query('trackFreezes').collect(),
    samples: (await ctx.db.query('samples').collect()).filter((sample) => sample.sourceKind === 'freeze'),
  }))

  return { t, a, b, keys, store, harness, controller, service, submitted, rows, refresh: async () => (tracks = await refresh()), spool: createOpfsFreezeSpool() }
}

test('freeze uploads two f32 assets, commits one frozen row, and the export while frozen matches the unfrozen export', async () => {
  const world = await setup()
  const before = await world.harness.exportProject(world.spool)

  const outcome = await world.controller.freeze(String(world.keys))
  expect(outcome.type).toBe('frozen')

  const { freezes, samples } = await world.rows()
  expect(freezes).toHaveLength(1)
  expect(freezes[0]).toMatchObject({ state: 'frozen', renderedBpm: TEST_BPM })
  expect(freezes[0]?.segments?.map((segment) => segment.startSec)).toEqual([1, 30])
  expect(samples).toHaveLength(2)
  expect(samples.every((sample) => sample.mimeType === 'audio/wav' && sample.sampleRate === 48_000 && sample.channelCount === 2)).toBe(true)
  expect(listFakeOpfsFiles(fakeOpfs.root).filter((path) => path.includes('freeze-spools'))).toEqual([])

  const bytes = samples.map((sample) => world.store.objects.get(sample.r2Key))
  const first = bytes[0] ? await readFloat32Wav(new Blob([bytes[0]])) : undefined
  expect(first?.frames).toBeGreaterThan(48_000)

  await world.refresh()
  const after = await world.harness.exportProject(world.spool)
  const parity = compareRenders(before, after)

  // Tolerance: the frozen render is the same signal through the same mixer, so the null residual stays 60 dB under the reference.
  expect(parity.nullResidualDb).toBeLessThan(-60)
  expect(Math.abs(parity.peakAfter - parity.peakBefore)).toBeLessThan(0.01)
  report.set('parity', { project: 'Keys (synth + reverb, two groups), uploaded through the resumable routes', toleranceNullResidualDb: -60, ...parity })
  report.set('freeze', {
    segments: freezes[0]?.segments?.map(({ startSec, durationSec, sampleRate, channelCount }) => ({ startSec, durationSec, sampleRate, channelCount })),
    windows: freezes[0]?.windows?.map(({ contentOriginFileSec, bodyEndFileSec, tailEndFileSec }) => ({ contentOriginFileSec, bodyEndFileSec, tailEndFileSec })),
    uploadedBytes: bytes.map((entry) => entry?.byteLength),
  })
}, 240_000)

test('an upload that fails after the render cancels the lease and leaves no freeze asset', async () => {
  let failUploads = false
  const world = await setup({ failPart: () => failUploads })

  world.service.submitPreparedTimelineExport = ((original) => (prepared, targets) => {
    // Rendering finished for every group once the last one is submitted; from here on R2 refuses parts.
    if (world.submitted.length >= 1) failUploads = true

    return original(prepared, targets)
  })(world.service.submitPreparedTimelineExport)

  const outcome = await world.controller.freeze(String(world.keys))
  expect(outcome.type).toBe('error')
  const { freezes, samples } = await world.rows()
  expect(freezes).toEqual([])
  expect(samples).toEqual([])
  expect(listFakeOpfsFiles(fakeOpfs.root).filter((path) => path.includes('freeze-spools'))).toEqual([])
  report.set('uploadFailure', { outcome: outcome.type, freezeRows: freezes.length, freezeSamples: samples.length })
}, 240_000)

test('cancel leaves no lease row, no sample row and no spool file', async () => {
  const world = await setup()
  const running = world.controller.freeze(String(world.keys))
  const canceled = world.controller.cancel(String(world.keys))
  const outcome = await running

  expect(canceled).toBe(true)
  expect(outcome.type).toBe('canceled')
  const { freezes, samples } = await world.rows()
  expect(freezes).toEqual([])
  expect(samples).toEqual([])
  expect(listFakeOpfsFiles(fakeOpfs.root).filter((path) => path.includes('freeze-spools'))).toEqual([])
}, 240_000)

test('a collaborator edit on the track during the render is refused and the freeze still commits', async () => {
  const world = await setup()
  let refused: Awaited<ReturnType<typeof refusal>>

  world.service.submitPreparedTimelineExport = ((original) => (prepared, targets) => {
    if (!refused) {
      refused = { code: 'pending', message: '' }
      void refusal(() => world.b.mutation(api.effects.serverSetReverbParams, { projectId, trackId: String(world.keys), instanceId: 'reverb-keys', params: keysReverb(), paramsVersion: undefined }))
        .then((error) => { refused = error })
    }

    return original(prepared, targets)
  })(world.service.submitPreparedTimelineExport)

  const outcome = await world.controller.freeze(String(world.keys))
  expect(outcome.type).toBe('frozen')
  expect(refused).toMatchObject({ code: 'validation' })
  report.set('collaboratorEdit', { code: refused?.code, message: refused?.message })
}, 240_000)

test('Unfreeze keeps the clip edits made while frozen and deletes the row', async () => {
  const world = await setup()
  expect((await world.controller.freeze(String(world.keys))).type).toBe('frozen')

  const clip = (await world.refresh())[0]?.clips[0]
  expect(clip).toBeDefined()
  await world.t.run((ctx) => ctx.db.patch(ctx.db.normalizeId('clips', clip?.id ?? '') ?? (() => { throw new Error('clip id') })(), { startSec: 4 }))

  const outcome = await world.controller.unfreeze(String(world.keys))
  expect(outcome.type).toBe('unfrozen')
  expect((await world.rows()).freezes).toEqual([])
  expect((await world.refresh())[0]?.clips.map((entry) => entry.startSec).sort((left, right) => left - right)).toEqual([4, 30])
  report.set('unfreeze', { clipStartsAfter: [4, 30], freezeRows: 0 })
}, 240_000)
