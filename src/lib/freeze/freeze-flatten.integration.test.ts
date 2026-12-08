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
import { api } from '../../../convex/_generated/api'
import { execRedo, execUndo } from '~/lib/undo/exec'
import type { HistoryEntry } from '~/lib/undo/types'
import { convexClient } from '~/lib/convex'
import { installFreezeRenderEnvironment, TEST_BPM } from '~/test-support/freeze-render-harness'
import { installFakeOpfs } from '~/test-support/fake-opfs'
import { compareRenders, type WavPcm } from '~/test-support/freeze-parity'
import { flattenTrack } from './flatten-track'
import { createCloudExporter, depsFor, freezeKeys, seedCloudFrozenProject } from './freeze-cloud-test-support'
import { listLocalTrackFreezes } from './local-track-freeze-store'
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

const OTHER_BPM = 90

const hashOf = (wav: WavPcm) => Array.from(sha256(new Uint8Array(wav.planes.flatMap((plane) => Array.from(new Uint8Array(plane.buffer, plane.byteOffset, plane.byteLength))))), (byte) => byte.toString(16).padStart(2, '0')).join('')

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
    undo: async (entry) => { await execUndo(entry, depsFor(world.projectId, await tracksOf())) },
    redo: async (entry) => { await execRedo(entry, depsFor(world.projectId, await tracksOf())) },
    freezeRecords: async () => (await listLocalTrackFreezes(world.projectId)).length,
  }))
}, 600_000)

const sound = (wav: WavPcm) => compareRenders({ ...wav, planes: wav.planes.map((plane) => new Float32Array(plane.length)) }, wav).peakAfter

test('cloud: the same project on Convex rows: flatten, export, undo, export, redo, export', async () => {
  // The freeze files are real renders of the local world; the cloud project plays them from its own rows.
  const local = await freezeKeys()
  const { projectId, t, user, keys, localClips } = await seedCloudFrozenProject(local, 'cloud-flatten-project')
  const { exportAt, readTracks } = createCloudExporter(local.projectId, projectId, t)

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
    undo: async (entry) => { await execUndo(entry, { ...depsFor(projectId, await readTracks()), convexClient: client }) },
    redo: async (entry) => { await execRedo(entry, { ...depsFor(projectId, await readTracks()), convexClient: client }) },
    freezeRecords: () => t.run(async (ctx) => (await ctx.db.query('trackFreezes').collect()).length),
  }))
}, 600_000)
