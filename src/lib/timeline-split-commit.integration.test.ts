// A split writes one right half per cut and shortens the original, as one user command: one history entry that one undo reverses.
// Local projects run over IndexedDB with the real history replay; cloud projects run the one shared operation against a fake publisher.
import 'fake-indexeddb/auto'
import { expect, test } from 'bun:test'
import { parseSharedTimelineOperation, type JsonValue } from '@daw-browser/shared'
import { trackFreezeClipKey } from '@daw-browser/timeline-core/track-freeze'
import { buildClipCreateHistoryEntry } from '~/lib/clip-create'
import type { HistoryEntry } from '~/lib/undo/types'
import { installFetch } from '~/test-support/install-fetch'
import type { Track } from '@daw-browser/timeline-core/types'
import { convexApi, convexClient } from '~/lib/convex'
import { createLocalProject } from '~/lib/local-project-db'
import { FrozenEditRefusedError } from '~/lib/freeze/local-frozen-edit-guard'
import { seedFrozenProject } from '~/lib/freeze/local-freeze-test-support'
import type { RuntimeClip, RuntimeTrack } from '~/lib/timeline-runtime-types'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'
import type { TimelineClipRow } from '~/lib/timeline-repository/types'
import { execRedo, execUndo } from '~/lib/undo/exec'
import { commitTimelineSplit } from './timeline-split-commit'
import { planTimelineSplit, timelineSplitTarget } from './timeline-split'

const BPM = 120

const writer = { storeBuffer: () => undefined, storeBuffers: () => undefined, removeBuffer: () => undefined }

const noop = () => undefined

const rowTrack = async (projectId: string): Promise<Track[]> => {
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

const timingOf = (row: TimelineClipRow) => ({
  startSec: row.startSec,
  duration: row.duration,
  leftPadSec: row.leftPadSec,
  bufferOffsetSec: row.bufferOffsetSec,
  midiOffsetBeats: row.midiOffsetBeats,
})

const seedMidiProject = async () => {
  const project = await createLocalProject(`Split ${crypto.randomUUID()}`)
  const repository = createLocalTimelineRepository(project.id)
  const keys = await repository.createTrack({ kind: 'instrument', name: 'Keys' })
  const clip = await repository.createClip({ trackId: keys.id, startSec: 2, duration: 8, name: 'Chords', midi: { wave: 'sine', notes: [] }, midiOffsetBeats: 3 })

  return { projectId: project.id, keys, clip }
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

const splitLocal = async (projectId: string, tracks: Track[], target: Parameters<typeof planTimelineSplit>[0]['target']) => {
  const inserted: Array<{ trackId: string; clip: RuntimeClip }> = []
  const timings: Array<{ clipId: string; durationSec: number }> = []

  const result = await commitTimelineSplit({
    projectId,
    userId: undefined,
    plan: planTimelineSplit({ tracks, bpm: BPM, canSplitClip: () => true, target }),
    insertLocalClip: (trackId, clip) => { inserted.push({ trackId, clip }) },
    removeLocalClips: noop,
    commitClipTiming: (clipId, patch) => { timings.push({ clipId, durationSec: patch.duration }) },
    audioBufferCache: writer,
  })

  return { result, inserted, timings }
}

test('a local split at the marker creates the right half, shortens the original and projects both', async () => {
  const seeded = await seedMidiProject()
  const { result, inserted, timings } = await splitLocal(seeded.projectId, await rowTrack(seeded.projectId), timelineSplitTarget(null, { sec: 5, trackIds: [seeded.keys.id] }))
  const rows = await clipRows(seeded.projectId, seeded.keys.id)

  expect(rows.map((row) => [row.startSec, row.duration])).toEqual([[2, 3], [5, 5]])
  expect(rows[0]?.id).toBe(seeded.clip.id)
  expect(rows[1]?.midiOffsetBeats).toBe(3 + 3 * BPM / 60)
  expect(result?.created.map((item) => item.clipId)).toEqual([rows[1]?.id ?? ''])
  expect(inserted.map((item) => item.clip.id)).toEqual([rows[1]?.id ?? ''])
  expect(timings).toEqual([{ clipId: seeded.clip.id, durationSec: 3 }])
})

test('one history entry holds the create and the trim, and one undo restores the single original', async () => {
  const seeded = await seedMidiProject()
  const before = await clipRows(seeded.projectId, seeded.keys.id)
  const { result } = await splitLocal(seeded.projectId, await rowTrack(seeded.projectId), timelineSplitTarget({ startSec: 4, endSec: 7, trackIds: [seeded.keys.id], primaryTrackId: seeded.keys.id }, { sec: 0, trackIds: [] }))
  const entry = result?.entry

  expect(entry?.type).toBe('section-edit')

  if (entry?.type !== 'section-edit') throw new Error('Expected a section-edit entry')
  expect(entry.data.entries.map((child) => child.type)).toEqual(['clip-create', 'clip-create', 'clip-timing'])
  expect((await clipRows(seeded.projectId, seeded.keys.id)).map((row) => [row.startSec, row.duration])).toEqual([[2, 2], [4, 3], [7, 3]])

  const splitTracks = await rowTrack(seeded.projectId)
  await execUndo(entry, runDeps(seeded.projectId, () => splitTracks))
  const undone = await clipRows(seeded.projectId, seeded.keys.id)
  expect(undone.map(timingOf)).toEqual(before.map(timingOf))
  expect(undone.map((row) => row.id)).toEqual(before.map((row) => row.id))

  const undoneTracks = await rowTrack(seeded.projectId)
  await execRedo(entry, runDeps(seeded.projectId, () => undoneTracks))
  expect((await clipRows(seeded.projectId, seeded.keys.id)).map((row) => [row.startSec, row.duration])).toEqual([[2, 2], [4, 3], [7, 3]])
})

test('a refused second write removes the clips the first one created', async () => {
  const seeded = await seedFrozenProject()
  const [clipA] = (await rowTrack(seeded.projectId)).flatMap((track) => track.clips.filter((clip) => clip.id === seeded.clipA.id))

  if (!clipA) throw new Error('Seeded clip is missing')
  const withFades = { ...clipA, fades: { fadeInSec: 1, fadeOutSec: 0, fadeInCurve: 0, fadeOutCurve: 0 } }
  const tracks = [{ ...(await rowTrack(seeded.projectId)).find((track) => track.id === seeded.keys.id)!, clips: [withFades] }]
  const inserted: string[] = []

  await expect(commitTimelineSplit({
    projectId: seeded.projectId,
    userId: undefined,
    plan: planTimelineSplit({ tracks, bpm: BPM, canSplitClip: () => true, target: timelineSplitTarget(null, { sec: 4, trackIds: [seeded.keys.id] }) }),
    insertLocalClip: (_trackId, clip) => { inserted.push(clip.id) },
    removeLocalClips: noop,
    commitClipTiming: noop,
    audioBufferCache: writer,
  })).rejects.toBeInstanceOf(FrozenEditRefusedError)

  expect((await clipRows(seeded.projectId, seeded.keys.id)).map((row) => row.id)).toEqual([seeded.clipA.id, seeded.clipB.id])
})

const cloudTracks = (): RuntimeTrack[] => [{
  id: 'track-1',
  name: 'Keys',
  volume: 0.8,
  kind: 'instrument',
  clips: [{ id: 'clip-1', historyRef: 'clip-ref-1', name: 'Chords', buffer: null, startSec: 2, duration: 8, color: '#fff', midi: { wave: 'sine', notes: [] }, midiOffsetBeats: 3 }],
}]

const splitCloud = (respond: (operation: JsonValue) => Response | Promise<Response>) => {
  const inserted: string[] = []
  const timings: string[] = []
  const bodies: JsonValue[] = []

  const restoreFetch = installFetch(async (_url, init) => {
    const body: JsonValue = JSON.parse(init?.body?.toString() ?? 'null')
    bodies.push(body)

    return await respond(body)
  })

  const run = commitTimelineSplit({
    projectId: `project-cloud-${crypto.randomUUID()}`,
    userId: 'user-1',
    plan: planTimelineSplit({ tracks: cloudTracks(), bpm: BPM, canSplitClip: () => true, target: timelineSplitTarget(null, { sec: 5, trackIds: ['track-1'] }) }),
    insertLocalClip: (_trackId, clip) => { inserted.push(clip.id) },
    removeLocalClips: noop,
    commitClipTiming: (clipId) => { timings.push(clipId) },
    audioBufferCache: writer,
  }).finally(restoreFetch)

  return { run, inserted, timings, bodies }
}

test('a cloud split publishes the create and the trim as one operation, then projects them', async () => {
  const { run, inserted, timings, bodies } = splitCloud(() => new Response(JSON.stringify(['clip-2']), { status: 200 }))
  const result = await run

  expect(bodies).toHaveLength(1)
  const operation = parseSharedTimelineOperation(bodies[0] ?? null)

  if (operation?.kind !== 'clips.split') throw new Error('Expected one clips.split operation')
  expect(operation.payload.operationId).toBeTruthy()
  expect(operation.payload.splits).toHaveLength(1)
  expect(operation.payload.splits[0]?.timing).toMatchObject({ clipId: 'clip-1', startSec: 2, duration: 3 })
  expect(operation.payload.splits[0]?.expected).toEqual({ startSec: 2, duration: 8 })
  expect(operation.payload.splits[0]?.creates).toHaveLength(1)
  expect(operation.payload.splits[0]?.creates[0]).toMatchObject({ trackId: 'track-1', startSec: 5, duration: 5, clipKind: 'midi' })
  expect(inserted).toEqual(['clip-2'])
  expect(timings).toEqual(['clip-1'])
  expect(result?.entry?.type).toBe('section-edit')
})

test('a cloud split that the server refuses changes nothing locally and records no history', async () => {
  const { run, inserted, timings } = splitCloud(() => new Response('forbidden', { status: 403 }))

  await expect(run).rejects.toThrow('forbidden')
  expect(inserted).toEqual([])
  expect(timings).toEqual([])
})

test('a local split keeps the fades of the right half in storage', async () => {
  const seeded = await seedMidiProject()
  await createLocalTimelineRepository(seeded.projectId).updateClip({ clipId: seeded.clip.id, fades: { fadeInSec: 0, fadeOutSec: 1, fadeInCurve: 0, fadeOutCurve: 0 } })
  await splitLocal(seeded.projectId, await rowTrack(seeded.projectId), timelineSplitTarget(null, { sec: 5, trackIds: [seeded.keys.id] }))
  const rows = await clipRows(seeded.projectId, seeded.keys.id)

  expect(rows.map((row) => row.fades?.fadeOutSec ?? 0)).toEqual([0, 1])
})

test('a local split whose source clip is gone before the trim takes its right half back and records nothing', async () => {
  const seeded = await seedMidiProject()
  const tracks = await rowTrack(seeded.projectId)
  const plan = planTimelineSplit({ tracks, bpm: BPM, canSplitClip: () => true, target: timelineSplitTarget(null, { sec: 5, trackIds: [seeded.keys.id] }) })
  await createLocalTimelineRepository(seeded.projectId).deleteClip(seeded.clip.id)

  await expect(commitTimelineSplit({
    projectId: seeded.projectId,
    userId: undefined,
    plan,
    insertLocalClip: noop,
    removeLocalClips: noop,
    commitClipTiming: noop,
    audioBufferCache: writer,
  })).rejects.toThrow()

  expect(await clipRows(seeded.projectId, seeded.keys.id)).toEqual([])
})

test('a split that cannot be put back reports the failed compensation with the error that stopped it', async () => {
  const seeded = await seedFrozenProject()
  const tracks = await rowTrack(seeded.projectId)

  const withFadeOut = tracks.map((track) => ({
    ...track,
    clips: track.clips.map((clip) => clip.id === seeded.clipA.id ? { ...clip, fades: { fadeInSec: 0, fadeOutSec: 1, fadeInCurve: 0, fadeOutCurve: 0 } } : clip),
  }))

  // Frozen clip A trims, then the unfrozen Drums clip turns out to be gone, so A's trim must be put back; A's fade-out is locked and cannot be written back.
  const plan = planTimelineSplit({ tracks: withFadeOut, bpm: BPM, canSplitClip: () => true, target: { cuts: [1, 4], trackIds: new Set([seeded.keys.id, seeded.drums.id]) } })
  expect(plan.map((planned) => planned.clip.id)).toEqual([seeded.clipA.id, seeded.drumsClip.id])
  await createLocalTimelineRepository(seeded.projectId).deleteClip(seeded.drumsClip.id)

  const failure = await commitTimelineSplit({
    projectId: seeded.projectId,
    userId: undefined,
    plan,
    insertLocalClip: noop,
    removeLocalClips: noop,
    commitClipTiming: noop,
    audioBufferCache: writer,
  }).catch((error: Error) => error)

  expect(failure).toBeInstanceOf(AggregateError)
  expect(failure instanceof AggregateError ? failure.errors.map(String) : []).toEqual([
    expect.stringContaining('no longer exists'),
    expect.stringContaining('fades'),
  ])
})

test('a cloud redo recreates the half on a frozen track from the clip it was cut from', async () => {
  const requests: JsonValue[] = []
  const originalMutation = convexClient.mutation

  Reflect.set(convexClient, 'mutation', async (...arguments_: Parameters<typeof convexClient.mutation>) => {
    const [, args] = arguments_
    requests.push(JSON.parse(JSON.stringify(args)))

    return { createdIds: ['clip-3'], restoredClipIds: [], recoveries: [], absentClipIds: [] }
  })

  try {
    const [planned] = planTimelineSplit({ tracks: cloudTracks(), bpm: BPM, canSplitClip: () => true, target: timelineSplitTarget(null, { sec: 5, trackIds: ['track-1'] }) })

    if (!planned) throw new Error('Expected a planned split')

    const entry: HistoryEntry = {
      type: 'section-edit',
      projectId: 'project-cloud-1',
      data: {
        entries: planned.creates.map((clip) => buildClipCreateHistoryEntry({
          projectId: 'project-cloud-1',
          trackId: planned.trackId,
          trackRef: planned.trackRef,
          clipId: 'clip-2',
          clip,
          freezeSourceClipKey: trackFreezeClipKey(planned.clip),
        })),
      },
    }

    for (const child of entry.data.entries) if (child.type === 'clip-create') child.data.clip.currentId = undefined

    await execRedo(entry, { ...runDeps('project-cloud-1', cloudTracks), userId: 'user-1' })

    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({ creates: [{ freezeSourceClipKey: 'clip-ref-1' }] })
  } finally {
    Reflect.set(convexClient, 'mutation', originalMutation)
  }
})
