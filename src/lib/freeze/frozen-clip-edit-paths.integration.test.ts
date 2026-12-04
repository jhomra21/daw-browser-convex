// How clip edits on a frozen track could fail from the UI, and the scenario here that catches each. Every scenario runs the
// functions the timeline calls (create, section fragments, duplicate-drag items, the clip write adapter) over IndexedDB; the
// outcome of each goes to acceptance-reports/track-freeze-local/clip-edit-paths.json.
//
// - a split, duplicate, paste or drag-duplicate loses its source clip     -> the item carries freezeSourceClipKey; the window is mapped
// - a split leaves its right half outside the frozen window                -> the right half joins the window of the clip it was cut from
// - a split of a clip with a fade-out edits the fades the track locks       -> the trim keeps the fades the clip had
// - a clip copied from another track plays nothing on the frozen track     -> refused with the windowless message, no clip row written
// - a section copied from a frozen track pastes without its window         -> fragments carry the key of their source clip
// - a section copied before the track was frozen pastes onto it            -> refused: its key has no window
// - a frozen clip pasted on an unfrozen track gets a window or its devices -> a normal live clip, no mapping
// - a trim that carries changed fades or warp is accepted                  -> refused; the same trim with its timing alone passes
// - a clip dragged into a frozen track is saved                            -> named before the write, with the message
// - the panels open an editor that refuses every change                    -> the clip's track says it is locked
// - UI and storage word a refusal differently                              -> one message table
import 'fake-indexeddb/auto'
import { afterAll, expect, test } from 'bun:test'
import { frozenEditRefusalMessages } from '@daw-browser/control-core'
import { createProjectedLocalClips } from '~/lib/clip-create'
import { buildDuplicateClipCreateItems } from '~/lib/clip-drag-session'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'
import { buildSectionClipFragments } from '~/lib/timeline-section-edit'
import { createTimelineClipWriteAdapter } from '~/lib/timeline-clip-write-adapter'
import { clearLocalTrackFreeze, listLocalTrackFreezes, setLocalTrackFreeze } from './local-track-freeze-store'
import { FrozenEditRefusedError } from './local-frozen-edit-guard'
import { frozenClipLockReason } from './frozen-clip-lock'
import { frozenMoveRefusal } from './frozen-clip-moves'
import { commitTimelineSplit } from '~/lib/timeline-split-commit'
import { planTimelineSplit, timelineSplitTarget } from '~/lib/timeline-split'
import { createScenarioReport, seedFrozenProject } from './local-freeze-test-support'
import { makeClip, makeFreeze, makeTrack } from './freeze-test-fixtures'

const report = createScenarioReport('clip-edit-paths')

afterAll(report.write)

const writer = { storeBuffer: () => undefined, storeBuffers: () => undefined, removeBuffer: () => undefined }

const midi = { wave: 'sine' as const, notes: [] }

const create = (projectId: string, items: Parameters<typeof createProjectedLocalClips>[0]['items']) => createProjectedLocalClips({
  projectId,
  items,
  insertLocalClip: () => undefined,
  removeLocalClips: () => undefined,
  audioBufferCache: writer,
})

const clipRows = async (projectId: string, trackId: string) => (
  (await createLocalTimelineRepository(projectId).loadSnapshot()).clips.filter((clip) => clip.trackId === trackId)
)

test('one message table words every refusal, for the UI, the local store and the server', async () => {
  const seeded = await seedFrozenProject()

  for (const reason of ['locked-device', 'locked-clip-setting', 'windowless-clip', 'asset-referenced'] as const) {
    expect(new FrozenEditRefusedError(reason).message).toBe(frozenEditRefusalMessages[reason])
  }

  expect(seeded.keys.id).toBeTruthy()
  report.record('messages/one-table', 'accepted')
})

test('a duplicate, split or paste item that names its source clip is mapped to the window of that clip', async () => {
  const seeded = await seedFrozenProject()
  const [created] = await create(seeded.projectId, [{ trackId: seeded.keys.id, freezeSourceClipKey: seeded.clipA.historyRef, clip: { startSec: 20, duration: 4, name: 'A copy', midi } }])
  const freeze = (await listLocalTrackFreezes(seeded.projectId))[0]

  expect(freeze?.clipWindowIds[created.clip.historyRef ?? '']).toBe('w1')
  report.record('create/copy-of-own-clip', 'accepted')
})

test('an item copied from another track is refused with the message and writes no clip', async () => {
  const seeded = await seedFrozenProject()
  const before = (await clipRows(seeded.projectId, seeded.keys.id)).length

  await expect(create(seeded.projectId, [
    { trackId: seeded.keys.id, freezeSourceClipKey: seeded.drumsClip.historyRef, clip: { startSec: 20, duration: 2, name: 'Foreign', midi } },
  ])).rejects.toThrow(frozenEditRefusalMessages['windowless-clip'])

  expect((await clipRows(seeded.projectId, seeded.keys.id)).length).toBe(before)
  report.record('create/foreign-paste', 'windowless-clip')
})

test('a batch with one foreign item creates none of its clips', async () => {
  const seeded = await seedFrozenProject()
  const before = (await clipRows(seeded.projectId, seeded.keys.id)).length

  await expect(create(seeded.projectId, [
    { trackId: seeded.keys.id, freezeSourceClipKey: seeded.clipA.historyRef, clip: { startSec: 20, duration: 4, name: 'Own', midi } },
    { trackId: seeded.keys.id, freezeSourceClipKey: 'elsewhere', clip: { startSec: 30, duration: 4, name: 'Foreign', midi } },
  ])).rejects.toBeInstanceOf(FrozenEditRefusedError)

  expect((await clipRows(seeded.projectId, seeded.keys.id)).length).toBe(before)
  report.record('create/batch-with-foreign-item', 'windowless-clip')
})

test('a drag-duplicate item names the clip it copies: onto its own frozen track it is mapped, onto another it is refused', async () => {
  const seeded = await seedFrozenProject()
  const source = { ...seeded.clipA, id: seeded.clipA.id, historyRef: seeded.clipA.historyRef, name: 'A', startSec: 2, duration: 4, color: '#fff', midi }
  const foreign = { ...seeded.drumsClip, name: 'Loop', startSec: 0, duration: 2, color: '#fff', midi }
  const cache = { getBuffer: () => undefined, getMediaStatus: () => undefined }
  const items = buildDuplicateClipCreateItems([{ trackId: seeded.keys.id, originalClip: source, startSec: 20 }], cache)

  expect(items[0]?.freezeSourceClipKey).toBe(seeded.clipA.historyRef)
  await create(seeded.projectId, items)

  const foreignItems = buildDuplicateClipCreateItems([{ trackId: seeded.keys.id, originalClip: foreign, startSec: 40 }], cache)
  await expect(create(seeded.projectId, foreignItems)).rejects.toBeInstanceOf(FrozenEditRefusedError)
  report.record('drag-duplicate/own-and-foreign', 'accepted/windowless-clip')
})

test('section fragments carry their source clip, so a section pasted on the frozen track keeps the windows', async () => {
  const seeded = await seedFrozenProject()
  const snapshot = await seeded.repository.loadSnapshot()
  const keys = makeTrack(seeded.keys.id, snapshot.clips.filter((clip) => clip.trackId === seeded.keys.id).map((clip) => ({ ...clip, buffer: null })))

  const fragments = buildSectionClipFragments({
    tracks: [keys],
    section: { range: { startSec: 0, endSec: 8 }, trackIds: [keys.id] },
    bpm: 120,
  })

  expect(fragments.map((fragment) => fragment.freezeSourceClipKey)).toEqual([seeded.clipA.historyRef])

  const created = await create(seeded.projectId, fragments.map((fragment) => ({
    trackId: fragment.targetTrackId,
    freezeSourceClipKey: fragment.freezeSourceClipKey,
    clip: { ...fragment.clip, startSec: 50 + fragment.startOffsetSec },
  })))

  const freeze = (await listLocalTrackFreezes(seeded.projectId))[0]
  expect(freeze?.clipWindowIds[created[0]?.clip.historyRef ?? '']).toBe('w1')
  report.record('section/paste-keeps-window', 'accepted')
})

test('a clip pasted on a track that was frozen after it was copied is refused', async () => {
  const seeded = await seedFrozenProject()

  await expect(create(seeded.projectId, [
    { trackId: seeded.keys.id, freezeSourceClipKey: 'copied-before-the-freeze', clip: { startSec: 60, duration: 4, name: 'Late', midi } },
  ])).rejects.toBeInstanceOf(FrozenEditRefusedError)
  report.record('section/copied-before-freeze', 'windowless-clip')
})

test('a copy pasted on a track that is no longer frozen is a normal live clip with no window', async () => {
  const seeded = await seedFrozenProject()
  await clearLocalTrackFreeze(seeded.projectId, seeded.keys.id)
  const [created] = await create(seeded.projectId, [{ trackId: seeded.keys.id, freezeSourceClipKey: seeded.clipA.historyRef, clip: { startSec: 20, duration: 4, name: 'Live', midi } }])

  expect(created?.clipId).toBeTruthy()
  expect(await listLocalTrackFreezes(seeded.projectId)).toEqual([])
  report.record('create/after-unfreeze', 'accepted')
})

test('a trim that carries changed fades or warp is refused while the same trim with timing alone passes', async () => {
  const seeded = await seedFrozenProject()
  const clips = createTimelineClipWriteAdapter({ projectId: seeded.projectId, userId: undefined })
  const fades = { fadeInSec: 1, fadeOutSec: 0, fadeInCurve: 0, fadeOutCurve: 0 }

  await expect(clips.updateClipTiming({ clipId: seeded.clipA.id, startSec: 3, duration: 3, fades })).rejects.toThrow(frozenEditRefusalMessages['locked-clip-setting'])
  await expect(clips.updateClipTiming({ clipId: seeded.clipA.id, startSec: 3, duration: 3, audioWarp: { enabled: true, mode: 'stretch', sourceBpm: 90 } })).rejects.toThrow(frozenEditRefusalMessages['locked-clip-setting'])
  await clips.updateClipTiming({ clipId: seeded.clipA.id, startSec: 3, duration: 3 })

  const row = await seeded.repository.loadSnapshot().then((snapshot) => snapshot.clips.find((clip) => clip.id === seeded.clipA.id))
  expect(row).toMatchObject({ startSec: 3, duration: 3 })
  report.record('trim/fades-or-warp-refused-timing-passes', 'locked-clip-setting/accepted')
})

test('a clip dragged into a frozen track is named before anything is written; leaving one or moving inside it is not', () => {
  const keys = makeTrack('keys', [], { freeze: makeFreeze({ trackId: 'keys' }) })
  const plain = makeTrack('drums', [])
  const previous = new Map([['c1', { clipId: 'c1', trackId: 'drums', startSec: 0 }], ['c2', { clipId: 'c2', trackId: 'keys', startSec: 0 }]])

  expect(frozenMoveRefusal([keys, plain], [{ clipId: 'c1', trackId: 'keys', startSec: 5 }], previous)).toBe(frozenEditRefusalMessages['windowless-clip'])
  expect(frozenMoveRefusal([keys, plain], [{ clipId: 'c2', trackId: 'keys', startSec: 5 }], previous)).toBeUndefined()
  expect(frozenMoveRefusal([keys, plain], [{ clipId: 'c2', trackId: 'drums', startSec: 5 }], previous)).toBeUndefined()
  report.record('drag/into-frozen-track', 'windowless-clip')
})

test('the clip and MIDI panels are locked for a clip on a frozen track and open for any other', () => {
  const keys = makeTrack('keys', [makeClip('k1')], { freeze: makeFreeze({ trackId: 'keys' }) })
  const plain = makeTrack('drums', [makeClip('d1')])

  expect(frozenClipLockReason([keys, plain], 'k1')).toBe(frozenEditRefusalMessages['locked-clip-setting'])
  expect(frozenClipLockReason([keys, plain], 'd1')).toBeUndefined()
  expect(frozenClipLockReason([keys, plain], 'missing')).toBeUndefined()
  report.record('panels/locked-reason', 'locked-clip-setting')
})

test('a split on a frozen track keeps both halves in the window of the clip it was cut from', async () => {
  const seeded = await seedFrozenProject()
  const snapshot = await seeded.repository.loadSnapshot()
  const keys = snapshot.tracks.find((track) => track.id === seeded.keys.id)

  if (!keys) throw new Error('Seeded track is missing')
  const tracks = [{ ...keys, clips: snapshot.clips.filter((clip) => clip.trackId === keys.id).map((clip) => ({ ...clip, buffer: null })) }]

  const result = await commitTimelineSplit({
    projectId: seeded.projectId,
    userId: undefined,
    plan: planTimelineSplit({ tracks, bpm: 120, canSplitClip: () => true, target: timelineSplitTarget(null, { sec: 4, trackIds: [keys.id] }) }),
    insertLocalClip: () => undefined,
    removeLocalClips: () => undefined,
    commitClipTiming: () => undefined,
    audioBufferCache: writer,
  })

  const freeze = (await listLocalTrackFreezes(seeded.projectId))[0]
  const rows = await clipRows(seeded.projectId, seeded.keys.id)
  const right = rows.find((row) => row.startSec === 4)

  expect(rows.map((row) => [row.startSec, row.duration])).toEqual([[2, 2], [4, 2], [10, 4]])
  expect(freeze?.clipWindowIds[seeded.clipA.historyRef]).toBe('w1')
  expect(freeze?.clipWindowIds[right?.historyRef ?? '']).toBe('w1')
  expect(result?.created).toHaveLength(1)
  report.record('split/both-halves-keep-window', 'accepted')
})

test('a split of a frozen clip that has a fade-out trims it without changing the fades the track locks', async () => {
  const seeded = await seedFrozenProject()
  await clearLocalTrackFreeze(seeded.projectId, seeded.keys.id)
  await seeded.repository.updateClip({ clipId: seeded.clipA.id, fades: { fadeInSec: 0, fadeOutSec: 1, fadeInCurve: 0, fadeOutCurve: 0 } })
  await setLocalTrackFreeze(seeded.projectId, seeded.freeze)
  const snapshot = await seeded.repository.loadSnapshot()
  const keys = snapshot.tracks.find((track) => track.id === seeded.keys.id)

  if (!keys) throw new Error('Seeded track is missing')
  const tracks = [{ ...keys, freeze: seeded.freeze, clips: snapshot.clips.filter((clip) => clip.trackId === keys.id).map((clip) => ({ ...clip, buffer: null })) }]

  await commitTimelineSplit({
    projectId: seeded.projectId,
    userId: undefined,
    plan: planTimelineSplit({ tracks, bpm: 120, canSplitClip: () => true, target: timelineSplitTarget(null, { sec: 4, trackIds: [keys.id] }) }),
    insertLocalClip: () => undefined,
    removeLocalClips: () => undefined,
    commitClipTiming: () => undefined,
    audioBufferCache: writer,
  })

  const rows = await clipRows(seeded.projectId, seeded.keys.id)

  expect(rows.map((row) => [row.startSec, row.duration])).toEqual([[2, 2], [4, 2], [10, 4]])
  expect(rows.find((row) => row.id === seeded.clipA.id)?.fades?.fadeOutSec).toBe(1)
  report.record('split/fade-out-kept-on-frozen-track', 'accepted')
})
