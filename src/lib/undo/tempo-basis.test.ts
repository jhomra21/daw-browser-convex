// A cloud edit's seconds belong to the tempo it was made at. Undo and redo send that tempo as basisTempoBpm on every write
// that accepts one, so the server keeps the edit's beat when the project tempo changed since.
//
// How it could fail, and the scenario that catches each
// - undo of a move sends bare seconds                      -> the moveMany operation carries basisTempoBpm, in both directions
// - undo of a resize / warp resize sends bare seconds      -> setTiming and setTimingAndAudioWarp carry it
// - undo of an automation edit sends bare seconds          -> the setEnvelope operation carries it
// - redo of a clip create sends bare seconds               -> the create payload carries it
// - an atomic section sends bare seconds                   -> its creates and timings carry it
// - the entry never learns its tempo                       -> the history hook stamps a pushed cloud entry with the project tempo
// - an entry from before the stamp                         -> sends no basis, as before
import 'fake-indexeddb/auto'
import { afterEach, expect, test } from 'bun:test'
import { getFunctionName } from 'convex/server'
import { createRoot, flush } from 'solid-js'
import { z } from 'zod'
import { isJsonObject, type AutomationEnvelope, type JsonValue } from '@daw-browser/shared'
import type { AudioWarp, Track } from '@daw-browser/timeline-core/types'
import { useTimelineHistory } from '~/hooks/useTimelineHistory'
import { convexApi, convexClient } from '~/lib/convex'
import { installFetch } from '~/test-support/install-fetch'
import { execRedo, execUndo, type Deps } from './exec'
import { normalizePersistedHistory, serializePersistedHistory } from './persisted-history'
import type { HistoryEntry } from './types'

const projectId = 'project-cloud-tempo'
const noop = () => undefined

const tracks: Track[] = [{
  id: 'track-1',
  historyRef: 'track-1',
  name: 'Keys',
  volume: 1,
  kind: 'instrument',
  channelRole: 'track',
  sends: [],
  clips: [{ id: 'clip-1', historyRef: 'clip-ref-1', name: 'A', startSec: 4, duration: 2, color: '#fff', midi: { wave: 'sine', notes: [] } }],
}]

const actions: Deps['actions'] = {
  insertLocalTrack: noop, removeLocalTrack: noop, insertLocalClip: noop, replaceLocalClip: noop, removeLocalClips: noop,
  commitClipMoves: noop, commitClipTiming: noop, commitClipAudioWarp: noop, commitClipFades: noop, commitClipMidi: noop,
  rescheduleChangedClips: noop, cancelTrackVolumeWrite: noop, cancelTrackRoutingWrite: noop, cancelTrackMixWrite: noop,
  applyTrackVolume: noop, applyTrackMixState: noop, applyTrackRouting: noop, applyTrackPatch: noop, applyAutomationEnvelope: noop,
}

const move = (basisTempoBpm?: number): HistoryEntry => ({
  type: 'clips-move',
  projectId,
  basisTempoBpm,
  data: { moves: [{ clipRef: 'clip-ref-1', from: { trackRef: 'track-1', startSec: 4 }, to: { trackRef: 'track-1', startSec: 6 } }] },
})

const warp: AudioWarp = { enabled: true, mode: 'repitch', sourceBpm: 120 }

const timing = (basisTempoBpm: number | undefined): HistoryEntry => ({
  type: 'clip-timing',
  projectId,
  basisTempoBpm,
  data: { clipRef: 'clip-ref-1', from: { startSec: 4, duration: 2 }, to: { startSec: 6, duration: 3 } },
})

const warpedTiming = (basisTempoBpm: number): HistoryEntry => ({
  type: 'clip-timing',
  projectId,
  basisTempoBpm,
  data: { clipRef: 'clip-ref-1', from: { startSec: 4, duration: 2, audioWarp: warp }, to: { startSec: 6, duration: 3, audioWarp: warp } },
})

const envelope = (points: number[]): AutomationEnvelope => ({
  id: 'env-1',
  projectId,
  target: { kind: 'master' },
  targetKey: 'master:volume',
  parameterId: 'volume',
  enabled: true,
  points: points.map((timeSec, index) => ({ id: `p${index}`, timeSec, value: 0.5, interpolation: 'linear' })),
  updatedAt: 1,
})

const automation = (basisTempoBpm?: number): HistoryEntry => ({
  type: 'automation-envelope-change',
  projectId,
  basisTempoBpm,
  data: { before: envelope([4]), after: envelope([6]) },
})

const createClip = (basisTempoBpm?: number): HistoryEntry => ({
  type: 'clip-create',
  projectId,
  basisTempoBpm,
  data: { trackRef: 'track-1', clip: { clipRef: 'clip-ref-2', startSec: 4, duration: 2, name: 'B', midi: { wave: 'sine', notes: [] } } },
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

const operationBody = z.object({ kind: z.string(), payload: z.json().optional() })

type Capture = { operations: Array<{ kind: string; payload: JsonValue }>; mutations: Array<{ name: string; args: JsonValue }> }

let teardown: Array<() => void> = []

afterEach(() => {
  for (const undo of teardown.reverse()) undo()
  teardown = []
})

const capture = (): Capture => {
  const seen: Capture = { operations: [], mutations: [] }
  const originalMutation = convexClient.mutation

  Reflect.set(convexClient, 'mutation', async (reference: Parameters<typeof getFunctionName>[0], args: JsonValue) => {
    const name = getFunctionName(reference)
    seen.mutations.push({ name, args: JSON.parse(JSON.stringify(args)) })

    if (name === 'clipSectionEdit:apply') return { createdIds: ['created-1'], restoredClipIds: [], recoveries: [], absentClipIds: [] }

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

const deps = (entry: HistoryEntry): Deps => ({
  convexClient, convexApi, getTracks: () => tracks, getHistoryEntries: () => [entry], projectId, userId: 'user-1',
  persistLocalMix: noop, grantTrackWrite: noop, grantClipWrite: noop, actions,
})

const basisOf = (value: JsonValue | undefined) => isJsonObject(value) ? value.basisTempoBpm : undefined

test('a move undone and redone after the tempo changed carries the tempo its seconds were made at', async () => {
  const seen = capture()
  const entry = move(120)
  await execUndo(entry, deps(entry))
  await execRedo(entry, deps(entry))

  expect(seen.operations.map((operation) => operation.kind)).toEqual(['clips.moveMany', 'clips.moveMany'])
  expect(seen.operations.map((operation) => basisOf(operation.payload))).toEqual([120, 120])
  expect(seen.operations.map((operation) => isJsonObject(operation.payload) && Array.isArray(operation.payload.moves) ? operation.payload.moves : [])).toEqual([
    [{ clipId: 'clip-1', startSec: 4, trackId: 'track-1' }],
    [{ clipId: 'clip-1', startSec: 6, trackId: 'track-1' }],
  ])
})

test('a resize undone sends its tempo with the timing, warped or not', async () => {
  const seen = capture()
  const plain = timing(120)
  const warped = warpedTiming(120)
  await execUndo(plain, deps(plain))
  await execUndo(warped, deps(warped))

  expect(seen.mutations.map((call) => [call.name, basisOf(call.args)])).toEqual([
    ['clips:setTiming', 120],
    ['clips:setTimingAndAudioWarp', 120],
  ])
})

test('an automation edit undone sends its tempo with the envelope', async () => {
  const seen = capture()
  const entry = automation(120)
  await execUndo(entry, deps(entry))

  expect(seen.operations.map((operation) => [operation.kind, basisOf(operation.payload)])).toEqual([['automation.setEnvelope', 120]])
})

test('a clip create redone sends its tempo with the create payload', async () => {
  const seen = capture()
  const entry = createClip(120)
  await execRedo(entry, deps(entry))

  expect(seen.operations.map((operation) => [operation.kind, basisOf(operation.payload)])).toEqual([['clips.create', 120]])
})

test('an atomic section sends its tempo with its creates and timings', async () => {
  const seen = capture()
  const entry = split(120)
  await execRedo(entry, deps(entry))

  const [call] = seen.mutations
  expect(call?.name).toBe('clipSectionEdit:apply')
  const args = isJsonObject(call?.args) ? call.args : {}
  const items = (key: string) => Array.isArray(args[key]) ? args[key].map(basisOf) : []
  expect(items('creates')).toEqual([120])
  expect(items('timings')).toEqual([120])
})

test('an entry written before the stamp sends no basis', async () => {
  const seen = capture()
  const entry = move()
  await execUndo(entry, deps(entry))
  const timed = timing(undefined)
  await execUndo(timed, deps(timed))

  expect(basisOf(seen.operations[0]?.payload)).toBeUndefined()
  expect(basisOf(seen.mutations[0]?.args)).toBeUndefined()
})

test('the history hook stamps a pushed cloud entry with the project tempo, so an undo after a tempo change carries it', async () => {
  const seen = capture()
  let bpm = 120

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
  bpm = 90
  await history.handleUndo()

  expect(seen.operations.map((operation) => [operation.kind, basisOf(operation.payload)])).toEqual([['clips.moveMany', 120]])
})

test('the stamp survives saving and loading history', () => {
  const entry = move(120)
  expect(normalizePersistedHistory(serializePersistedHistory({ undo: [entry], redo: [] }))).toEqual({ undo: [entry], redo: [] })
})
