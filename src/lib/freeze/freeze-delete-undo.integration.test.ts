// Undo of a CLOUD track delete, end to end: freeze a track, delete it, undo, export. The freeze files are real renders; the export is the real
// export service over the real portable render. Numbers and SHA-256 hashes go to acceptance-reports/track-freeze-delete-undo/e2e.json.
//
// How the undo could fail, and the check that catches it
// - the freeze row is not restored (the delete dropped it)             -> the row, its segments, windows and clip windows are back; the track reads as frozen
// - the restored track plays its devices, not the frozen audio         -> export hash after undo equals the frozen export hash
// - the freeze is keyed to the old clip ids                            -> the clip windows name the restored clips
// - the restored freeze reads as stale or edited                       -> the status query says neither
// - redo leaves the freeze behind, or a second undo double-writes      -> redo leaves no row; a second undo restores exactly one
// - the freeze's assets were removed meanwhile                         -> undo restores the track UNFROZEN and does not fail (chosen: a broken freeze would play silence)
import 'fake-indexeddb/auto'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { sha256 } from '@noble/hashes/sha2.js'
import { api } from '../../../convex/_generated/api'
import { convexApi, convexClient } from '~/lib/convex'
import { createProjectControlClient } from '~/lib/project-control-client'
import { installFakeOpfs } from '~/test-support/fake-opfs'
import { installFreezeRenderEnvironment, TEST_BPM } from '~/test-support/freeze-render-harness'
import type { WavPcm } from '~/test-support/freeze-parity'
import { buildTrackDeleteHistoryEntry } from '~/lib/undo/builders'
import type { HistoryEntry } from '~/lib/undo/types'
import { restoreDeletedTrackFreeze } from '~/lib/undo/track-freeze-entry'
import { createCloudExporter, depsFor, freezeKeys, seedCloudFrozenProject } from './freeze-cloud-test-support'

let restoreEnvironment: (() => void) | undefined
let fakeOpfs: ReturnType<typeof installFakeOpfs>
const report: Record<string, unknown> = {}

beforeAll(async () => {
  restoreEnvironment = await installFreezeRenderEnvironment()
  fakeOpfs = installFakeOpfs()
})

afterAll(async () => {
  fakeOpfs.restore()
  restoreEnvironment?.()
  await Bun.write(new URL('../../../acceptance-reports/track-freeze-delete-undo/e2e.json', import.meta.url), `${JSON.stringify(report, null, 2)}\n`)
})

const hashOf = (wav: WavPcm) => Array.from(sha256(new Uint8Array(wav.planes.flatMap((plane) => Array.from(new Uint8Array(plane.buffer, plane.byteOffset, plane.byteLength))))), (byte) => byte.toString(16).padStart(2, '0')).join('')

type DeleteEntry = Extract<HistoryEntry, { type: 'track-delete' }>

// A frozen cloud track with real freeze files, plus the delete entry the UI would push for it.
const frozenCloudTrack = async () => {
  const local = await freezeKeys()
  const world = await seedCloudFrozenProject(local, `cloud-delete-undo-${crypto.randomUUID()}`)
  const { projectId, t, user, keys } = world
  const exporter = createCloudExporter(local.projectId, projectId, t)
  const frozen = (await exporter.readTracks()).find((track) => track.id === String(keys))

  if (!frozen?.freeze) throw new Error('Keys is not frozen.')
  const entry = buildTrackDeleteHistoryEntry({ projectId, track: frozen, tracks: [frozen] })

  if (entry.type !== 'track-delete') throw new Error('Expected a track-delete entry.')

  // The history executor runs against the same Convex test backend: the client's calls go to the signed-in test user.
  const client: typeof convexClient = Object.assign(Object.create(convexClient), { mutation: user.mutation.bind(user), query: user.query.bind(user) })
  const controlClient = createProjectControlClient({ projectId, convexClient: client, convexApi })

  // What the undo's row writes do before it restores the freeze: a track and its clips again, under new ids, with their history refs.
  const recreate = async () => {
    const rows = await t.run(async (ctx) => {
      const trackId = await ctx.db.insert('tracks', { projectId, name: entry.data.track.name ?? 'Keys', index: 0, kind: 'instrument', historyRef: entry.data.track.trackRef })
      await ctx.db.insert('mixerChannels', { projectId, trackId, volume: 0.8, channelRole: 'track', sends: [] })
      await ctx.db.insert('ownerships', { projectId, ownerUserId: 'owner-1', trackId })
      const clipIds: [string, string][] = []

      for (const clip of entry.data.clips) {
        const clipId = await ctx.db.insert('clips', { projectId, trackId, historyRef: clip.clipRef, startSec: clip.startSec, duration: clip.duration, name: clip.name, color: clip.color, midi: clip.midi })
        await ctx.db.insert('ownerships', { projectId, ownerUserId: 'owner-1', clipId })
        clipIds.push([clip.clipRef, String(clipId)])
      }

      return { trackId: String(trackId), clipIds }
    })

    return { trackId: rows.trackId, clipIdsByRef: new Map(rows.clipIds) }
  }

  const undo = async () => {
    const { trackId, clipIdsByRef } = await recreate()
    await restoreDeletedTrackFreeze(entry, { ...depsFor(projectId, await exporter.readTracks()), convexClient: client, controlClient }, trackId, clipIdsByRef)

    return trackId
  }

  const remove = async (trackId: string) => expect(await user.mutation(api.tracks.remove, { trackId })).toEqual({ status: 'deleted' })
  const freezes = () => t.run(async (ctx) => await ctx.db.query('trackFreezes').collect())

  return { ...world, entry: entry as DeleteEntry, exporter, undo, remove, freezes }
}

test('cloud: undo of a frozen track delete restores the freeze and plays the frozen export; redo deletes it; a second undo restores one', async () => {
  const world = await frozenCloudTrack()
  const { t, user, projectId, exporter } = world
  const [original] = await world.freezes()
  const frozenExport = await exporter.exportAt(TEST_BPM)

  await world.remove(String(world.keys))
  expect(await world.freezes()).toEqual([])

  const restoredTrackId = await world.undo()
  const [restored] = await world.freezes()
  const restoredClips = await t.run(async (ctx) => await ctx.db.query('clips').collect())

  expect(await world.freezes()).toHaveLength(1)
  expect(restored).toMatchObject({
    trackId: restoredTrackId, freezeId: original?.freezeId, state: 'frozen', renderedBpm: original?.renderedBpm, renderedWith: original?.renderedWith,
    segments: original?.segments, windows: original?.windows, lockedInputsFingerprint: original?.lockedInputsFingerprint, clipsFingerprintAtFreeze: original?.clipsFingerprintAtFreeze,
  })
  expect(restored?.clipWindows?.toSorted((left, right) => left.clipKey.localeCompare(right.clipKey))).toEqual(original?.clipWindows?.toSorted((left, right) => left.clipKey.localeCompare(right.clipKey)))
  expect(restoredClips.every((clip) => clip.historyRef !== undefined)).toBe(true)
  expect((await t.run(async (ctx) => await ctx.db.query('samples').collect())).filter((sample) => sample.sourceKind === 'freeze')).toHaveLength(original?.segments?.length ?? -1)

  const status = await user.query(api.trackFreezes.statuses, { projectId })
  expect(status).toEqual([{ trackId: restoredTrackId, stale: false, edited: false }])

  const undoneExport = await exporter.exportAt(TEST_BPM)
  expect(hashOf(undoneExport)).toBe(hashOf(frozenExport))

  await world.remove(restoredTrackId)
  expect(await world.freezes()).toEqual([])

  const secondTrackId = await world.undo()
  expect(await world.freezes()).toHaveLength(1)
  expect((await world.freezes())[0]?.trackId).toBe(secondTrackId)
  report.undo = { frozenExportSha256: hashOf(frozenExport), undoneExportSha256: hashOf(undoneExport), segments: restored?.segments?.length, clipWindows: restored?.clipWindows?.length, status }
}, 600_000)

test('cloud: undo restores the track unfrozen when the freeze files were removed meanwhile', async () => {
  const world = await frozenCloudTrack()
  const { t } = world

  await world.remove(String(world.keys))
  await t.run(async (ctx) => {
    for (const sample of await ctx.db.query('samples').collect()) await ctx.db.delete(sample._id)
  })

  const restoredTrackId = await world.undo()

  expect(await world.freezes()).toEqual([])
  expect(await t.run(async (ctx) => (await ctx.db.query('tracks').collect()).map((track) => String(track._id)))).toContain(restoredTrackId)
  expect(await t.run(async (ctx) => await ctx.db.query('clips').collect())).toHaveLength(world.entry.data.clips.length)
  report.missingAssets = { freezeRows: 0, restoredUnfrozen: true }
}, 600_000)
