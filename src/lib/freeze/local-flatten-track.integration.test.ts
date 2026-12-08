// How a local Flatten could fail, and the scenario that catches each. Every scenario runs the real repository, effect, automation,
// external-processor, asset and history code over IndexedDB and a fake OPFS. Results go to
// acceptance-reports/track-freeze-flatten/local-rows.json.
//
// Refusals (nothing is written, no history entry)
// - a track that is not frozen is flattened                                    -> refused 'not-frozen'
// - a stale freeze is flattened and bakes inputs that changed                   -> refused 'stale'
// - a freeze whose file is gone is flattened and leaves a silent track           -> refused 'asset-missing'
// What a Flatten writes
// - a clip keeps its MIDI, a device or a processor stays                          -> audio clips only; no effect, instrument, arp, processor row
// - device automation or a sidechain route into the track survives                -> removed; volume automation and the track as sidechain source stay
// - mixer state is lost                                                           -> volume, mute, solo, sends, colour unchanged
// - the track stays an instrument track                                           -> kind 'audio'
// - the freeze record or its hidden asset kind survives                           -> no record; asset rows are 'recording', so they show as ordinary clip sources
// - tails or edited (moved, trimmed, split) clips flatten wrong                   -> same clips the frozen track plays, tail as its own audio clip
// - the VST3 state artifact is deleted with its processor                         -> artifact row stays through Flatten and Undo
// History
// - undo does not restore every row, or the freeze asset kind                      -> all rows and assets deep-equal the state before
// - redo after undo, or a repeat of either, differs                                -> idempotent, equals the state after
// - the persisted entry is rejected on load or cannot replay after a JSON round trip -> valid and replays
// - Flatten twice                                                                 -> the second is refused
import 'fake-indexeddb/auto'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { parseJsonValue } from '@daw-browser/shared'
import type { Track } from '@daw-browser/timeline-core/types'
import { convexApi, convexClient } from '~/lib/convex'
import { openLocalProjectDb, type LocalProjectStoredValue } from '~/lib/local-project-db'
import { buildTrackDeleteHistoryEntry } from '~/lib/undo/builders'
import { execRedo, execUndo, type Deps } from '~/lib/undo/exec'
import { isHistoryEntryValue } from '~/lib/undo/history-entry-format'
import type { HistoryEntry } from '~/lib/undo/types'
import { installFakeOpfs } from '~/test-support/fake-opfs'
import { deriveFrozenTrackClips } from './apply-track-freezes'
import { flattenTrack } from './flatten-track'
import { FLATTEN_BPM, readFlattenTrack, seedFlattenableProject, snapshotProjectRows } from './local-flatten-test-support'
import { externalPluginEntityKind } from '@daw-browser/external-plugins'
import { isLocalProjectStoredObject, TRACK_FREEZE_ROW_KIND } from '~/lib/local-project-rows'
import { listLocalTrackFreezes, setLocalTrackFreeze } from './local-track-freeze-store'
import { createScenarioReport } from './local-freeze-test-support'

const report = createScenarioReport('flatten-local-rows')
let fakeOpfs: ReturnType<typeof installFakeOpfs>

beforeAll(() => { fakeOpfs = installFakeOpfs() })

afterAll(() => {
  fakeOpfs.restore()

  return report.write()
})

const noop = () => {}
const failTest = (message: string): never => { throw new Error(message) }

const depsFor = (projectId: string, tracks: Track[]): Deps => ({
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

const flatten = async (seeded: Awaited<ReturnType<typeof seedFlattenableProject>>, bpm = FLATTEN_BPM) => {
  const history: HistoryEntry[] = []

  const outcome = await flattenTrack({
    projectId: seeded.projectId,
    project: { kind: 'local' },
    trackId: seeded.keys.id,
    bpm,
    readTrack: (trackId) => readFlattenTrack(seeded.projectId, trackId),
    refreshTimeline: async () => {},
    pushHistory: (entry) => history.push(entry),
  })

  return { outcome, history }
}

const fieldOf = (row: { value: LocalProjectStoredValue }, field: string): LocalProjectStoredValue | undefined => isLocalProjectStoredObject(row.value) ? row.value[field] : undefined

const rowsOfTrack = async (projectId: string, trackId: string) => {
  const rows = (await snapshotProjectRows(projectId)).entities
  const own = (kind: string, field: string) => rows.filter((row) => row.kind === kind && fieldOf(row, field) === trackId)

  return {
    clips: own('clip', 'trackId'),
    effects: own('effect', 'targetId'),
    processors: own(externalPluginEntityKind, 'targetId'),
    automation: rows.filter((row) => row.kind === 'automation-envelope' && isLocalProjectStoredObject(row.value) && isLocalProjectStoredObject(row.value.target) && row.value.target.trackId === trackId),
    sidechains: rows.filter((row) => row.kind === 'sidechain-route'),
    freeze: rows.filter((row) => row.kind === 'track-freeze'),
  }
}

test('refuses a track that is not frozen, a stale freeze and a missing freeze file, and writes nothing', async () => {
  const seeded = await seedFlattenableProject()
  const before = await snapshotProjectRows(seeded.projectId)

  const notFrozen = await flattenTrack({ projectId: seeded.projectId, project: { kind: 'local' }, trackId: seeded.drums.id, bpm: FLATTEN_BPM, readTrack: (id) => readFlattenTrack(seeded.projectId, id), refreshTimeline: async () => {}, pushHistory: () => { throw new Error('no entry for a refusal') } })
  expect(notFrozen).toMatchObject({ type: 'refused', reason: 'not-frozen' })

  const db = await openLocalProjectDb(seeded.projectId)
  const freezeRow = await db.get('entities', [TRACK_FREEZE_ROW_KIND, seeded.keys.id])
  await setLocalTrackFreeze(seeded.projectId, { ...seeded.freeze, lockedInputsFingerprint: 'changed-since-freeze' })
  const stale = await flatten(seeded)
  expect(stale.outcome).toMatchObject({ type: 'refused', reason: 'stale' })
  expect(stale.history).toEqual([])

  if (freezeRow) await db.put('entities', freezeRow)
  const assetRow = await db.get('assets', seeded.asset.id)
  await db.delete('assets', seeded.asset.id)
  const missing = await flatten(seeded)
  expect(missing.outcome).toMatchObject({ type: 'refused', reason: 'asset-missing' })
  expect(missing.history).toEqual([])

  if (assetRow) await db.put('assets', assetRow)

  expect(await snapshotProjectRows(seeded.projectId)).toEqual(before)
  report.record('refusals', 'not-frozen, stale and asset-missing write nothing')
}, 60_000)

test('replaces clips with the frozen playback clips and removes every device, keeping mixer state and volume automation', async () => {
  const seeded = await seedFlattenableProject()
  const frozen = await readFlattenTrack(seeded.projectId, seeded.keys.id)
  const played = frozen?.freeze && frozen ? deriveFrozenTrackClips(frozen, frozen.freeze, FLATTEN_BPM) : []
  const { outcome, history } = await flatten(seeded)

  expect(outcome).toEqual({ type: 'flattened' })
  expect(history).toHaveLength(1)
  expect(history[0]).toMatchObject({ type: 'track-flatten', data: { trackRef: seeded.keys.historyRef } })

  const rows = await rowsOfTrack(seeded.projectId, seeded.keys.id)
  expect(rows.effects).toEqual([])
  expect(rows.processors).toEqual([])
  expect(rows.freeze).toEqual([])
  expect(await listLocalTrackFreezes(seeded.projectId)).toEqual([])

  // Device automation and the sidechain route into Keys are gone; volume automation and Keys as a sidechain source stay.
  expect(rows.automation.map((row) => fieldOf(row, 'parameterId'))).toEqual(['volume'])
  expect(rows.sidechains.map((row) => fieldOf(row, 'sourceTrackId'))).toEqual([seeded.keys.id])

  const flattened = await readFlattenTrack(seeded.projectId, seeded.keys.id)
  expect(flattened).toMatchObject({ kind: 'audio', volume: 0.4, muted: true, soloed: true, color: '#ff8800', sends: [{ targetId: seeded.aux.id, amount: 0.5 }] })
  expect(flattened?.freeze).toBeUndefined()

  // Same audio clips, with the tails as clips of their own.
  const byStart = <Item extends { startSec: number }>(clips: Item[]) => [...clips].sort((left, right) => left.startSec - right.startSec)

  expect(byStart(flattened?.clips ?? []).map((clip) => ({ startSec: clip.startSec, duration: clip.duration, bufferOffsetSec: clip.bufferOffsetSec, sourceAssetKey: clip.sourceAssetKey, midi: clip.midi, audioWarp: clip.audioWarp?.sourceBpm })))
    .toEqual(byStart(played).map((clip) => ({ startSec: clip.startSec, duration: clip.duration, bufferOffsetSec: clip.bufferOffsetSec, sourceAssetKey: clip.sourceAssetKey, midi: undefined, audioWarp: clip.audioWarp?.sourceBpm })))
  expect(flattened?.clips).toHaveLength(4)
  expect(flattened?.clips.every((clip) => clip.name === 'Keys (Flattened)')).toBe(true)

  // The freeze file is an ordinary clip source now.
  const db = await openLocalProjectDb(seeded.projectId)
  expect((await db.get('assets', seeded.asset.id))?.sourceKind).toBe('recording')
  // It is listed with the project's samples now, so it carries a readable name instead of the render's file name.
  expect((await db.get('assets', seeded.asset.id))?.name).toBe('Keys (Flattened).wav')
  expect(flattened?.clips.every((clip) => clip.sourceKind === 'recording')).toBe(true)
  // The processor's state file stays: undo needs it.
  expect((await db.getAll('externalPluginArtifacts')).length).toBe(1)
  report.record('flatten/rows', 'devices removed, mixer kept, tails separate')
}, 60_000)

test('flattens edited clips: moved, trimmed and split', async () => {
  const seeded = await seedFlattenableProject()
  await seeded.repository.moveClips([{ clipId: seeded.clipA.id, trackId: seeded.keys.id, startSec: 20 }])
  await seeded.repository.updateClip({ clipId: seeded.clipB.id, duration: 3 })
  const split = await seeded.repository.createClip({ trackId: seeded.keys.id, startSec: 30, duration: 2, name: 'B2', midi: { wave: 'sine', notes: [] }, midiOffsetBeats: 4, historyRef: 'split-of-b', freezeSourceClipKey: seeded.clipB.historyRef })
  const frozen = await readFlattenTrack(seeded.projectId, seeded.keys.id)
  const played = frozen?.freeze ? deriveFrozenTrackClips(frozen, frozen.freeze, 100) : []

  const { outcome } = await flatten(seeded, 100)
  expect(outcome).toEqual({ type: 'flattened' })

  const flattened = await readFlattenTrack(seeded.projectId, seeded.keys.id)
  const key = (clip: { startSec: number; duration: number; bufferOffsetSec?: number }) => [clip.startSec, clip.duration, clip.bufferOffsetSec]
  const sorted = <Item extends { startSec: number }>(items: Item[]) => [...items].sort((left, right) => left.startSec - right.startSec)

  expect(sorted(flattened?.clips ?? []).map(key)).toEqual(sorted(played).map(key))
  expect(flattened?.clips.map((clip) => clip.id)).toContain(split.id)
  report.record('flatten/edited-clips', 'moved, trimmed and split clips match frozen playback at 100 bpm')
}, 60_000)

test('undo restores every row and the freeze asset kind; redo, and a repeat of either, are idempotent', async () => {
  const seeded = await seedFlattenableProject()
  const before = await snapshotProjectRows(seeded.projectId)
  const { history } = await flatten(seeded)
  const after = await snapshotProjectRows(seeded.projectId)
  const entry = history[0]

  expect(after).not.toEqual(before)

  if (!entry) throw new Error('Flatten pushed no history entry.')

  const deps = depsFor(seeded.projectId, [{ id: seeded.keys.id, historyRef: seeded.keys.historyRef, name: 'Keys', volume: 0.4, clips: [], kind: 'audio', channelRole: 'track', sends: [] }])

  await execUndo(entry, deps)
  expect(await snapshotProjectRows(seeded.projectId)).toEqual(before)
  await execUndo(entry, deps)
  expect(await snapshotProjectRows(seeded.projectId)).toEqual(before)
  expect((await readFlattenTrack(seeded.projectId, seeded.keys.id))?.kind).toBe('instrument')
  expect((await openLocalProjectDb(seeded.projectId).then((db) => db.get('assets', seeded.asset.id)))?.sourceKind).toBe('freeze')

  await execRedo(entry, deps)
  expect(await snapshotProjectRows(seeded.projectId)).toEqual(after)
  await execRedo(entry, deps)
  expect(await snapshotProjectRows(seeded.projectId)).toEqual(after)

  await execUndo(entry, deps)
  expect(await snapshotProjectRows(seeded.projectId)).toEqual(before)
  report.record('history/undo-redo', 'rows, assets and artifacts deep-equal before and after, twice')
}, 60_000)

test('the persisted entry is valid after a JSON round trip and still replays', async () => {
  const seeded = await seedFlattenableProject()
  const before = await snapshotProjectRows(seeded.projectId)
  const { history } = await flatten(seeded)
  const parsed = parseJsonValue(JSON.parse(JSON.stringify(history[0])))

  expect(parsed !== undefined && isHistoryEntryValue(parsed, false, 1)).toBe(true)
  expect(parsed !== undefined && isHistoryEntryValue({ type: 'track-flatten', projectId: seeded.projectId, data: { trackRef: 7 } }, false, 1)).toBe(false)

  const replayed = JSON.parse(JSON.stringify(history[0]))
  await execUndo(replayed, depsFor(seeded.projectId, [{ id: seeded.keys.id, historyRef: seeded.keys.historyRef, name: 'Keys', volume: 0.4, clips: [], kind: 'audio', channelRole: 'track', sends: [] }]))
  expect(JSON.parse(JSON.stringify(await snapshotProjectRows(seeded.projectId)))).toEqual(JSON.parse(JSON.stringify(before)))
  report.record('history/format', 'valid and replayable after JSON')
}, 60_000)

test('a second Flatten of the same track is refused', async () => {
  const seeded = await seedFlattenableProject()
  expect((await flatten(seeded)).outcome).toEqual({ type: 'flattened' })
  expect((await flatten(seeded)).outcome).toMatchObject({ type: 'refused', reason: 'not-frozen' })
  report.record('flatten/twice', 'refused')
}, 60_000)

// PR 2 left this out: deleting a frozen track dropped its freeze record and undo brought back a track that was no longer frozen.
test('undoing a delete of a frozen track restores its freeze record', async () => {
  const seeded = await seedFlattenableProject()
  const frozen = await readFlattenTrack(seeded.projectId, seeded.keys.id)
  const entry = buildTrackDeleteHistoryEntry({ projectId: seeded.projectId, track: frozen ?? failTest('Keys is missing.'), tracks: frozen ? [frozen] : [] })

  await seeded.repository.deleteTrack(seeded.keys.id)
  expect(await listLocalTrackFreezes(seeded.projectId)).toEqual([])

  await execUndo(JSON.parse(JSON.stringify(entry)), depsFor(seeded.projectId, []))

  const restored = await listLocalTrackFreezes(seeded.projectId)
  expect(restored).toEqual([{ ...seeded.freeze, trackId: seeded.keys.id }])
  expect((await readFlattenTrack(seeded.projectId, seeded.keys.id))?.freeze?.id).toBe(seeded.freeze.id)
  report.record('history/track-delete', 'freeze record restored')
}, 60_000)
