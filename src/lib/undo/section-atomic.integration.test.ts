// Undo and redo of a clip-only section edit (consolidate, split) on a cloud project is one server mutation: the server
// and the timeline never show both the merged clip and its sources, or the original and its halves.
import 'fake-indexeddb/auto'
import { expect, test } from 'bun:test'
import { getFunctionName } from 'convex/server'
import { z } from 'zod'
import { isJsonObject, type JsonValue, type MidiClip } from '@daw-browser/shared'
import type { Track } from '@daw-browser/timeline-core/types'
import { convexApi, convexClient } from '~/lib/convex'
import { installFetch } from '~/test-support/install-fetch'
import type { RuntimeClip, RuntimeTrack } from '~/lib/timeline-runtime-types'
import { planMidiConsolidate } from '~/lib/timeline-consolidate'
import { commitTimelineConsolidate } from '~/lib/timeline-consolidate-commit'
import { planTimelineSplit, timelineSplitTarget } from '~/lib/timeline-split'
import { commitTimelineSplit } from '~/lib/timeline-split-commit'
import type { HistoryEntry } from './types'
import { execRedo, execUndo } from './exec'
import { normalizePersistedHistory, serializePersistedHistory } from './persisted-history'
import { resolveTimelineTracks, type ClipTimelinePatch } from '~/lib/resolve-timeline-tracks'

const BPM = 120
const projectId = 'project-cloud-section'
const noop = () => undefined
const writer = { storeBuffer: noop, storeBuffers: noop, removeBuffer: noop }

type ServerClip = { id: string; trackId: string; startSec: number; duration: number }

const midi: MidiClip = { wave: 'sine', notes: [] }

const keys = (clips: RuntimeTrack['clips']): RuntimeTrack => ({ id: 'track-1', name: 'Keys', volume: 0.8, kind: 'instrument', clips })

const clip = (id: string, startSec: number, duration: number): RuntimeTrack['clips'][number] => (
  { id, historyRef: `ref-${id}`, name: id, buffer: null, startSec, duration, color: '#fff', midi }
)

// The local timeline the UI reads; each server call also records what both sides show at that moment.
const createWorld = (initialLocal: RuntimeTrack['clips'], initialServer: ServerClip[], recoverable: ServerClip[]) => {
  const track = keys(initialLocal)
  const clips = new Map(initialServer.map((item) => [item.id, item]))
  const recoveries = new Map(recoverable.map((item, index) => [`rec-${index + 1}`, item]))
  const calls: string[] = []
  const results = new Map<string, { createdIds: string[]; restoredClipIds: string[]; recoveries: Array<{ sourceClipId: string; recoveryId: string }> }>()
  const exposed: Array<{ server: number[]; local: number[] }> = []
  let counter = 0

  const durations = (items: Iterable<{ duration: number }>) => [...items].map((item) => item.duration).sort()
  const snapshot = () => exposed.push({ server: durations(clips.values()), local: durations(track.clips) })

  const take = (id: string) => {
    const found = clips.get(id)

    if (!found) throw new Error(`No clip ${id}`)
    clips.delete(id)
    const recoveryId = `rec-new-${++counter}`
    recoveries.set(recoveryId, found)

    return { sourceClipId: id, recoveryId }
  }

  const restore = (recoveryId: string) => {
    const found = recoveries.get(recoveryId)

    if (!found) throw new Error(`No recovery ${recoveryId}`)
    recoveries.delete(recoveryId)
    const id = `restored-${++counter}`
    clips.set(id, { ...found, id })

    return id
  }

  const create = (item: { trackId: string; startSec: number; duration: number }) => {
    const id = `created-${++counter}`
    clips.set(id, { id, trackId: item.trackId, startSec: item.startSec, duration: item.duration })

    return id
  }

  const retime = (item: { clipId: string; startSec: number; duration: number }) => {
    const found = clips.get(item.clipId)

    if (!found) throw new Error(`No clip ${item.clipId}`)
    clips.set(item.clipId, { ...found, startSec: item.startSec, duration: item.duration })
  }

  const timing = z.object({ clipId: z.string(), startSec: z.number(), duration: z.number() })
  const createItem = z.object({ trackId: z.string(), startSec: z.number(), duration: z.number() })

  const handlers = {
    'clips:removeMany': (args: JsonValue) => {
      const input = z.object({ clipIds: z.array(z.string()) }).parse(args)
      const taken = input.clipIds.map(take)

      return { removedClipIds: input.clipIds, recoveries: taken, skippedClipIds: [], skipped: [] }
    },
    'clips:restoreDeleted': (args: JsonValue) => ({ status: 'applied', clipId: restore(z.object({ recoveryId: z.string() }).parse(args).recoveryId) }),
    'clips:setTiming': (args: JsonValue) => {
      retime(timing.parse(args))

      return { status: 'applied' }
    },
    // All or nothing: every id is checked before anything is written.
    'clipSectionEdit:apply': (args: JsonValue) => {
      const input = z.object({
        operationId: z.string(),
        deleteClipIds: z.array(z.string()),
        restoreRecoveryIds: z.array(z.string()),
        creates: z.array(createItem),
        timings: z.array(timing),
      }).parse(args)

      // Computed on every answer, cached or fresh: the server reports which of the ids it hands back no longer exist.
      const withAbsent = (result: { createdIds: string[]; restoredClipIds: string[]; recoveries: Array<{ sourceClipId: string; recoveryId: string }> }) => (
        { ...result, absentClipIds: [...result.createdIds, ...result.restoredClipIds].filter((id) => !clips.has(id)) }
      )

      const first = results.get(input.operationId)

      if (first) return withAbsent(first)

      for (const id of [...input.deleteClipIds, ...input.timings.map((item) => item.clipId)]) if (!clips.has(id)) throw new Error(`No clip ${id}`)

      for (const id of input.restoreRecoveryIds) if (!recoveries.has(id)) throw new Error(`No recovery ${id}`)
      const taken = input.deleteClipIds.map(take)
      const restoredClipIds = input.restoreRecoveryIds.map(restore)
      input.timings.forEach(retime)

      const result = { createdIds: input.creates.map(create), restoredClipIds, recoveries: taken }
      results.set(input.operationId, result)

      return withAbsent(result)
    },
  }

  const originalMutation = convexClient.mutation

  Reflect.set(convexClient, 'mutation', async (reference: Parameters<typeof getFunctionName>[0], args: JsonValue) => {
    const name = getFunctionName(reference)
    const handler = Object.entries(handlers).find(([key]) => key === name)?.[1]

    if (!handler) throw new Error(`Unexpected mutation ${name}`)
    calls.push(name)
    snapshot()
    const result = handler(JSON.parse(JSON.stringify(args)))
    snapshot()

    return result
  })

  const restoreFetch = installFetch(async (_url, init) => {
    const body: JsonValue = JSON.parse(init?.body?.toString() ?? 'null')

    if (!isJsonObject(body) || body.kind !== 'clips.create') throw new Error('Unexpected shared operation')
    calls.push('shared:clips.create')
    snapshot()
    const id = create(createItem.parse(body.payload))
    snapshot()

    return new Response(JSON.stringify(id), { status: 200 })
  })

  const deps = (): Parameters<typeof execUndo>[1] => ({
    convexClient,
    convexApi,
    getTracks: () => [track],
    getHistoryEntries: () => entries,
    projectId,
    userId: 'user-1',
    persistLocalMix: noop,
    grantTrackWrite: noop,
    grantClipWrite: noop,
    actions: {
      insertLocalTrack: noop,
      removeLocalTrack: noop,
      insertLocalClip: (_trackId: Track['id'], inserted: RuntimeTrack['clips'][number]) => { track.clips.push(inserted) },
      replaceLocalClip: noop,
      removeLocalClips: (ids: Iterable<string>) => {
        const removed = new Set(ids)
        track.clips = track.clips.filter((item) => !removed.has(item.id))
      },
      commitClipMoves: noop,
      commitClipTiming: (clipId: string, patch: { startSec: number; duration: number }) => {
        track.clips = track.clips.map((item) => item.id === clipId ? { ...item, startSec: patch.startSec, duration: patch.duration } : item)
      },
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

  const entries: HistoryEntry[] = []

  return {
    track,
    clips,
    recoveries,
    calls,
    exposed,
    deps,
    entries,
    serverDurations: () => durations(clips.values()),
    localDurations: () => durations(track.clips),
    done: () => {
      Reflect.set(convexClient, 'mutation', originalMutation)
      restoreFetch()
    },
  }
}

const section = (entry: HistoryEntry | undefined) => {
  if (entry?.type !== 'section-edit') throw new Error('Expected a section-edit entry')

  return entry
}

// A consolidated project: the merged clip (6s) is on the server and in the timeline, the 2s sources wait in recovery.
const consolidated = async () => {
  const tracks = [keys([clip('clip-1', 2, 2), clip('clip-2', 6, 2)])]
  const restoreFetch = installFetch(async () => new Response(JSON.stringify({ createdIds: ['clip-3'], recoveries: [{ sourceClipId: 'clip-1', recoveryId: 'rec-1' }, { sourceClipId: 'clip-2', recoveryId: 'rec-2' }] }), { status: 200 }))
  let entry: HistoryEntry | undefined

  try {
    const result = await commitTimelineConsolidate({
      projectId,
      userId: 'user-1',
      tracks,
      plan: planMidiConsolidate({ tracks, bpm: BPM, canEditClip: () => true, selectedClipIds: new Set(['clip-1', 'clip-2']), range: null }).plan,
      insertLocalClip: noop,
      removeLocalClips: noop,
      audioBufferCache: writer,
    })

    entry = result?.entry
  } finally {
    restoreFetch()
  }

  const world = createWorld([clip('clip-3', 2, 6)], [{ id: 'clip-3', trackId: 'track-1', startSec: 2, duration: 6 }], [
    { id: 'clip-1', trackId: 'track-1', startSec: 2, duration: 2 },
    { id: 'clip-2', trackId: 'track-1', startSec: 6, duration: 2 },
  ])

  world.entries.push(section(entry))

  return world
}

const neverBoth = (world: ReturnType<typeof createWorld>, merged: number) => {
  for (const seen of world.exposed) {
    for (const side of [seen.server, seen.local]) expect(side.includes(merged) && side.some((duration) => duration !== merged)).toBe(false)
  }
}

test('undoing a cloud consolidate is one server mutation and never shows the merged clip with its sources', async () => {
  const world = await consolidated()

  try {
    await execUndo(world.entries[0]!, world.deps())

    expect(world.calls).toEqual(['clipSectionEdit:apply'])
    expect(world.serverDurations()).toEqual([2, 2])
    expect(world.localDurations()).toEqual([2, 2])
    neverBoth(world, 6)
  } finally {
    world.done()
  }
})

test('undo, redo and undo again keep every clip id and recovery id right', async () => {
  const world = await consolidated()
  const entry = section(world.entries[0])

  try {
    await execUndo(entry, world.deps())
    await execRedo(entry, world.deps())

    expect(world.serverDurations()).toEqual([6])
    expect(world.localDurations()).toEqual([6])
    const create = entry.data.entries.find((child) => child.type === 'clip-create')
    const deletion = entry.data.entries.find((child) => child.type === 'clip-delete')
    const serverIds = [...world.clips.keys()]
    expect(create?.type === 'clip-create' ? create.data.clip.currentId : undefined).toBe(serverIds[0])
    expect(world.track.clips.map((item) => item.id)).toEqual(serverIds)
    // Each source's recovery is the one the server issued for it when the redo deleted it again.
    expect(deletion?.type === 'clip-delete' ? deletion.data.items.map((item) => world.recoveries.get(item.clip.recoveryId ?? '')?.duration) : []).toEqual([2, 2])
    expect(deletion?.type === 'clip-delete' ? deletion.data.recreatedClips : undefined).toEqual([])

    await execUndo(entry, world.deps())

    expect(world.serverDurations()).toEqual([2, 2])
    expect(world.localDurations()).toEqual([2, 2])
    // The merged clip each undo deleted, and nothing else, is still recoverable.
    expect(world.recoveries.size).toBe(2)
    expect(world.calls).toEqual(['clipSectionEdit:apply', 'clipSectionEdit:apply', 'clipSectionEdit:apply'])
    neverBoth(world, 6)
  } finally {
    world.done()
  }
})

// A split: the original (8s) was trimmed to 3s and a 5s half was created.
const split = async () => {
  const tracks = [keys([clip('clip-1', 2, 8)])]
  const restoreFetch = installFetch(async () => new Response(JSON.stringify(['clip-2']), { status: 200 }))
  let entry: HistoryEntry | undefined

  try {
    const result = await commitTimelineSplit({
      projectId,
      userId: 'user-1',
      plan: planTimelineSplit({ tracks, bpm: BPM, canSplitClip: () => true, target: timelineSplitTarget(null, { sec: 5, trackIds: ['track-1'] }) }),
      insertLocalClip: noop,
      removeLocalClips: noop,
      commitClipTiming: noop,
      audioBufferCache: writer,
    })

    entry = result?.entry
  } finally {
    restoreFetch()
  }

  const world = createWorld([clip('clip-1', 2, 3), clip('clip-2', 5, 5)], [
    { id: 'clip-1', trackId: 'track-1', startSec: 2, duration: 3 },
    { id: 'clip-2', trackId: 'track-1', startSec: 5, duration: 5 },
  ], [])

  world.entries.push(section(entry))

  return world
}

test('undoing and redoing a cloud split is one server mutation each and never shows the original beside its half', async () => {
  const world = await split()
  const entry = section(world.entries[0])

  try {
    await execUndo(entry, world.deps())
    expect(world.calls).toEqual(['clipSectionEdit:apply'])
    expect(world.serverDurations()).toEqual([8])
    expect(world.localDurations()).toEqual([8])

    await execRedo(entry, world.deps())
    expect(world.calls).toEqual(['clipSectionEdit:apply', 'clipSectionEdit:apply'])
    expect(world.serverDurations()).toEqual([3, 5])
    expect(world.localDurations()).toEqual([3, 5])
    neverBoth(world, 8)
  } finally {
    world.done()
  }
})

test('a section with a child that is not a clip create, delete or timing replays child by child', async () => {
  const world = await consolidated()
  const entry = section(world.entries[0])
  entry.data.entries.unshift({ type: 'track-volume', projectId, data: { trackRef: 'track-1', scope: 'local', from: 0.5, to: 0.9 } })

  try {
    await execUndo(entry, world.deps())

    expect(world.calls).toEqual(['clips:restoreDeleted', 'clips:restoreDeleted', 'clips:removeMany'])
    expect(world.serverDurations()).toEqual([2, 2])
  } finally {
    world.done()
  }
})

test('a clip deletion whose recovery the outbox still holds replays child by child', async () => {
  const world = await consolidated()
  const entry = section(world.entries[0])

  for (const child of entry.data.entries) {
    if (child.type !== 'clip-delete') continue

    for (const item of child.data.items) {
      item.clip.recoveryOperationId = 'queued-delete'
      item.clip.recoverySourceClipId = item.clip.clipRef
      item.clip.recoveryId = undefined
    }
  }

  try {
    await expect(execUndo(entry, world.deps())).rejects.toThrow()
    expect(world.calls).not.toContain('clipSectionEdit:apply')
  } finally {
    world.done()
  }
})

test('offline, a section replays child by child', async () => {
  const world = await consolidated()
  const original = Object.getOwnPropertyDescriptor(globalThis.navigator, 'onLine')
  Object.defineProperty(globalThis.navigator, 'onLine', { configurable: true, value: false })

  try {
    await execUndo(world.entries[0]!, world.deps())

    expect(world.calls).toEqual(['clips:restoreDeleted', 'clips:restoreDeleted', 'clips:removeMany'])
  } finally {
    if (original) Object.defineProperty(globalThis.navigator, 'onLine', original)
    else Reflect.deleteProperty(globalThis.navigator, 'onLine')
    world.done()
  }
})

// A split whose halves carry a sample url, so every replay waits on an audio buffer before it settles.
const sampled = async () => {
  const world = await split()

  for (const child of section(world.entries[0]).data.entries) if (child.type === 'clip-create') child.data.clip.sampleUrl = `/api/samples/${projectId}/half.wav`

  return world
}

// What the timeline shows: the real resolver over the server's rows and the local overlays the replay writes.
const resolveShown = (world: ReturnType<typeof createWorld>, overlays: { removed: Set<string>; edits: Map<string, ClipTimelinePatch>; creates: Map<string, { trackId: string; clip: RuntimeClip }> }) => {
  const resolved = resolveTimelineTracks({
    projectId,
    server: {
      localSnapshot: {
        projectId,
        tracks: [{ id: 'track-1', historyRef: 'track-1', index: 0, name: 'Keys', volume: 0.8, muted: false, soloed: false, kind: 'instrument', channelRole: 'track', sends: [], createdAt: 0, updatedAt: 0 }],
        clips: [...world.clips.values()].map((item) => ({ id: item.id, trackId: item.trackId, historyRef: item.id, name: item.id, startSec: item.startSec, duration: item.duration, color: '#fff', midi, createdAt: 0, updatedAt: 0 })),
      },
    },
    client: {
      mix: { syncMix: true, writableTrackIds: new Set(), localByTrackId: {}, pendingSharedTrackVolumes: new Map(), pendingSharedTrackPans: new Map(), pendingSharedTrackRouting: new Map(), pendingSharedMixByTrackId: new Map() },
      tracks: { pendingEntriesById: new Map(), removedIds: new Set(), pendingLocksById: new Map(), historyRefsById: new Map(), namesByHistoryRef: new Map() },
      clips: { pendingCreatesById: overlays.creates, removedIds: overlays.removed, committedEditsById: overlays.edits, draftEditsById: new Map(), previewByTrackId: new Map(), historyRefsById: new Map() },
    },
    buffers: { getBuffer: () => undefined, getMediaStatus: () => undefined },
  })

  return resolved.flatMap((track) => track.clips.map((item) => item.duration)).sort()
}

test('a split redo never shows the original untrimmed beside its half while an audio buffer loads', async () => {
  const world = await sampled()
  const entry = section(world.entries[0])
  const overlays = { removed: new Set<string>(), edits: new Map<string, ClipTimelinePatch>(), creates: new Map<string, { trackId: string; clip: RuntimeClip }>() }
  const shown: number[][] = []
  const base = world.deps()

  const deps: ReturnType<typeof world.deps> = {
    ...base,
    ensureClipBuffer: async () => { shown.push(resolveShown(world, overlays)) },
    actions: {
      ...base.actions,
      insertLocalClip: (trackId, inserted) => { overlays.creates.set(inserted.id, { trackId, clip: inserted }); base.actions.insertLocalClip(trackId, inserted) },
      removeLocalClips: (ids) => {
        const list = [...ids]

        for (const id of list) overlays.removed.add(id)
        base.actions.removeLocalClips(list)
      },
      commitClipTiming: (clipId, patch) => { overlays.edits.set(clipId, patch); base.actions.commitClipTiming(clipId, patch) },
    },
  }

  try {
    await execUndo(entry, deps)
    await execRedo(entry, deps)

    expect(shown.length).toBeGreaterThan(0)

    for (const durations of shown) expect(durations.includes(8) && durations.includes(5)).toBe(false)
    expect(resolveShown(world, overlays)).toEqual([3, 5])
  } finally {
    world.done()
  }
})

test('a section replayed again after its response was lost, and the history reloaded, finds the same operation applied', async () => {
  const world = await split()
  const entry = section(world.entries[0])
  const send = convexClient.mutation.bind(convexClient)
  let lose = true

  Reflect.set(convexClient, 'mutation', async (reference: Parameters<typeof getFunctionName>[0], args: JsonValue) => {
    const result = await send(reference, args)

    if (lose) { lose = false; throw new Error('connection lost') }

    return result
  })

  try {
    await expect(execUndo(entry, world.deps())).rejects.toThrow('connection lost')
    const reloaded = normalizePersistedHistory(JSON.parse(JSON.stringify(serializePersistedHistory({ undo: [entry], redo: [] })))).undo
    world.entries.splice(0, world.entries.length, ...reloaded)

    await execUndo(section(reloaded[0]), world.deps())

    expect(world.serverDurations()).toEqual([8])
    expect(world.localDurations()).toEqual([8])
  } finally {
    world.done()
  }
})

// A split redo whose reply was lost: the server applied it, then another actor deleted the new half, then the app reloaded.
test('a cached reply after a reload does not project a clip the server no longer has', async () => {
  const world = await split()
  const entry = section(world.entries[0])
  const send = convexClient.mutation.bind(convexClient)
  let lose = false

  try {
    await execUndo(entry, world.deps())
    Reflect.set(convexClient, 'mutation', async (reference: Parameters<typeof getFunctionName>[0], args: JsonValue) => {
      const result = await send(reference, args)

      if (lose) { lose = false; throw new Error('connection lost') }

      return result
    })

    lose = true
    await expect(execRedo(entry, world.deps())).rejects.toThrow('connection lost')
    expect(world.serverDurations()).toEqual([3, 5])

    for (const [id, item] of world.clips) if (item.duration === 5) world.clips.delete(id)
    const reloaded = normalizePersistedHistory(JSON.parse(JSON.stringify(serializePersistedHistory({ undo: [], redo: [entry] })))).redo
    world.entries.splice(0, world.entries.length, ...reloaded)

    await execRedo(section(reloaded[0]), world.deps())

    expect(world.serverDurations()).toEqual([3])
    expect(world.localDurations()).toEqual([3])
  } finally {
    world.done()
  }
})

// What the history runner waits on: the executor returns once the timelines hold the section, media loads on afterwards.
test('a redo finishes as soon as the timeline holds the section, while a half\'s audio is still loading', async () => {
  const world = await sampled()
  const entry = section(world.entries[0])
  let release: () => void = noop
  const held = new Promise<void>((resolve) => { release = resolve })
  const rescheduled = Promise.withResolvers<string[]>()
  const base = world.deps()

  const deps: ReturnType<typeof world.deps> = {
    ...base,
    ensureClipBuffer: () => held,
    actions: { ...base.actions, rescheduleChangedClips: (ids) => rescheduled.resolve([...ids]) },
  }

  try {
    await execUndo(entry, base)
    await execRedo(entry, deps)

    expect(entry.data.atomicOperation).toBeUndefined()
    expect(world.localDurations()).toEqual([3, 5])
    release()
    expect((await rescheduled.promise).length).toBeGreaterThan(0)
  } finally {
    release()
    world.done()
  }
})

test('a redo still succeeds when a half\'s audio fails to load', async () => {
  const world = await sampled()
  const entry = section(world.entries[0])
  const base = world.deps()
  const deps: ReturnType<typeof world.deps> = { ...base, ensureClipBuffer: () => Promise.reject(new Error('decode failed')) }
  const log = console.error
  console.error = noop

  try {
    await execUndo(entry, base)
    await expect(execRedo(entry, deps)).resolves.toEqual({ applied: true, skipped: [] })

    expect(world.localDurations()).toEqual([3, 5])
  } finally {
    console.error = log
    world.done()
  }
})
