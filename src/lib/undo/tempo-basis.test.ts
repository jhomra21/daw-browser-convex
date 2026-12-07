// A cloud edit's seconds belong to the tempo it was made at. Replay converts them on the client to the tempo the project has
// now, projects and sends the converted seconds, and names the current tempo as the basis, so the server only converts again
// when the tempo moves in flight.
//
// How it could fail, and the scenario that catches each
// - undo projects the old seconds locally                  -> commitClipMoves / commitClipTiming / applyAutomationEnvelope get converted values
// - undo sends the old seconds to the server               -> the move, timing, automation and section writes carry converted values
// - the server compares raw seconds and calls a move noop  -> the move request differs from the clip's current seconds
// - the server converts a second time                      -> the basis sent is the current tempo, not the stamp
// - unwarped audio is stretched                            -> an audio clip keeps its duration
// - a stamp is read when history is pushed, not when the seconds were made -> the writers stamp the basis they sent
// - the server rebases a write the client prepared earlier -> the overlay is left to the snapshot, not kept at request-time seconds
// - history keeps a clamp made for another tempo           -> a fade longer than the clip returns with the tempo
// - a clip create is read at the wrong level                -> warp, pad and fade follow the snapshot's own fields
// - a child's stamp is skipped because its section matches  -> the child converts from its own stamp
// - an entry with no stamp or no tempo source              -> master behaviour
import 'fake-indexeddb/auto'
import { afterEach, expect, test } from 'bun:test'
import { getFunctionName } from 'convex/server'
import { createRoot, flush } from 'solid-js'
import { z } from 'zod'
import { isJsonObject, type AutomationEnvelope, type JsonValue } from '@daw-browser/shared'
import type { AudioWarp, Track } from '@daw-browser/timeline-core/types'
import { useTimelineHistory } from '~/hooks/useTimelineHistory'
import { commitMovedClipDrag } from '~/lib/clip-drag-commit'
import { convexApi, convexClient } from '~/lib/convex'
import { installFetch } from '~/test-support/install-fetch'
import { execRedo, execUndo, type Deps } from './exec'
import { normalizePersistedHistory, serializePersistedHistory } from './persisted-history'
import type { HistoryEntry } from './types'

const projectId = 'project-cloud-tempo'
const noop = () => undefined
const at90 = 4 * 120 / 90

const clipOf = (id: string, historyRef: string, extra: Partial<Track['clips'][number]>): Track['clips'][number] => ({
  id, historyRef, name: id, startSec: 4, duration: 2, color: '#fff', ...extra,
})

const tracks: Track[] = [{
  id: 'track-1',
  historyRef: 'track-1',
  name: 'Keys',
  volume: 1,
  kind: 'instrument',
  channelRole: 'track',
  sends: [],
  clips: [
    clipOf('clip-1', 'clip-ref-1', { midi: { wave: 'sine', notes: [] } }),
    clipOf('clip-audio', 'clip-ref-audio', {}),
  ],
}]

type Recorded = {
  moves: unknown[]
  timings: Array<{ clipId: string; patch: unknown }>
  envelopes: Array<AutomationEnvelope | undefined>
  inserted: string[]
  insertedClips: Array<{ id: string; startSec: number; duration: number }>
  removed: string[]
}

const recorder = () => {
  const recorded: Recorded = { moves: [], timings: [], envelopes: [], inserted: [], insertedClips: [], removed: [] }

  const actions: Deps['actions'] = {
    insertLocalTrack: noop, removeLocalTrack: noop, replaceLocalClip: noop,
    insertLocalClip: (_trackId, clip) => {
      recorded.inserted.push(clip.id)
      recorded.insertedClips.push({ id: clip.id, startSec: clip.startSec, duration: clip.duration })
    },
    removeLocalClips: (clipIds) => { recorded.removed.push(...clipIds) },
    commitClipMoves: (moves) => { recorded.moves.push(...moves) },
    commitClipTiming: (clipId, patch) => { recorded.timings.push({ clipId, patch }) },
    commitClipAudioWarp: noop, commitClipFades: noop, commitClipMidi: noop,
    rescheduleChangedClips: noop, cancelTrackVolumeWrite: noop, cancelTrackRoutingWrite: noop, cancelTrackMixWrite: noop,
    applyTrackVolume: noop, applyTrackMixState: noop, applyTrackRouting: noop, applyTrackPatch: noop,
    applyAutomationEnvelope: (envelope) => { recorded.envelopes.push(envelope) },
  }

  return { recorded, actions }
}

const move = (basisTempoBpm?: number, from = 4, to = 6): HistoryEntry => ({
  type: 'clips-move',
  projectId,
  basisTempoBpm,
  data: { moves: [{ clipRef: 'clip-ref-1', from: { trackRef: 'track-1', startSec: from }, to: { trackRef: 'track-1', startSec: to } }] },
})

const warp: AudioWarp = { enabled: true, mode: 'repitch', sourceBpm: 120 }

const timing = (clipRef: string, basisTempoBpm: number | undefined, audioWarp?: AudioWarp): HistoryEntry => ({
  type: 'clip-timing',
  projectId,
  basisTempoBpm,
  data: { clipRef, from: { startSec: 4, duration: 2, audioWarp }, to: { startSec: 6, duration: 3, audioWarp } },
})

const envelope = (points: number[]): AutomationEnvelope => ({
  id: 'env-1',
  projectId,
  target: { kind: 'master' },
  targetKey: 'master:volume',
  parameterId: 'volume',
  enabled: true,
  points: points.map((timeSec, index) => ({ id: 'p' + index, timeSec, value: 0.5, interpolation: 'linear' })),
  updatedAt: 1,
})

const automation = (basisTempoBpm?: number): HistoryEntry => ({
  type: 'automation-envelope-change',
  projectId,
  basisTempoBpm,
  data: { before: envelope([4]), after: envelope([6]) },
})

const split = (basisTempoBpm?: number): HistoryEntry => ({
  type: 'section-edit',
  projectId,
  basisTempoBpm,
  data: {
    entries: [
      { type: 'clip-create', projectId, data: { trackRef: 'track-1', clip: { clipRef: 'clip-ref-2', startSec: 5, duration: 1, name: 'B', midi: { wave: 'sine', notes: [] } } } },
      { type: 'clip-timing', projectId, data: { clipRef: 'clip-ref-1', from: { startSec: 4, duration: 2 }, to: { startSec: 4, duration: 1 } } },
    ],
  },
})

// A deleted clip: its recovery holds the seconds it had when it was deleted.
const deletion = (basisTempoBpm: number | undefined, clip: { clipRef: string; midi?: { wave: 'sine'; notes: [] } }): HistoryEntry => ({
  type: 'clip-delete',
  projectId,
  basisTempoBpm,
  data: { items: [{ trackRef: 'track-1', clip: { startSec: 4, duration: 2, recoveryId: 'rec-1', ...clip } }] },
})

const operationBody = z.object({ kind: z.string(), payload: z.json().optional() })

type Capture = { operations: Array<{ kind: string; payload: JsonValue }>; mutations: Array<{ name: string; args: JsonValue }> }

let teardown: Array<() => void> = []

afterEach(() => {
  for (const undo of teardown.reverse()) undo()
  teardown = []
})

// `onMutation` runs when a mutation reaches the server, to move the project tempo while the write is in flight.
const capture = (onMutation?: () => void): Capture => {
  const seen: Capture = { operations: [], mutations: [] }
  const originalMutation = convexClient.mutation

  Reflect.set(convexClient, 'mutation', async (reference: Parameters<typeof getFunctionName>[0], args: JsonValue) => {
    const name = getFunctionName(reference)
    seen.mutations.push({ name, args: JSON.parse(JSON.stringify(args)) })
    onMutation?.()

    if (name === 'clipSectionEdit:apply') {
      const restoredClipIds = itemsOf(args, 'restoreRecoveryIds').map((_, position) => `restored-${position + 1}`)

      return { createdIds: itemsOf(args, 'creates').map((_, position) => `created-${position + 1}`), restoredClipIds, recoveries: [], absentClipIds: [] }
    }

    if (name === 'clips:restoreDeleted') return { status: 'applied', clipId: 'restored-1' }

    if (name === 'clips:removeMany') {
      return { removedClipIds: itemsOf(args, 'clipIds'), recoveries: itemsOf(args, 'clipIds').map((sourceClipId) => ({ sourceClipId, recoveryId: 'rec-2' })) }
    }

    return { status: 'applied' }
  })

  const restoreFetch = installFetch(async (_url, init) => {
    const body = operationBody.parse(JSON.parse(init?.body?.toString() ?? 'null'))
    seen.operations.push({ kind: body.kind, payload: body.payload ?? null })

    return new Response(JSON.stringify(body.kind === 'clips.create' ? 'created-1' : { status: 'applied' }), { status: 200 })
  })

  teardown.push(() => { Reflect.set(convexClient, 'mutation', originalMutation) }, restoreFetch)

  return seen
}

// The project tempo is bpm; the entry's seconds were made at its own stamp. `clock.bpm` is the tempo the client sees now.
const replay = (entry: HistoryEntry, bpm: number | undefined) => {
  const { recorded, actions } = recorder()
  const clock = { bpm: bpm ?? 0 }

  const deps: Deps = {
    convexClient, convexApi, getTracks: () => tracks, getHistoryEntries: () => [entry], projectId, userId: 'user-1',
    persistLocalMix: noop, grantTrackWrite: noop, grantClipWrite: noop, actions,
    getBpm: bpm === undefined ? undefined : () => clock.bpm,
  }

  return { recorded, deps, clock }
}

const basisOf = (value: JsonValue | undefined) => isJsonObject(value) ? value.basisTempoBpm : undefined
const objectOf = (value: JsonValue | undefined) => isJsonObject(value) ? value : {}

const itemsOf = (value: JsonValue | undefined, key: string) => {
  const items = objectOf(value)[key]

  return Array.isArray(items) ? items : []
}

const startOf = (item: JsonValue | undefined) => isJsonObject(item) ? item.startSec : undefined

test('a move undone and redone after the tempo changed 120 -> 90 projects and sends the seconds of the same beat', async () => {
  const seen = capture()
  const entry = move(120)
  const { recorded, deps } = replay(entry, 90)
  await execUndo(entry, deps)

  expect(seen.mutations.map((call) => call.name)).toEqual(['clips:moveMany'])
  expect(seen.operations).toEqual([])
  expect(startOf(itemsOf(seen.mutations[0]?.args, 'moves')[0])).toBeCloseTo(at90, 9)
  expect(recorded.moves).toEqual([{ clipId: 'clip-1', trackId: 'track-1', startSec: at90 }])

  await execRedo(entry, deps)
  expect(startOf(itemsOf(seen.mutations[1]?.args, 'moves')[0])).toBeCloseTo(6 * 120 / 90, 9)
})

test('a move from 4s to 3s at 120, then a tempo change to 90 (clip now at 4s), is undone to the beat, not skipped as a noop', async () => {
  const seen = capture()
  const entry = move(120, 4, 3)
  const { deps } = replay(entry, 90)
  await execUndo(entry, deps)

  const sent = startOf(itemsOf(seen.mutations[0]?.args, 'moves')[0])
  expect(sent).toBeCloseTo(at90, 9)
  expect(sent).not.toBe(tracks[0]?.clips[0]?.startSec)
})

test('a resize undone converts a beat-following clip, keeps the length of unwarped audio, and names the current tempo', async () => {
  const seen = capture()
  const midi = timing('clip-ref-1', 120)
  const audio = timing('clip-ref-audio', 120)
  const midiRun = replay(midi, 90)
  const audioRun = replay(audio, 90)
  await execUndo(midi, midiRun.deps)
  await execUndo(audio, audioRun.deps)

  expect(midiRun.recorded.timings).toMatchObject([{ clipId: 'clip-1', patch: { startSec: at90, duration: 2 * 120 / 90 } }])
  expect(audioRun.recorded.timings).toMatchObject([{ clipId: 'clip-audio', patch: { startSec: at90, duration: 2 } }])

  expect(seen.mutations.map((call) => [call.name, objectOf(call.args).startSec, objectOf(call.args).duration, basisOf(call.args)])).toEqual([
    ['clips:setTiming', expect.closeTo(at90, 9), expect.closeTo(2 * 120 / 90, 9), 90],
    ['clips:setTiming', expect.closeTo(at90, 9), 2, 90],
  ])
})

test('a warped resize undone converts the audio and names the current tempo', async () => {
  const seen = capture()
  const entry = timing('clip-ref-audio', 120, warp)
  const { recorded, deps } = replay(entry, 90)
  await execUndo(entry, deps)

  expect(recorded.timings).toMatchObject([{ patch: { startSec: at90, duration: 2 * 120 / 90 } }])
  expect(seen.mutations.map((call) => [call.name, basisOf(call.args)])).toEqual([['clips:setTimingAndAudioWarp', 90]])
})

// The server rebases a write when the project tempo moved after the client prepared it, so the seconds the client sent are not
// the seconds the row holds. The overlay is left to the server snapshot instead of keeping the request-time values.
test('a move the server rebases in flight sends the tempo it was prepared at and leaves the overlay to the snapshot', async () => {
  const entry = move(120)
  const run = replay(entry, 90)
  const seen = capture(() => { run.clock.bpm = 60 })
  await execUndo(entry, run.deps)

  expect(seen.mutations.map((call) => [call.name, basisOf(call.args)])).toEqual([['clips:moveMany', 90]])
  expect(run.recorded.moves).toEqual([])
})

test('a resize the server rebases in flight leaves the overlay to the snapshot', async () => {
  const entry = timing('clip-ref-1', 120)
  const run = replay(entry, 90)
  const seen = capture(() => { run.clock.bpm = 60 })
  await execUndo(entry, run.deps)

  expect(seen.mutations.map((call) => [call.name, basisOf(call.args)])).toEqual([['clips:setTiming', 90]])
  expect(run.recorded.timings).toEqual([])
})

test('an atomic section the server rebases in flight leaves every overlay to the snapshot', async () => {
  const entry = split(120)
  const run = replay(entry, 90)
  const seen = capture(() => { run.clock.bpm = 60 })
  await execRedo(entry, run.deps)

  expect(seen.mutations.map((call) => call.name)).toEqual(['clipSectionEdit:apply'])
  expect(itemsOf(seen.mutations[0]?.args, 'timings').map(basisOf)).toEqual([90])
  expect(run.recorded).toMatchObject({ timings: [], inserted: [], removed: [] })
})

const longFade = { fadeInSec: 1.5, fadeOutSec: 0, fadeInCurve: 0, fadeOutCurve: 0 }
const fadeOf = (value: JsonValue | undefined) => objectOf(objectOf(value).fades).fadeInSec

// A fade is clamped to the clip it is written to. History keeps the fade the clip had, so a tempo that shortens the clip
// and the tempo that restores it give the fade back.
test('a fade longer than the clip at another tempo comes back when the tempo returns', async () => {
  const entry: HistoryEntry = {
    type: 'clip-timing',
    projectId,
    basisTempoBpm: 120,
    data: { clipRef: 'clip-ref-1', from: { startSec: 4, duration: 2, fades: longFade }, to: { startSec: 6, duration: 2, fades: longFade } },
  }

  const seen = capture()
  await execUndo(entry, replay(entry, 240).deps)
  await execUndo(entry, replay(entry, 120).deps)

  expect(seen.mutations.map((call) => [objectOf(call.args).duration, fadeOf(call.args)])).toEqual([[1, 1], [2, 1.5]])
})

const warpedAudioCreate = (basisTempoBpm: number): HistoryEntry => ({
  type: 'section-edit',
  projectId,
  basisTempoBpm,
  data: {
    entries: [{
      type: 'clip-create',
      projectId,
      data: {
        trackRef: 'track-1',
        clip: {
          clipRef: 'clip-ref-3',
          startSec: 4,
          duration: 2,
          name: 'Loop',
          sampleUrl: 'https://samples.test/loop.wav',
          sourceAssetKey: 'asset-1',
          sourceKind: 'url',
          source: { durationSec: 8, sampleRate: 48000, channelCount: 2 },
          audioWarp: warp,
          timing: { leftPadSec: 0.5 },
          fades: longFade,
        },
      },
    }],
  },
})

test('a warped audio clip recreated at another tempo keeps its beats in length and pad, and its fade', async () => {
  const entry = warpedAudioCreate(120)
  const seen = capture()
  await execRedo(entry, replay(entry, 240).deps)
  const [create] = itemsOf(seen.mutations[0]?.args, 'creates')

  expect(objectOf(create).startSec).toBeCloseTo(2, 9)
  expect(objectOf(create).duration).toBeCloseTo(1, 9)
  expect(objectOf(create).leftPadSec).toBeCloseTo(0.25, 9)
  expect(fadeOf(create)).toBe(1.5)
})

test("a child's own stamp is honoured when its section's stamp already matches the tempo", async () => {
  const entry: HistoryEntry = {
    type: 'section-edit',
    projectId,
    basisTempoBpm: 90,
    data: {
      entries: [{
        type: 'clip-timing',
        projectId,
        basisTempoBpm: 120,
        data: { clipRef: 'clip-ref-1', from: { startSec: 4, duration: 2 }, to: { startSec: 6, duration: 3 } },
      }],
    },
  }

  const seen = capture()
  const { recorded, deps } = replay(entry, 90)
  await execUndo(entry, deps)

  expect(recorded.timings).toMatchObject([{ clipId: 'clip-1', patch: { startSec: at90, duration: 2 * 120 / 90 } }])
  expect(itemsOf(seen.mutations[0]?.args, 'timings').map(startOf)).toEqual([expect.closeTo(at90, 9)])
})

test('an automation edit undone converts its points locally and on the wire', async () => {
  const seen = capture()
  const entry = automation(120)
  const { recorded, deps } = replay(entry, 90)
  await execUndo(entry, deps)

  const [operation] = seen.operations
  expect(operation?.kind).toBe('automation.setEnvelope')
  expect(basisOf(operation?.payload)).toBe(90)
  expect(itemsOf(operation?.payload, 'points').map((point) => objectOf(point).timeSec)).toEqual([expect.closeTo(at90, 9)])
  expect(recorded.envelopes.map((value) => value?.points.map((point) => point.timeSec))).toEqual([[expect.closeTo(at90, 9)]])
})

test('an atomic split undone and redone converts once on the client and sends the current tempo, so the server converts nothing', async () => {
  const seen = capture()
  const entry = split(120)
  const { recorded, deps } = replay(entry, 90)
  await execRedo(entry, deps)

  const [call] = seen.mutations
  expect(call?.name).toBe('clipSectionEdit:apply')
  const creates = itemsOf(call?.args, 'creates')
  const timings = itemsOf(call?.args, 'timings')
  expect(creates.map(basisOf)).toEqual([90])
  expect(timings.map(basisOf)).toEqual([90])
  expect(creates.map(startOf)).toEqual([expect.closeTo(5 * 120 / 90, 9)])
  expect(timings.map((item) => isJsonObject(item) ? item.duration : undefined)).toEqual([expect.closeTo(120 / 90, 9)])
  expect(recorded.timings).toMatchObject([{ clipId: 'clip-1', patch: { startSec: at90, duration: 120 / 90 } }])
})

test('an entry replayed at the tempo it was made at is sent as it is', async () => {
  const seen = capture()
  const entry = move(120)
  const { recorded, deps } = replay(entry, 120)
  await execUndo(entry, deps)

  expect(startOf(itemsOf(seen.mutations[0]?.args, 'moves')[0])).toBe(4)
  expect(recorded.moves).toEqual([{ clipId: 'clip-1', trackId: 'track-1', startSec: 4 }])
})

test('an entry with no stamp, or a replay with no tempo source, keeps the master behaviour', async () => {
  const seen = capture()
  const unstamped = move()
  const stamped = timing('clip-ref-1', 120)
  const unstampedRun = replay(unstamped, 90)
  const sourcelessRun = replay(stamped, undefined)
  await execUndo(unstamped, unstampedRun.deps)
  await execUndo(stamped, sourcelessRun.deps)

  expect(startOf(itemsOf(seen.mutations[0]?.args, 'moves')[0])).toBe(4)
  expect(unstampedRun.recorded.moves).toEqual([{ clipId: 'clip-1', trackId: 'track-1', startSec: 4 }])
  expect(basisOf(seen.mutations[1]?.args)).toBeUndefined()
  expect(objectOf(seen.mutations[1]?.args).startSec).toBe(4)
})

test('a drag move stamps its entry with the tempo it wrote at, not the tempo when history is pushed', async () => {
  const pushed: HistoryEntry[] = []
  let bpm = 120

  await commitMovedClipDrag({
    projectId,
    userId: 'user-1',
    basisTempoBpm: bpm,
    plannedMoves: [{ clipId: 'clip-1', trackId: 'track-1', startSec: 6 }],
    previousMoves: [{ clipId: 'clip-1', trackId: 'track-1', startSec: 4 }],
    previousPositions: new Map([['clip-1', { trackId: 'track-1', startSec: 4 }]]),
    selectionAfterCommit: { trackId: 'track-1', clipId: 'clip-1' },
    addedTrackId: null,
    trackSnapshotForHistory: tracks,
    commitClipMoves: noop,
    cleanupUnusedAddedTrack: noop,
    historyPush: (entry) => { pushed.push(entry) },
    moveLocalClips: async () => undefined,
    moveCloudClip: async () => {
      bpm = 90

      return true
    },
    selection: { selectPrimaryClip: noop },
  })

  expect(bpm).toBe(90)
  expect(pushed.map((entry) => entry.basisTempoBpm)).toEqual([120])
})

test('the history hook stamps a cloud entry that carries no basis with the project tempo, and keeps a stamp it was given', async () => {
  const seen = capture()
  let bpm = 120
  const { actions } = recorder()

  const history = createRoot(() => useTimelineHistory({
    projectId: () => projectId,
    userId: () => 'user-1',
    bpm: () => bpm,
    getTracks: () => tracks,
    convexClient,
    convexApi,
    grantTrackWrite: noop,
    grantClipWrite: noop,
    persistLocalMix: noop,
    getActions: () => actions,
  }))

  flush()
  history.pushHistory(move())
  history.pushHistory(timing('clip-ref-1', 100))
  bpm = 90
  await history.handleUndo()
  await history.handleUndo()

  expect(seen.mutations.map((call) => [call.name, basisOf(call.args)])).toEqual([
    ['clips:setTiming', 90],
    ['clips:moveMany', 90],
  ])
  expect(startOf(itemsOf(seen.mutations[1]?.args, 'moves')[0])).toBeCloseTo(at90, 9)
})

test('the stamp survives saving and loading history', () => {
  const entry = move(120)
  expect(normalizePersistedHistory(serializePersistedHistory({ undo: [entry], redo: [] }))).toEqual({ undo: [entry], redo: [] })
})

test('a clip delete undone and redone after the tempo changed restores the same beat, and a later undo converts again', async () => {
  const seen = capture()
  const entry = deletion(120, { clipRef: 'clip-ref-del', midi: { wave: 'sine', notes: [] } })
  const { recorded, deps, clock } = replay(entry, 90)
  await execUndo(entry, deps)

  expect(seen.mutations.map((call) => call.name)).toEqual(['clips:restoreDeleted'])
  expect(recorded.insertedClips).toEqual([{ id: 'restored-1', startSec: expect.closeTo(at90, 9), duration: expect.closeTo(2 * 120 / 90, 9) }])

  await execRedo(entry, deps)
  expect(seen.mutations.map((call) => call.name)).toEqual(['clips:restoreDeleted', 'clips:removeMany'])
  expect(objectOf(seen.mutations[1]?.args).clipIds).toEqual(['restored-1'])

  clock.bpm = 120
  await execUndo(entry, deps)
  expect(recorded.insertedClips[1]).toEqual({ id: 'restored-1', startSec: expect.closeTo(4, 9), duration: expect.closeTo(2, 9) })
  expect(objectOf(seen.mutations[2]?.args).recoveryId).toBe('rec-2')
})

test('an unwarped audio clip delete undone at another tempo returns at its beat and keeps its length in seconds', async () => {
  capture()
  const entry = deletion(120, { clipRef: 'clip-ref-del-audio' })
  const { recorded, deps } = replay(entry, 90)
  await execUndo(entry, deps)

  expect(recorded.insertedClips).toEqual([{ id: 'restored-1', startSec: expect.closeTo(at90, 9), duration: 2 }])
})

test('a consolidate undone at another tempo restores its sources at their beat', async () => {
  const seen = capture()

  const entry: HistoryEntry = {
    type: 'section-edit',
    projectId,
    basisTempoBpm: 120,
    data: {
      entries: [
        { type: 'clip-create', projectId, data: { trackRef: 'track-1', clip: { clipRef: 'clip-ref-1', currentId: 'clip-1', startSec: 4, duration: 2, midi: { wave: 'sine', notes: [] } } } },
        deletion(undefined, { clipRef: 'clip-ref-src', midi: { wave: 'sine', notes: [] } }),
      ],
    },
  }

  const { recorded, deps } = replay(entry, 90)
  await execUndo(entry, deps)

  expect(seen.mutations.map((call) => call.name)).toEqual(['clipSectionEdit:apply'])
  expect(objectOf(seen.mutations[0]?.args).restoreRecoveryIds).toEqual(['rec-1'])
  expect(recorded.insertedClips).toEqual([{ id: 'restored-1', startSec: expect.closeTo(at90, 9), duration: expect.closeTo(2 * 120 / 90, 9) }])
})
