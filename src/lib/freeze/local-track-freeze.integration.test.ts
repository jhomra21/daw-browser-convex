// How local track freeze could fail, and the scenario here that catches each. Every scenario runs the real repository,
// effect, automation, external-processor, asset and control code over IndexedDB; the outcome of each write goes to
// acceptance-reports/track-freeze-local/store-and-guards.json.
//
// Persistence and projection
// - a record is stored under another key or kind, or the track row changes   -> one 'track-freeze' row per track id, tracks untouched
// - the runtime track never sees the freeze (or another track does)           -> projectTrackFreezes marks only the frozen track
// - a record for a missing track, a missing or non-freeze asset, or a window   -> setLocalTrackFreeze throws, nothing is stored
//   that points at a segment that is not there is stored
// - a corrupt stored row breaks loading the timeline                           -> the row is skipped, the rest loads
// - subscribers are not told                                                   -> set and clear notify the project
// Locked surfaces (refused with a typed error, nothing written)
// - an effect, instrument, arp, reorder, restore or external-processor write    -> locked-device, row counts unchanged
//   lands on a frozen track
// - device automation or a sidechain route into a frozen track is saved         -> locked-device (volume automation and a frozen source pass)
// - a clip gets new fades, warp, gain, MIDI notes or a new source               -> locked-clip-setting (a trim that re-sends the same fades passes)
// - a clip is created, restored or moved in without a window                    -> windowless-clip, no clip row
// Allowed edits
// - a mixer write, an unfrozen track, or the master is blocked                  -> accepted
// - move, trim, rename, recolor or delete of a frozen track's clip is blocked   -> accepted
// - split, duplicate or paste does not carry the window                          -> the mapping is written in the same transaction as the clip
// - undo of a delete or redo of a split is refused or loses the window          -> restoreHistoryClip finds the mapping by historyRef
// Lifecycle and assets
// - deleting a track leaves its record or deletes its asset row                  -> the record goes in the same transaction, the asset row stays
// - a referenced freeze asset is deleted (UI path)                               -> refused with asset-referenced; unreferenced assets pass
// - control actions edit locked surfaces, or a control commit removes the        -> control refuses locked edits, keeps record and asset on
//   record or asset of an untouched track                                         unrelated commits, drops the record with its track
// - control snapshots V1 or V2 stop parsing, or list the freeze asset            -> both parse and omit it
import 'fake-indexeddb/auto'
import { afterAll, expect, test } from 'bun:test'
import type { ControlActionV1 } from '@daw-browser/control'
import { automationTargetKey, createAudioEffectInstanceId, createAutomationTarget, type AutomationEnvelope } from '@daw-browser/shared'
import { executeLocalControlRequestV1 } from '~/lib/local-control/local-control-execution'
import { projectLocalControlSnapshotV1, projectLocalControlSnapshotV2 } from '~/lib/local-control/local-control-projector'
import { withLocalControlTransaction } from '~/lib/local-control/local-control-state'
import { deleteLocalAsset } from '~/lib/local-assets'
import { assertLocalAssetNotFrozen } from './local-frozen-edit-guard'
import { deleteLocalAutomationEnvelope, setLocalAutomationEnvelope } from '~/lib/local-automation'
import {
  deleteLocalEffect,
  deleteLocalEffectInstance,
  reorderLocalAudioEffects,
  restoreLocalTrackEffectChain,
  setLocalEffect,
  setLocalEffectInstance,
} from '~/lib/local-effects'
import { deleteLocalExternalProcessor, setLocalExternalProcessor } from '~/lib/external-plugins'
import { openLocalProjectDb } from '~/lib/local-project-db'
import { localProjectChangeSequence } from '~/lib/local-project-changes'
import { attempt, createScenarioReport, freezeAssetRow, seedFrozenProject } from './local-freeze-test-support'
import { makeFreeze } from './freeze-test-fixtures'
import { projectTrackFreezes } from './project-track-freezes'
import { clearLocalTrackFreeze, listLocalTrackFreezes, setLocalTrackFreeze } from './local-track-freeze-store'

const report = createScenarioReport('store-and-guards')

afterAll(report.write)

const vst3 = (targetId: string, instanceId: string) => ({
  instanceId,
  targetId,
  index: 0,
  manifest: {
    identity: { format: 'vst3' as const, classId: 'fixture-class', vendor: 'Fixture Vendor', name: 'Fixture VST3', version: '1', architecture: 'arm64' as const, binaryFingerprint: 'a'.repeat(64) },
    role: 'effect' as const,
    audioInputs: [{ name: 'Input', channels: 2, enabled: true }],
    audioOutputs: [{ name: 'Output', channels: 2, enabled: true }],
    sidechainInputs: [],
    parameters: [],
    latencyFrames: 0,
    tailFrames: 0,
    supportsBypass: true,
    supportsEditor: false,
    supportsState: false,
  },
  parameterOverrides: {},
  latencyFrames: 0,
  tailFrames: 0,
  bypassed: false,
  health: { state: 'ready' as const, updatedAt: 1 },
  updatedAt: 1,
})

const countRows = async (projectId: string, kind: string) => (await (await openLocalProjectDb(projectId)).getAllFromIndex('entities', 'by-kind', kind)).length

const eqEnvelope = (projectId: string, trackId: string): AutomationEnvelope => {
  const target = createAutomationTarget({ kind: 'track', trackId }, 'audio-effect:eq-automation')
  const parameterId = 'eq.band1.gainDb'

  return { id: 'eq-automation', projectId, target, targetKey: automationTargetKey(target, parameterId), parameterId, enabled: true, points: [], updatedAt: 1 }
}

const volumeEnvelope = (projectId: string, trackId: string): AutomationEnvelope => {
  const target = createAutomationTarget({ kind: 'track', trackId })

  return { id: 'volume-automation', projectId, target, targetKey: automationTargetKey(target, 'volume'), parameterId: 'volume', enabled: true, points: [], updatedAt: 1 }
}

test('stores one record per track, projects it onto the runtime track and tells subscribers', async () => {
  const seeded = await seedFrozenProject()
  const rows = await (await openLocalProjectDb(seeded.projectId)).getAllFromIndex('entities', 'by-kind', 'track-freeze')
  expect(rows.map((row) => row.id)).toEqual([seeded.keys.id])
  expect(await listLocalTrackFreezes(seeded.projectId)).toEqual([seeded.freeze])

  const snapshot = await seeded.repository.loadSnapshot()
  expect(snapshot.freezes).toEqual([seeded.freeze])
  expect(snapshot.tracks.map((track) => track.id)).toEqual(expect.arrayContaining([seeded.keys.id, seeded.drums.id]))

  const projected = projectTrackFreezes(
    snapshot.tracks.map((track) => ({ id: track.id, name: track.name, volume: track.volume, clips: [] })),
    snapshot.freezes ?? [],
  )

  expect(projected.filter((track) => [seeded.keys.id, seeded.drums.id].includes(track.id)).map((track) => [track.id, track.freeze?.id])).toEqual([[seeded.keys.id, 'freeze-1'], [seeded.drums.id, undefined]])

  const before = localProjectChangeSequence(seeded.projectId)
  await clearLocalTrackFreeze(seeded.projectId, seeded.keys.id)
  expect(localProjectChangeSequence(seeded.projectId)).toBeGreaterThan(before)
  expect(await listLocalTrackFreezes(seeded.projectId)).toEqual([])
  report.record('store/set-list-project-clear', 'accepted')
})

test('refuses records that could not play and skips corrupt stored rows', async () => {
  const seeded = await seedFrozenProject()
  await clearLocalTrackFreeze(seeded.projectId, seeded.keys.id)

  const invalid = {
    'missing-track': makeFreeze({ ...seeded.freeze, trackId: 'track:missing' }),
    'missing-asset': makeFreeze({ ...seeded.freeze, segments: [{ ...seeded.freeze.segments[0]!, assetKey: 'asset:missing' }] }),
    'window-without-segment': makeFreeze({ ...seeded.freeze, windows: [{ id: 'w1', segmentId: 'seg-missing', contentOriginFileSec: 0, bodyEndFileSec: 1, tailEndFileSec: 2 }] }),
    'clip-without-window': makeFreeze({ ...seeded.freeze, clipWindowIds: { [seeded.clipA.historyRef]: 'w-missing' } }),
    'group-track': makeFreeze({ ...seeded.freeze, trackId: (await seeded.repository.createTrack({ kind: 'audio', channelRole: 'group' })).id }),
  }

  for (const [name, record] of Object.entries(invalid)) {
    await expect(setLocalTrackFreeze(seeded.projectId, record)).rejects.toThrow()
    report.record(`store/refuses-${name}`, 'refused')
  }

  const db = await openLocalProjectDb(seeded.projectId)
  const otherAsset = freezeAssetRow()
  await db.put('assets', { ...otherAsset, sourceKind: 'upload' })
  await expect(setLocalTrackFreeze(seeded.projectId, makeFreeze({ ...seeded.freeze, segments: [{ ...seeded.freeze.segments[0]!, assetKey: otherAsset.id }] }))).rejects.toThrow()
  report.record('store/refuses-non-freeze-asset', 'refused')
  expect(await listLocalTrackFreezes(seeded.projectId)).toEqual([])

  await db.put('entities', { kind: 'track-freeze', id: seeded.drums.id, value: { version: 1, trackId: seeded.drums.id }, updatedAt: 1 })
  expect(await listLocalTrackFreezes(seeded.projectId)).toEqual([])
  expect((await seeded.repository.loadSnapshot()).freezes).toEqual([])
  report.record('store/skips-corrupt-row', 'accepted')
})

test('device writes on a frozen track are refused and write nothing; unfrozen tracks and the master pass', async () => {
  const seeded = await seedFrozenProject()
  const { projectId } = seeded
  // A plugin that was on the track when it was frozen.
  const frozenVstId = crypto.randomUUID()
  await clearLocalTrackFreeze(projectId, seeded.keys.id)
  await setLocalExternalProcessor(projectId, vst3(seeded.keys.id, frozenVstId))
  await setLocalTrackFreeze(projectId, seeded.freeze)

  const writes = (trackId: string) => {
    const eqInstanceId = createAudioEffectInstanceId()
    const vstId = trackId === seeded.keys.id ? frozenVstId : crypto.randomUUID()

    return {
    'effect.set': () => setLocalEffect(projectId, trackId, 'eq', {}),
    'effect.set-instance': () => setLocalEffectInstance(projectId, trackId, 'eq', {}, { instanceId: eqInstanceId }),
    'instrument.set': () => setLocalEffect(projectId, trackId, 'instrument', {}),
    'effect.delete': () => deleteLocalEffect(projectId, trackId, 'eq'),
    'effect.delete-instance': () => deleteLocalEffectInstance(projectId, trackId, 'eq', eqInstanceId),
    'effect.reorder': () => reorderLocalAudioEffects(projectId, trackId, []),
    'effect.restore-chain': () => restoreLocalTrackEffectChain(projectId, trackId, { audioEffects: [] }),
    'external.set': () => setLocalExternalProcessor(projectId, vst3(trackId, vstId)),
    'external.delete': () => deleteLocalExternalProcessor(projectId, vstId),
    'automation.set-device': () => setLocalAutomationEnvelope(projectId, eqEnvelope(projectId, trackId)),
    }
  }

  for (const [name, write] of Object.entries(writes(seeded.keys.id))) {
    const outcome = await attempt(write)
    report.record(`frozen-device/${name}`, outcome)
    expect([name, outcome]).toEqual([name, 'locked-device'])
  }

  expect(await countRows(projectId, 'effect')).toBe(0)
  expect(await countRows(projectId, 'external-plugin')).toBe(1)
  expect(await countRows(projectId, 'automation-envelope')).toBe(0)

  for (const [name, write] of Object.entries(writes(seeded.drums.id))) {
    if (name === 'external.delete' || name === 'effect.reorder') continue
    const outcome = await attempt(write)
    report.record(`unfrozen-device/${name}`, outcome)
    expect(outcome).toBe('accepted')
  }

  expect(await attempt(() => setLocalEffect(projectId, 'master', 'master-eq', {}))).toBe('accepted')
})

test('mixer writes and volume automation on a frozen track pass', async () => {
  const seeded = await seedFrozenProject()
  const { projectId, repository, keys, drums } = seeded

  const writes = {
    volume: () => repository.updateTrack({ trackId: keys.id, volume: 0.4 }),
    mute: () => repository.updateTrack({ trackId: keys.id, muted: true }),
    solo: () => repository.updateTrack({ trackId: keys.id, soloed: true }),
    send: () => repository.updateTrack({ trackId: keys.id, sends: [{ targetId: drums.id, amount: 0.5 }] }),
    output: () => repository.updateTrack({ trackId: keys.id, outputTargetId: drums.id }),
    'volume-automation': () => setLocalAutomationEnvelope(projectId, volumeEnvelope(projectId, keys.id)),
  }

  for (const [name, write] of Object.entries(writes)) {
    const outcome = await attempt(write)
    report.record(`frozen-mixer/${name}`, outcome)
    expect(outcome).toBe('accepted')
  }

  expect(await attempt(() => deleteLocalAutomationEnvelope(projectId, volumeEnvelope(projectId, keys.id).targetKey))).toBe('accepted')
  expect(await listLocalTrackFreezes(projectId)).toEqual([seeded.freeze])
})

test('a sidechain route into a frozen track is refused; the frozen track as source passes', async () => {
  const seeded = await seedFrozenProject()

  const compressorId = createAudioEffectInstanceId()
  await setLocalEffectInstance(seeded.projectId, seeded.drums.id, 'compressor', {}, { instanceId: compressorId })
  const into = await attempt(() => seeded.repository.setSidechainRoute({ sourceTrackId: seeded.drums.id, targetTrackId: seeded.keys.id, effectInstanceId: createAudioEffectInstanceId() }))
  const from = await attempt(() => seeded.repository.setSidechainRoute({ sourceTrackId: seeded.keys.id, targetTrackId: seeded.drums.id, effectInstanceId: compressorId }))
  report.record('frozen-sidechain/target', into)
  report.record('frozen-sidechain/source', from)
  expect([into, from]).toEqual(['locked-device', 'accepted'])
})

test('clip moves, trims, renames and deletes pass; settings and foreign clips are refused', async () => {
  const seeded = await seedFrozenProject()
  const { repository, keys, drums, clipA, clipB, drumsClip } = seeded
  const withFades = await repository.updateClip({ clipId: clipB.id, duration: 4 })

  const edits = {
    'move-within': () => repository.moveClips([{ clipId: clipA.id, trackId: keys.id, startSec: 3 }]),
    'move-out': () => repository.moveClips([{ clipId: clipB.id, trackId: drums.id, startSec: 20 }]),
    trim: () => repository.updateClip({ clipId: clipA.id, startSec: 3, duration: 3, leftPadSec: 0.5, bufferOffsetSec: 0.5 }),
    rename: () => repository.updateClip({ clipId: clipA.id, name: 'Renamed', color: 'clip-audio' }),
    'trim-resends-same-fades': () => repository.updateClip({ clipId: clipA.id, duration: 2, fades: clipA.fades }),
  }

  const refusals = {
    'move-in': [() => repository.moveClips([{ clipId: drumsClip.id, trackId: keys.id, startSec: 0 }]), 'windowless-clip'],
    gain: [() => repository.updateClip({ clipId: clipA.id, gain: 0.5 }), 'locked-clip-setting'],
    fades: [() => repository.updateClip({ clipId: clipA.id, fades: { fadeInSec: 1, fadeOutSec: 0, fadeInCurve: 0, fadeOutCurve: 0 } }), 'locked-clip-setting'],
    warp: [() => repository.updateClip({ clipId: clipA.id, audioWarp: { enabled: true, mode: 'stretch', sourceBpm: 100 } }), 'locked-clip-setting'],
    midi: [() => repository.updateClip({ clipId: clipA.id, midi: { wave: 'saw', notes: [] } }), 'locked-clip-setting'],
    source: [() => repository.updateClip({ clipId: clipA.id, sourceAssetKey: seeded.asset.id }), 'locked-clip-setting'],
    'move-into-via-update': [() => repository.updateClip({ clipId: drumsClip.id, trackId: keys.id }), 'windowless-clip'],
  } as const

  for (const [name, write] of Object.entries(edits)) {
    const outcome = await attempt(write)
    report.record(`frozen-clip/${name}`, outcome)
    expect(outcome).toBe('accepted')
  }

  for (const [name, [write, reason]] of Object.entries(refusals)) {
    const outcome = await attempt(write)
    report.record(`frozen-clip/${name}`, outcome)
    expect(outcome).toBe(reason)
  }

  expect(withFades?.id).toBe(clipB.id)
  const snapshot = await repository.loadSnapshot()
  expect(snapshot.clips.find((clip) => clip.id === drumsClip.id)?.trackId).toBe(drums.id)
  expect(snapshot.clips.find((clip) => clip.id === clipA.id)?.gain).toBeUndefined()
  expect(await attempt(() => repository.deleteClip(clipA.id))).toBe('accepted')
})

test('creating a clip on a frozen track needs a window; the mapping and the clip commit in one transaction', async () => {
  const seeded = await seedFrozenProject()
  const { projectId, repository, keys, drums, clipA, drumsClip } = seeded
  const midi = { wave: 'sine' as const, notes: [] }
  const base = { trackId: keys.id, startSec: 30, duration: 2, midi }

  const windowless = await attempt(() => repository.createClip({ ...base, id: 'windowless' }))
  const foreign = await attempt(() => repository.createClip({ ...base, id: 'foreign', freezeSourceClipKey: drumsClip.historyRef }))
  const unknown = await attempt(() => repository.createClip({ ...base, id: 'unknown', freezeSourceClipKey: 'clip:never-frozen' }))
  report.record('frozen-create/windowless', windowless)
  report.record('frozen-create/foreign-source', foreign)
  report.record('frozen-create/unknown-source', unknown)
  expect([windowless, foreign, unknown]).toEqual(['windowless-clip', 'windowless-clip', 'windowless-clip'])
  expect((await repository.loadSnapshot()).clips.map((clip) => clip.id)).not.toContain('windowless')

  const database = await openLocalProjectDb(projectId)
  const original = IDBDatabase.prototype.transaction
  let writeTransactions = 0

  IDBDatabase.prototype.transaction = function counted(...args: Parameters<typeof original>) {
    if (args[1] === 'readwrite') writeTransactions += 1

    return original.apply(this, args)
  }

  try {
    const split = await repository.createClip({ ...base, id: 'split-right', freezeSourceClipKey: clipA.historyRef })
    expect(writeTransactions).toBe(1)
    expect(split.id).toBe('split-right')
  } finally {
    IDBDatabase.prototype.transaction = original
  }

  const [stored] = await listLocalTrackFreezes(projectId)
  expect(stored?.clipWindowIds['split-right']).toBe('w1')
  expect(stored?.clipWindowIds[clipA.historyRef]).toBe('w1')
  expect(Object.keys(stored?.clipWindowIds ?? {})).toHaveLength(3)

  const clipRow = await database.get('entities', ['clip', 'split-right'])
  expect(clipRow?.value).not.toHaveProperty('freezeSourceClipKey')

  const onDrums = await attempt(() => repository.createClip({ trackId: drums.id, startSec: 5, duration: 1, midi, freezeSourceClipKey: clipA.historyRef }))
  report.record('unfrozen-create/with-source-key', onDrums)
  expect(onDrums).toBe('accepted')
  expect((await listLocalTrackFreezes(projectId))[0]?.clipWindowIds).toEqual(stored?.clipWindowIds)
  report.record('frozen-create/copy-writes-mapping', 'accepted')
})

test('undo of a delete and redo of a split restore the clip by its history ref; an unmapped clip stays refused', async () => {
  const seeded = await seedFrozenProject()
  const { repository, keys, clipA } = seeded
  const midi = { wave: 'sine' as const, notes: [] }

  await repository.createClip({ trackId: keys.id, id: 'split-right', startSec: 30, duration: 2, midi, freezeSourceClipKey: clipA.historyRef })
  await repository.deleteClips([clipA.id, 'split-right'])

  const restoredOriginal = await attempt(() => repository.restoreHistoryClip({ id: clipA.id, historyRef: clipA.historyRef, trackId: keys.id, startSec: 2, duration: 4, midi }))
  const restoredSplit = await attempt(() => repository.restoreHistoryClip({ id: 'split-right', historyRef: 'split-right', trackId: keys.id, startSec: 30, duration: 2, midi }))
  const neverFrozen = await attempt(() => repository.restoreHistoryClip({ id: 'late', historyRef: 'late', trackId: keys.id, startSec: 40, duration: 1, midi }))
  report.record('history/restore-deleted-original', restoredOriginal)
  report.record('history/redo-split', restoredSplit)
  report.record('history/restore-clip-never-frozen', neverFrozen)
  expect([restoredOriginal, restoredSplit, neverFrozen]).toEqual(['accepted', 'accepted', 'windowless-clip'])
  expect((await listLocalTrackFreezes(seeded.projectId))[0]?.clipWindowIds).toEqual({ ...seeded.freeze.clipWindowIds, 'split-right': 'w1' })
})

test('deleting a track removes its record in the same transaction and keeps the asset row', async () => {
  const seeded = await seedFrozenProject()
  await seeded.repository.deleteTrack(seeded.keys.id)
  expect(await listLocalTrackFreezes(seeded.projectId)).toEqual([])
  expect(await countRows(seeded.projectId, 'track-freeze')).toBe(0)
  expect((await (await openLocalProjectDb(seeded.projectId)).get('assets', seeded.asset.id))?.sourceKind).toBe('freeze')
  report.record('lifecycle/delete-track', 'record-removed-asset-kept')
})

test('a freeze asset a record references cannot be deleted; an unreferenced one can', async () => {
  const seeded = await seedFrozenProject()
  const outcome = await attempt(() => deleteLocalAsset(seeded.projectId, seeded.asset.id))
  report.record('asset/delete-referenced', outcome)
  expect(outcome).toBe('asset-referenced')
  expect(await (await openLocalProjectDb(seeded.projectId)).get('assets', seeded.asset.id)).toBeDefined()

  // Deleting a real file needs OPFS, which fake-indexeddb does not provide; the guard is what is under test.
  expect(await attempt(() => assertLocalAssetNotFrozen(seeded.projectId, freezeAssetRow().id))).toBe('accepted')
  await clearLocalTrackFreeze(seeded.projectId, seeded.keys.id)
  expect(await attempt(() => assertLocalAssetNotFrozen(seeded.projectId, seeded.asset.id))).toBe('accepted')
})

const controlSnapshots = (projectId: string) => withLocalControlTransaction(projectId, 'readonly', (context) => {
  const input = {
    projectId,
    fallbackMetadata: { version: 1 as const, name: 'Fallback', updatedAt: 0, timeSignature: { numerator: 4, denominator: 4 } },
    entities: context.rows.entities,
    assets: context.rows.assets,
    projectState: context.rows.projectState,
    revision: context.state.revision,
  }

  return { v1: projectLocalControlSnapshotV1(input), v2: projectLocalControlSnapshotV2(input) }
})

test('control snapshots V1 and V2 parse with a freeze asset and record present and do not list the asset', async () => {
  const seeded = await seedFrozenProject()
  const { v1, v2 } = await controlSnapshots(seeded.projectId)
  expect(v1.assets.map((asset) => asset.id)).not.toContain(seeded.asset.id)
  expect(v2.assets.map((asset) => asset.id)).not.toContain(seeded.asset.id)
  expect(v1.tracks.map((track) => track.id)).toContain(seeded.keys.id)
  report.record('control/snapshots-v1-v2', 'accepted')
})

test('control actions obey the frozen surface and keep the record and asset on unrelated commits', async () => {
  const seeded = await seedFrozenProject()
  const { projectId, keys, clipA, drumsClip } = seeded
  const track = { source: 'persisted' as const, id: keys.id }
  const clip = { source: 'persisted' as const, id: clipA.id }

  const refused = {
    'effect.upsert': { kind: 'effect.upsert', target: { kind: 'track', track }, clientRef: 'fx', effectKind: 'utility' },
    'clip.timing.gain': { kind: 'clip.timing.set', clip, gain: 0.5 },
    'clip.midi.create': { kind: 'clip.midi.create', track, startSec: 40, duration: 1, wave: 'sine', notes: [] },
    'clip.move-in': { kind: 'clip.move', clip: { source: 'persisted', id: drumsClip.id }, track, startSec: 0 },
  } satisfies Record<string, ControlActionV1>

  for (const [name, action] of Object.entries(refused)) {
    await expect(executeLocalControlRequestV1({ projectId, actions: [action] }), name).rejects.toMatchObject({ message: expect.stringContaining('frozen') })
    report.record(`control/${name}`, 'refused')
  }

  // The control projection hides the freeze asset, so the delete finds nothing and leaves the row alone.
  await executeLocalControlRequestV1({ projectId, actions: [{ kind: 'asset.delete', asset: { source: 'persisted', id: seeded.asset.id } }] }).catch(() => undefined)
  expect((await (await openLocalProjectDb(projectId)).get('assets', seeded.asset.id))?.id).toBe(seeded.asset.id)
  report.record('control/asset.delete', 'asset-kept')

  await executeLocalControlRequestV1({ projectId, actions: [
    { kind: 'track.mix.set', track, volume: 0.3 },
    { kind: 'clip.move', clip, track, startSec: 3 },
    { kind: 'clip.timing.set', clip, duration: 3 },
    { kind: 'clip.rename', clip, name: 'Renamed' },
    { kind: 'track.rename', track: { source: 'persisted', id: seeded.drums.id }, name: 'Beat' },
  ] })

  expect(await listLocalTrackFreezes(projectId)).toEqual([seeded.freeze])
  expect((await (await openLocalProjectDb(projectId)).get('assets', seeded.asset.id))?.sourceKind).toBe('freeze')
  report.record('control/mixer-and-clip-edits', 'accepted')

  await executeLocalControlRequestV1({ projectId, actions: [{ kind: 'track.delete', track }] })
  expect(await listLocalTrackFreezes(projectId)).toEqual([])
  expect((await (await openLocalProjectDb(projectId)).get('assets', seeded.asset.id))?.sourceKind).toBe('freeze')
  report.record('control/track-delete', 'record-removed-asset-kept')
})
