// Consolidate writes the merged clips and deletes their sources as one user command: one history entry that one undo reverses.
// Local projects run over IndexedDB with the real history replay; cloud projects run the one shared operation against a fake publisher.
import 'fake-indexeddb/auto'
import { expect, test } from 'bun:test'
import { parseSharedTimelineOperation, type JsonValue } from '@daw-browser/shared'
import type { Track } from '@daw-browser/timeline-core/types'
import { installFetch } from '~/test-support/install-fetch'
import { convexApi, convexClient } from '~/lib/convex'
import { createLocalProject } from '~/lib/local-project-db'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'
import { FrozenEditRefusedError } from '~/lib/freeze/local-frozen-edit-guard'
import { seedFrozenProject } from '~/lib/freeze/local-freeze-test-support'
import type { RuntimeTrack } from '~/lib/timeline-runtime-types'
import { execRedo, execUndo } from '~/lib/undo/exec'
import { planMidiConsolidate } from './timeline-consolidate'
import { commitTimelineConsolidate } from './timeline-consolidate-commit'

const BPM = 120
const writer = { storeBuffer: () => undefined, storeBuffers: () => undefined, removeBuffer: () => undefined }
const noop = () => undefined

const rowTracks = async (projectId: string): Promise<RuntimeTrack[]> => {
  const snapshot = await createLocalTimelineRepository(projectId).loadSnapshot()

  return snapshot.tracks.map((track) => ({
    ...track,
    clips: snapshot.clips.filter((clip) => clip.trackId === track.id).map((clip) => ({ ...clip, buffer: null })),
  }))
}

const clipRows = async (projectId: string, trackId: string) => (
  (await createLocalTimelineRepository(projectId).loadSnapshot()).clips
    .filter((clip) => clip.trackId === trackId)
    .sort((left, right) => left.startSec - right.startSec)
)

const seed = async () => {
  const project = await createLocalProject(`Consolidate ${crypto.randomUUID()}`)
  const repository = createLocalTimelineRepository(project.id)
  const keys = await repository.createTrack({ kind: 'instrument', name: 'Keys' })
  const note = (id: string, beat: number) => ({ id, beat, length: 1, pitch: 60 })
  const first = await repository.createClip({ trackId: keys.id, startSec: 2, duration: 2, name: 'First', midi: { wave: 'sine', notes: [note('n1', 0)] } })
  const second = await repository.createClip({ trackId: keys.id, startSec: 6, duration: 2, name: 'Second', midi: { wave: 'sine', notes: [note('n2', 1)] }, midiOffsetBeats: 0 })

  return { projectId: project.id, keys, first, second }
}

const runDeps = (projectId: string, getTracks: () => Track[]) => ({
  convexClient,
  convexApi,
  getTracks,
  getHistoryEntries: () => [],
  projectId,
  userId: 'local',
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

const consolidateLocal = async (projectId: string, tracks: RuntimeTrack[], selected: string[]) => {
  const inserted: string[] = []
  const removed: string[] = []

  const result = await commitTimelineConsolidate({
    projectId,
    userId: undefined,
    tracks,
    plan: planMidiConsolidate({ tracks, bpm: BPM, canEditClip: () => true, selectedClipIds: new Set(selected), range: null }).plan,
    insertLocalClip: (_trackId, clip) => { inserted.push(clip.id) },
    removeLocalClips: (clipIds) => { removed.push(...clipIds) },
    audioBufferCache: writer,
  })

  return { result, inserted, removed }
}

test('a local consolidate writes one merged clip, deletes the sources and projects both changes', async () => {
  const seeded = await seed()
  const { result, inserted, removed } = await consolidateLocal(seeded.projectId, await rowTracks(seeded.projectId), [seeded.first.id, seeded.second.id])
  const rows = await clipRows(seeded.projectId, seeded.keys.id)

  expect(rows.map((row) => [row.startSec, row.duration])).toEqual([[2, 6]])
  expect(rows[0]?.midi?.notes.map((note) => [note.id, note.beat])).toEqual([['n1', 0], ['n2', 9]])
  expect(inserted).toEqual([rows[0]?.id ?? ''])
  expect(removed.sort()).toEqual([seeded.first.id, seeded.second.id].sort())
  expect(result?.consolidated.map((item) => item.clipId)).toEqual([rows[0]?.id ?? ''])
})

test('one history entry holds the create and the delete, and one undo restores both sources', async () => {
  const seeded = await seed()
  const before = await clipRows(seeded.projectId, seeded.keys.id)
  const { result } = await consolidateLocal(seeded.projectId, await rowTracks(seeded.projectId), [seeded.first.id, seeded.second.id])
  const entry = result?.entry

  if (entry?.type !== 'section-edit') throw new Error('Expected a section-edit entry')
  expect(entry.data.entries.map((child) => child.type)).toEqual(['clip-create', 'clip-delete'])

  const merged = await rowTracks(seeded.projectId)
  await execUndo(entry, runDeps(seeded.projectId, () => merged))
  const undone = await clipRows(seeded.projectId, seeded.keys.id)
  expect(undone.map((row) => [row.startSec, row.duration, row.name])).toEqual(before.map((row) => [row.startSec, row.duration, row.name]))

  const restored = await rowTracks(seeded.projectId)
  await execRedo(entry, runDeps(seeded.projectId, () => restored))
  expect((await clipRows(seeded.projectId, seeded.keys.id)).map((row) => [row.startSec, row.duration])).toEqual([[2, 6]])
})

test('a local consolidate on a frozen track is refused before anything is written', async () => {
  const seeded = await seedFrozenProject()
  const tracks = (await rowTracks(seeded.projectId)).filter((track) => track.id === seeded.keys.id)
  const plan = planMidiConsolidate({ tracks, bpm: BPM, canEditClip: () => true, selectedClipIds: new Set([seeded.clipA.id, seeded.clipB.id]), range: null }).plan

  await expect(commitTimelineConsolidate({
    projectId: seeded.projectId, userId: undefined, tracks, plan, insertLocalClip: noop, removeLocalClips: noop, audioBufferCache: writer,
  })).rejects.toBeInstanceOf(FrozenEditRefusedError)

  expect((await clipRows(seeded.projectId, seeded.keys.id)).map((row) => row.id)).toEqual([seeded.clipA.id, seeded.clipB.id])
})

const cloudTracks = (): RuntimeTrack[] => [{
  id: 'track-1',
  name: 'Keys',
  volume: 0.8,
  kind: 'instrument',
  clips: [
    { id: 'clip-1', historyRef: 'ref-1', name: 'A', buffer: null, startSec: 2, duration: 2, color: '#fff', midi: { wave: 'sine', notes: [{ id: 'n1', beat: 0, length: 1, pitch: 60 }] } },
    { id: 'clip-2', historyRef: 'ref-2', name: 'B', buffer: null, startSec: 6, duration: 2, color: '#fff', midi: { wave: 'sine', notes: [] } },
  ],
}]

const consolidateCloud = (respond: (operation: JsonValue) => Response | Promise<Response>) => {
  const inserted: string[] = []
  const removed: string[] = []
  const bodies: JsonValue[] = []

  const restoreFetch = installFetch(async (_url, init) => {
    const body: JsonValue = JSON.parse(init?.body?.toString() ?? 'null')
    bodies.push(body)

    return await respond(body)
  })

  const tracks = cloudTracks()

  const run = commitTimelineConsolidate({
    projectId: `project-cloud-${crypto.randomUUID()}`,
    userId: 'user-1',
    tracks,
    plan: planMidiConsolidate({ tracks, bpm: BPM, canEditClip: () => true, selectedClipIds: new Set(['clip-1', 'clip-2']), range: null }).plan,
    insertLocalClip: (_trackId, clip) => { inserted.push(clip.id) },
    removeLocalClips: (clipIds) => { removed.push(...clipIds) },
    audioBufferCache: writer,
  }).finally(restoreFetch)

  return { run, inserted, removed, bodies }
}

const applied = { createdIds: ['clip-3'], recoveries: [{ sourceClipId: 'clip-1', recoveryId: 'rec-1' }, { sourceClipId: 'clip-2', recoveryId: 'rec-2' }] }

test('a cloud consolidate publishes the create and the delete as one operation, then projects them', async () => {
  const { run, inserted, removed, bodies } = consolidateCloud(() => new Response(JSON.stringify(applied), { status: 200 }))
  const result = await run

  expect(bodies).toHaveLength(1)
  const operation = parseSharedTimelineOperation(bodies[0] ?? null)

  if (operation?.kind !== 'clips.consolidate') throw new Error('Expected one clips.consolidate operation')
  expect(operation.payload.operationId).toBeTruthy()
  expect(operation.payload.consolidations).toHaveLength(1)
  expect(operation.payload.consolidations[0]?.sources.map((source) => [source.clipId, source.startSec, source.duration, source.midiDigest.length])).toEqual([['clip-1', 2, 2, 64], ['clip-2', 6, 2, 64]])
  expect(operation.payload.consolidations[0]?.creates).toHaveLength(1)
  expect(operation.payload.consolidations[0]?.creates[0]).toMatchObject({ trackId: 'track-1', startSec: 2, duration: 6, clipKind: 'midi' })
  expect(inserted).toEqual(['clip-3'])
  expect(removed).toEqual(['clip-1', 'clip-2'])

  const entry = result?.entry
  expect(entry?.type).toBe('section-edit')

  if (entry?.type !== 'section-edit') throw new Error('Expected a section-edit entry')
  const deletion = entry.data.entries.find((child) => child.type === 'clip-delete')
  expect(deletion?.type === 'clip-delete' ? deletion.data.items.map((item) => item.clip.recoveryId) : []).toEqual(['rec-1', 'rec-2'])
})

test('a cloud consolidate the server refuses changes nothing locally and records no history', async () => {
  const { run, inserted, removed } = consolidateCloud(() => new Response('forbidden', { status: 403 }))

  await expect(run).rejects.toThrow('forbidden')
  expect(inserted).toEqual([])
  expect(removed).toEqual([])
})
