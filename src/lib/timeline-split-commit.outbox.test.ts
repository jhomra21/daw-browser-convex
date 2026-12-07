// A cloud split is one durable outbox operation under one id: queued while the server cannot be reached,
// replayed under the same id when its response is lost, and finalized into exactly one undo entry.
import 'fake-indexeddb/auto'
import { expect, test } from 'bun:test'
import { isJsonObject, type JsonValue } from '@daw-browser/shared'
import { installFetch } from '~/test-support/install-fetch'
import { flushSharedOutbox } from '~/lib/shared-outbox'
import { registerSharedOutboxHistoryHandler } from '~/lib/shared-outbox-history'
import type { RuntimeClip, RuntimeTrack } from '~/lib/timeline-runtime-types'
import type { HistoryEntry } from '~/lib/undo/types'
import { commitTimelineSplit } from './timeline-split-commit'
import { planTimelineSplit, timelineSplitTarget } from './timeline-split'

const BPM = 120
const userId = 'user-1'
const writer = { storeBuffer: () => undefined, storeBuffers: () => undefined, removeBuffer: () => undefined }

const tracks = (): RuntimeTrack[] => [{
  id: 'track-1',
  name: 'Keys',
  volume: 0.8,
  kind: 'instrument',
  clips: [{ id: 'clip-1', historyRef: 'clip-ref-1', name: 'Chords', buffer: null, startSec: 2, duration: 8, color: '#fff', midi: { wave: 'sine', notes: [] }, midiOffsetBeats: 3 }],
}]

const split = (projectId: string, basisTempoBpm?: number) => {
  const inserted: RuntimeClip[] = []
  const timings: string[] = []

  const run = commitTimelineSplit({
    projectId,
    userId,
    basisTempoBpm,
    plan: planTimelineSplit({ tracks: tracks(), bpm: BPM, canSplitClip: () => true, target: timelineSplitTarget(null, { sec: 5, trackIds: ['track-1'] }) }),
    insertLocalClip: (_trackId, clip) => { inserted.push(clip) },
    removeLocalClips: () => undefined,
    commitClipTiming: (clipId) => { timings.push(clipId) },
    audioBufferCache: writer,
  })

  return { run, inserted, timings }
}

const watchHistory = () => {
  const entries: HistoryEntry[] = []

  const unregister = registerSharedOutboxHistoryHandler((update) => {
    if (update.kind !== 'entry') return false
    entries.push(update.entry)

    return true
  })

  return { entries, unregister }
}

const operationIdOf = (body: JsonValue) => isJsonObject(body) && isJsonObject(body.payload) ? body.payload.operationId : undefined

const clipCreateIds = (entry: HistoryEntry | undefined) => (
  entry?.type === 'section-edit' ? entry.data.entries.flatMap((child) => child.type === 'clip-create' ? [child.data.clip.currentId] : []) : []
)

test('a split that cannot reach the server is queued, leaves the timeline alone and gets its undo entry when the server applies it', async () => {
  const projectId = `split-offline-${crypto.randomUUID()}`
  const history = watchHistory()
  const operationIds: unknown[] = []
  let restoreFetch = installFetch(async (_url, init) => { operationIds.push(operationIdOf(JSON.parse(init?.body?.toString() ?? 'null'))); throw new TypeError('Failed to fetch') })

  try {
    const { run, inserted, timings } = split(projectId)
    const result = await run

    expect(result?.entry).toBeUndefined()
    expect(inserted).toEqual([])
    expect(timings).toEqual([])
    expect(history.entries).toEqual([])

    restoreFetch()

    restoreFetch = installFetch(async (_url, init) => {
      operationIds.push(operationIdOf(JSON.parse(init?.body?.toString() ?? 'null')))

      return new Response(JSON.stringify(['clip-2']), { status: 200 })
    })

    await flushSharedOutbox(projectId, userId, { retryFailed: true })

    expect(new Set(operationIds).size).toBe(1)
    expect(history.entries).toHaveLength(1)
    expect(clipCreateIds(history.entries[0])).toEqual(['clip-2'])
  } finally {
    history.unregister()
    restoreFetch()
  }
})

test('a split the caller sees applied pushes no second undo entry from the outbox', async () => {
  const projectId = `split-online-${crypto.randomUUID()}`
  const history = watchHistory()
  const restoreFetch = installFetch(async () => new Response(JSON.stringify(['clip-2']), { status: 200 }))

  try {
    const { run, inserted } = split(projectId)
    const result = await run

    expect(clipCreateIds(result?.entry)).toEqual(['clip-2'])
    expect(inserted.map((clip) => clip.id)).toEqual(['clip-2'])
    expect(history.entries).toEqual([])
  } finally {
    history.unregister()
    restoreFetch()
  }
})

test('a split carries the tempo it was made at on its undo entry, whether the caller or the outbox pushes it', async () => {
  const projectId = `split-stamp-${crypto.randomUUID()}`
  const history = watchHistory()
  let restoreFetch = installFetch(async () => { throw new TypeError('Failed to fetch') })

  try {
    expect((await split(projectId, 120).run)?.entry).toBeUndefined()
    restoreFetch()
    restoreFetch = installFetch(async () => new Response(JSON.stringify(['clip-2']), { status: 200 }))
    await flushSharedOutbox(projectId, userId, { retryFailed: true })
    expect(history.entries.map((entry) => entry.basisTempoBpm)).toEqual([120])

    const online = await split(`split-stamp-online-${crypto.randomUUID()}`, 100).run
    expect(online?.entry?.basisTempoBpm).toBe(100)
  } finally {
    history.unregister()
    restoreFetch()
  }
})
