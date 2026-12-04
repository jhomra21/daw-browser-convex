// How history and backup of a local track freeze could fail, and the scenario that catches each. Results go to
// acceptance-reports/track-freeze-local/history-and-backup.json.
//
// History (real exec of the persisted entry over IndexedDB)
// - undo of a freeze leaves the record, or redo writes a different one         -> the record after redo deep-equals the original
// - undo of an unfreeze does not bring the exact record back                      -> deep equality with the record before
// - replay of an entry whose asset is gone stores a record that cannot play      -> the entry throws, the track stays unfrozen
// - the entry resolves its track by id, so it breaks after the track is recreated -> resolved by trackRef
// - a persisted entry with a bad record or no change is accepted on load          -> isHistoryEntryValue is false
// - replay twice (undo undo, redo redo) leaves a different record                 -> both are idempotent
// Backup and restore (real manifest build, JSON round trip, real import)
// - the manifest drops the record or the asset's 'freeze' kind                    -> both survive buildProjectManifest + parseProjectManifest
// - a restored project loses record, asset, hidden kind or delete protection       -> identical record, kind 'freeze', delete refused
// - a backup from before freezes, or with a corrupt record, breaks the restore    -> restores; the corrupt record is skipped
// - the cloud backup validator rejects a freeze asset                              -> projectManifestValidator accepts kind 'freeze'
import 'fake-indexeddb/auto'
import { afterAll, expect, test } from 'bun:test'
import { parseJsonValue, parseProjectManifest, type JsonValue } from '@daw-browser/shared'
import type { Track } from '@daw-browser/timeline-core/types'
import { projectManifestValidator } from '../../../convex/validators'
import { convexApi, convexClient } from '~/lib/convex'
import { deleteLocalAsset } from '~/lib/local-assets'
import { createLocalProject, importLocalProject, openLocalProjectDb } from '~/lib/local-project-db'
import { createRestoredProjectEntry, buildProjectManifest } from '~/lib/project-manifest'
import { buildTrackFreezeHistoryEntry } from '~/lib/undo/builders'
import { execRedo, execUndo, type Deps } from '~/lib/undo/exec'
import { isHistoryEntryValue } from '~/lib/undo/history-entry-format'
import type { HistoryEntry } from '~/lib/undo/types'
import { attempt, createScenarioReport, seedFrozenProject } from './local-freeze-test-support'
import { setLocalEffectInstance } from '~/lib/local-effects'
import { clearLocalTrackFreeze, listLocalTrackFreezes } from './local-track-freeze-store'

const report = createScenarioReport('history-and-backup')

afterAll(report.write)

const noop = () => {}

const depsFor = (projectId: string, tracks: Track[], entries: Deps['getHistoryEntries'] = () => []): Deps => ({
  convexClient,
  convexApi,
  getTracks: () => tracks,
  getHistoryEntries: entries,
  projectId,
  userId: 'user',
  persistLocalMix: noop,
  grantTrackWrite: noop,
  grantClipWrite: noop,
  actions: {
    insertLocalTrack: noop,
    removeLocalTrack: noop,
    insertLocalClip: noop,
    replaceLocalClip: noop,
    removeLocalClips: noop,
    commitClipMoves: noop,
    commitClipTiming: noop,
    commitClipAudioWarp: noop,
    commitClipFades: noop,
    commitClipMidi: noop,
    rescheduleChangedClips: noop,
    cancelTrackVolumeWrite: noop,
    cancelTrackRoutingWrite: noop,
    cancelTrackMixWrite: noop,
    applyTrackVolume: noop,
    applyTrackMixState: noop,
    applyTrackRouting: noop,
    applyTrackPatch: noop,
    applyAutomationEnvelope: noop,
  },
})

const runtimeTrack = (id: string, historyRef: string): Track => ({ id, historyRef, name: id, volume: 0.8, clips: [], kind: 'instrument', channelRole: 'track', sends: [] })

const sampleFreeze = {
  version: 1 as const,
  id: 'freeze-1',
  trackId: 'track-1',
  renderedBpm: 120,
  renderedWith: { runtime: 'browser' as const, timeSignature: { numerator: 4, denominator: 4 }, sampleRate: 48_000, tail: { thresholdDbfs: -60, holdSec: 1, maximumSec: 10 } },
  segments: [{ id: 'seg-1', assetKey: 'asset:one', startSec: 0, durationSec: 20, sampleRate: 48_000, channelCount: 2 as const }],
  windows: [{ id: 'w1', segmentId: 'seg-1', contentOriginFileSec: 2, bodyEndFileSec: 6, tailEndFileSec: 9 }],
  clipWindowIds: { 'clip-1': 'w1' },
  lockedInputsFingerprint: 'locked',
  clipsFingerprintAtFreeze: 'clips',
  vst3: [],
  createdAt: 1,
}

test('undo and redo of a freeze, and of an unfreeze, restore the exact record', async () => {
  const seeded = await seedFrozenProject()
  const { projectId, keys, freeze } = seeded
  const deps = depsFor(projectId, [runtimeTrack(keys.id, keys.historyRef)])
  const freezeEntry = buildTrackFreezeHistoryEntry({ projectId, trackRef: keys.historyRef, before: null, after: freeze })

  await execUndo(freezeEntry, deps)
  expect(await listLocalTrackFreezes(projectId)).toEqual([])
  await execUndo(freezeEntry, deps)
  expect(await listLocalTrackFreezes(projectId)).toEqual([])
  await execRedo(freezeEntry, deps)
  await execRedo(freezeEntry, deps)
  expect(await listLocalTrackFreezes(projectId)).toEqual([freeze])
  report.record('history/freeze-undo-redo-idempotent', 'exact')

  const unfreezeEntry = buildTrackFreezeHistoryEntry({ projectId, trackRef: keys.historyRef, before: freeze, after: null })
  await execRedo(unfreezeEntry, deps)
  expect(await listLocalTrackFreezes(projectId)).toEqual([])
  await execUndo(unfreezeEntry, deps)
  expect(await listLocalTrackFreezes(projectId)).toEqual([freeze])
  report.record('history/unfreeze-undo-redo', 'exact')
})

test('undo of an unfreeze, and redo of a freeze, restore the record after clip edits made in between', async () => {
  const seeded = await seedFrozenProject()
  const { projectId, keys, freeze } = seeded
  const deps = depsFor(projectId, [runtimeTrack(keys.id, keys.historyRef)])
  const unfreezeEntry = buildTrackFreezeHistoryEntry({ projectId, trackRef: keys.historyRef, before: freeze, after: null })

  await execRedo(unfreezeEntry, deps)
  await seeded.repository.createClip({ trackId: keys.id, startSec: 20, duration: 2, name: 'C', midi: { wave: 'sine', notes: [] } })
  await execUndo(unfreezeEntry, deps)
  expect(await listLocalTrackFreezes(projectId)).toEqual([freeze])

  await execUndo(unfreezeEntry, deps)
  await execRedo(unfreezeEntry, deps)
  await clearLocalTrackFreeze(projectId, keys.id)
  await seeded.repository.createClip({ trackId: keys.id, startSec: 30, duration: 2, name: 'D', midi: { wave: 'sine', notes: [] } })
  await execUndo(unfreezeEntry, deps)
  expect(await listLocalTrackFreezes(projectId)).toEqual([freeze])
  report.record('history/restore-after-clip-edits', 'restored')
})

test('restoring a freeze is refused after a device changed, and the track stays unfrozen', async () => {
  const seeded = await seedFrozenProject()
  const { projectId, keys, freeze } = seeded
  const deps = depsFor(projectId, [runtimeTrack(keys.id, keys.historyRef)])
  const entry = buildTrackFreezeHistoryEntry({ projectId, trackRef: keys.historyRef, before: null, after: freeze })

  await execUndo(entry, deps)
  await setLocalEffectInstance(projectId, keys.id, 'eq', {}, { instanceId: 'eq-after-freeze' })
  await expect(execRedo(entry, deps)).rejects.toThrow(/devices/)
  expect(await listLocalTrackFreezes(projectId)).toEqual([])
  report.record('history/device-changed', 'refused')
})

test('an entry finds its track by ref after the track id changes, and refuses a record whose asset is gone', async () => {
  const seeded = await seedFrozenProject()
  const { projectId, keys, freeze } = seeded
  const entry = buildTrackFreezeHistoryEntry({ projectId, trackRef: keys.historyRef, before: null, after: freeze })

  await execUndo(entry, depsFor(projectId, [runtimeTrack(keys.id, keys.historyRef)]))
  await expect(execRedo(entry, depsFor(projectId, [runtimeTrack('track:renamed', 'other-ref')]))).rejects.toThrow()
  expect(await listLocalTrackFreezes(projectId)).toEqual([])
  report.record('history/unknown-track-ref', 'refused')

  await (await openLocalProjectDb(projectId)).delete('assets', seeded.asset.id)
  await expect(execRedo(entry, depsFor(projectId, [runtimeTrack(keys.id, keys.historyRef)]))).rejects.toThrow()
  expect(await listLocalTrackFreezes(projectId)).toEqual([])
  report.record('history/asset-missing', 'refused')
})

test('a persisted freeze entry with a bad record or without a change is not valid', () => {
  const seeded = { projectId: 'project:history', trackRef: 'track-1' }
  const good = buildTrackFreezeHistoryEntry({ ...seeded, before: null, after: { ...sampleFreeze } })

  const parse = (entry: HistoryEntry | { data: JsonValue }) => {
    const value = parseJsonValue(JSON.parse(JSON.stringify(entry)))

    return value !== undefined && isHistoryEntryValue(value, false, 1)
  }

  expect(parse(good)).toBe(true)
  expect(parse(buildTrackFreezeHistoryEntry({ ...seeded, before: null, after: null }))).toBe(false)
  expect(parse({ ...good, data: { ...good.data, after: { ...sampleFreeze, windows: 'none' } } })).toBe(false)
  expect(parse({ ...good, data: { trackRef: 7, before: null, after: sampleFreeze } })).toBe(false)
  report.record('history/format-validation', 'refused')
})

const restoreInto = async (json: string) => {
  const manifest = parseProjectManifest(json)
  const project = await createLocalProject(`Restored ${crypto.randomUUID()}`)
  const restored = { ...manifest, projectId: project.id }

  await importLocalProject(
    { ...createRestoredProjectEntry(restored), id: project.id },
    { entities: restored.entities, assets: restored.assets.map(({ cloudKey: _cloudKey, ...asset }) => asset), projectState: restored.projectState, syncState: [], externalPluginArtifacts: [] },
  )

  return project.id
}

test('a backup carries the record and the freeze asset, and a restored project keeps them protected', async () => {
  const seeded = await seedFrozenProject()
  await seeded.repository.updateTrack({ trackId: seeded.keys.id, pan: 0.4 })
  const json = JSON.stringify(await buildProjectManifest(seeded.projectId))
  const manifest = parseProjectManifest(json)

  expect(manifest.entities.filter((entity) => entity.kind === 'track-freeze').map((entity) => entity.id)).toEqual([seeded.keys.id])
  expect(manifest.assets.find((asset) => asset.id === seeded.asset.id)?.sourceKind).toBe('freeze')

  const restoredId = await restoreInto(json)
  expect(await listLocalTrackFreezes(restoredId)).toEqual([seeded.freeze])
  const db = await openLocalProjectDb(restoredId)
  expect((await db.get('assets', seeded.asset.id))?.sourceKind).toBe('freeze')
  const restoredTrack = await db.get('entities', ['track', seeded.keys.id])
  expect(restoredTrack?.value).toMatchObject({ pan: 0.4 })
  expect(await attempt(() => deleteLocalAsset(restoredId, seeded.asset.id))).toBe('asset-referenced')
  report.record('backup/round-trip', 'identical')
})

test('a backup without freezes and one with a corrupt record both restore', async () => {
  const seeded = await seedFrozenProject()
  const manifest = await buildProjectManifest(seeded.projectId)

  const withoutFreeze = { ...manifest, entities: manifest.entities.filter((entity) => entity.kind !== 'track-freeze') }
  expect(await listLocalTrackFreezes(await restoreInto(JSON.stringify({ ...withoutFreeze, entityCount: withoutFreeze.entities.length })))).toEqual([])
  report.record('backup/no-freeze-entities', 'restored')

  const corrupt = { ...manifest, entities: manifest.entities.map((entity) => entity.kind === 'track-freeze' ? { ...entity, value: { version: 1 } } : entity) }
  const restoredId = await restoreInto(JSON.stringify(corrupt))
  expect(await listLocalTrackFreezes(restoredId)).toEqual([])
  report.record('backup/corrupt-record', 'skipped')
})

test('the cloud backup validator accepts a freeze asset', () => {
  const assets = projectManifestValidator.fields.assets
  expect(assets.element.fields.sourceKind.members.map((member) => member.value)).toContain('freeze')
  report.record('backup/convex-validator', 'accepted')
})
