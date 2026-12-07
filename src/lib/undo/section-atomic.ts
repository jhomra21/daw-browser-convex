import { z } from 'zod'
import { hashCanonicalJsonSyncV1 } from '@daw-browser/control'
import { normalizeAudioWarp, normalizeClipTimingPatch } from '@daw-browser/shared'
import { createTimelineTrackIndex } from '@daw-browser/timeline-core/track-index'
import type { Track } from '@daw-browser/timeline-core/types'
import { buildLocalClip } from '~/lib/clip-create'
import type { Deps } from './exec'
import { buildHistoryClipCreatePayload, isLocalHistoryProject, syncHistoryClipCreateEntryIds } from './history-persistence'
import { buildHistoryRefIndex, resolveClipId, resolveTrackId, type HistoryRefIndex } from './refs'
import { clampFades, rebasedInFlight } from './tempo-replay'
import type { ClipTiming, HistoryEntry } from './types'

type Direction = 'undo' | 'redo'

type SectionEntry = Extract<HistoryEntry, { type: 'section-edit' }>

type Request = {
  deleteClipIds: string[]
  restoreRecoveryIds: string[]
  creates: Array<ReturnType<typeof buildHistoryClipCreatePayload>>
  timings: Array<{ clipId: string; basisTempoBpm?: number } & ReturnType<typeof normalizeClipTimingPatch> & Pick<ClipTiming, 'fades'> & { audioWarp?: ClipTiming['audioWarp'] }>
}

const resultSchema = z.object({
  createdIds: z.array(z.string()),
  restoredClipIds: z.array(z.string()),
  recoveries: z.array(z.object({ sourceClipId: z.string(), recoveryId: z.string() })),
  absentClipIds: z.array(z.string()),
})

type Result = z.infer<typeof resultSchema>

// What one child changes locally once the server has applied the whole section.
type Projection = {
  removed: string[]
  added: Array<{ trackId: Track['id']; clip: Track['clips'][number] }>
  timings: Array<{ clipId: string; timing: ClipTiming }>
  // History bookkeeping, exactly what the child's own replay records.
  settle: () => void
}

type Staged = (result: Result) => Projection

type Context = { deps: Deps; direction: Direction; index: HistoryRefIndex; trackIdByClipId: ReadonlyMap<string, string> }

const stageClipCreate = (entry: Extract<HistoryEntry, { type: 'clip-create' }>, request: Request, context: Context): Staged | undefined => {
  const { clip } = entry.data

  if (context.direction === 'undo') {
    const clipId = resolveClipId(context.index, clip.clipRef) ?? clip.currentId

    if (!clipId || !(context.trackIdByClipId.get(clipId) ?? resolveTrackId(context.index, entry.data.trackRef))) return undefined
    request.deleteClipIds.push(clipId)

    return () => ({
      removed: [clipId],
      added: [],
      timings: [],
      settle: () => {
        clip.currentId = undefined
        clip.deleteOperationId = undefined
      },
    })
  }

  const trackId = resolveTrackId(context.index, entry.data.trackRef)

  if (!trackId || clip.currentId) return undefined
  const position = request.creates.length
  request.creates.push(buildHistoryClipCreatePayload(context.deps.projectId, trackId, clip, context.deps.basisTempoBpm))

  return (result) => {
    const clipId = result.createdIds[position]

    if (!clipId) throw new Error('Failed to recreate clip')
    const present = !result.absentClipIds.includes(clipId)

    return {
      removed: [],
      added: present ? [{ trackId, clip: buildLocalClip({ id: clipId, clip }) }] : [],
      timings: [],
      settle: () => { clip.currentId = present ? clipId : undefined },
    }
  }
}

const stageClipDelete = (entry: Extract<HistoryEntry, { type: 'clip-delete' }>, request: Request, context: Context): Staged | undefined => {
  const { items, recreatedClips = [] } = entry.data

  if (context.direction === 'redo') {
    if (recreatedClips.length === 0) return undefined
    const ids = recreatedClips.map((item) => item.clipId)
    request.deleteClipIds.push(...ids)

    return (result) => {
      const recoveryIdBySourceId = new Map(result.recoveries.map((recovery) => [recovery.sourceClipId, recovery.recoveryId]))

      return {
        removed: ids,
        added: [],
        timings: [],
        settle: () => {
          for (const item of items) {
            const recreated = recreatedClips.find((candidate) => candidate.clipRef === item.clip.clipRef)
            const recoveryId = recreated && recoveryIdBySourceId.get(recreated.clipId)

            if (recoveryId) item.clip.recoveryId = recoveryId
          }

          entry.data.recreatedClips = []
          entry.data.deleteOperationId = undefined
        },
      }
    }
  }

  const tracks = items.map((item) => resolveTrackId(context.index, item.trackRef))
  const recoveryIds = items.map((item) => item.clip.recoveryId)

  if (items.length === 0 || recreatedClips.length > 0) return undefined
  const targets = tracks.flatMap((trackId, position) => trackId ? [{ trackId, item: items[position] }] : [])
  const restorable = recoveryIds.flatMap((recoveryId) => recoveryId ? [recoveryId] : [])

  if (targets.length !== items.length || restorable.length !== items.length) return undefined
  const start = request.restoreRecoveryIds.length
  request.restoreRecoveryIds.push(...restorable)

  return (result) => {
    const restored = targets.map(({ trackId, item }, position) => {
      const clipId = result.restoredClipIds[start + position]

      if (!clipId) throw new Error('Failed to restore deleted cloud clip.')

      return { clipId, trackId, item }
    }).filter(({ clipId }) => !result.absentClipIds.includes(clipId))

    const clipIdByRef = new Map(restored.map(({ clipId, item }) => [item.clip.clipRef, clipId]))

    return {
      removed: [],
      added: restored.map(({ clipId, trackId, item }) => ({ trackId, clip: buildLocalClip({ id: clipId, clip: item.clip }) })),
      timings: [],
      settle: () => {
        entry.data.recreatedClips = Array.from(clipIdByRef, ([clipRef, clipId]) => ({ clipRef, clipId }))
        syncHistoryClipCreateEntryIds(context.deps.getHistoryEntries(), clipIdByRef)
      },
    }
  }
}

const stageClipTiming = (entry: Extract<HistoryEntry, { type: 'clip-timing' }>, request: Request, context: Context): Staged | undefined => {
  const clipId = resolveClipId(context.index, entry.data.clipRef)
  const timing = clampFades(context.direction === 'undo' ? entry.data.from : entry.data.to)

  // A gain is written by its own operation, which this transaction does not cover.
  if (!clipId || timing.gain !== undefined) return undefined

  const written: Request['timings'][number] = {
    clipId,
    basisTempoBpm: context.deps.basisTempoBpm,
    ...normalizeClipTimingPatch({
      startSec: timing.startSec,
      duration: timing.duration,
      leftPadSec: timing.leftPadSec ?? 0,
      bufferOffsetSec: timing.bufferOffsetSec ?? 0,
      midiOffsetBeats: timing.midiOffsetBeats ?? 0,
    }),
    fades: timing.fades,
  }

  const audioWarp = normalizeAudioWarp(timing.audioWarp)

  if (audioWarp) written.audioWarp = audioWarp
  request.timings.push(written)

  return () => ({ removed: [], added: [], timings: [{ clipId, timing }], settle: () => undefined })
}

const stageChild = (child: HistoryEntry, request: Request, context: Context): Staged | undefined => {
  switch (child.type) {
    case 'clip-create': return stageClipCreate(child, request, context)
    case 'clip-delete': return stageClipDelete(child, request, context)
    case 'clip-timing': return stageClipTiming(child, request, context)
    default: return undefined
  }
}

const isOnline = () => globalThis.navigator?.onLine !== false

// Applies a cloud section made only of clip creates, deletes and timings as one server transaction, so neither the
// project nor the timeline ever shows both sides of the edit. Returns false, with nothing changed, when the section
// has to replay child by child: other child types, a recovery the outbox still holds, legacy history, or no connection.
export const applyAtomicClipSection = async (section: SectionEntry, children: readonly HistoryEntry[], deps: Deps, direction: Direction) => {
  if (isLocalHistoryProject(deps) || !isOnline()) return false
  const request: Request = { deleteClipIds: [], restoreRecoveryIds: [], creates: [], timings: [] }

  const context: Context = {
    deps,
    direction,
    index: buildHistoryRefIndex(deps.getHistoryEntries(), deps.getTracks()),
    trackIdByClipId: createTimelineTrackIndex(deps.getTracks()).clipTrackIdById,
  }

  const staged: Staged[] = []

  for (const child of children) {
    const stage = stageChild(child, request, context)

    if (!stage) return false
    staged.push(stage)
  }

  for (const child of children) {
    const refusal = deps.refuseStep?.(child)

    if (refusal) throw new Error(refusal)
  }

  // Kept on the entry and persisted before the call: a section retried after a lost response, even after a reload, reuses its operation id, so the server answers with the first result instead of applying twice.
  const pending = section.data.atomicOperation
  const operationId = pending?.direction === direction ? pending.operationId : `section:${hashCanonicalJsonSyncV1(JSON.parse(JSON.stringify(request)))}:${crypto.randomUUID()}`
  section.data.atomicOperation = { direction, operationId }
  deps.persistHistory?.()

  const result = resultSchema.parse(await deps.convexClient.mutation(deps.convexApi.clipSectionEdit.apply, {
    projectId: deps.projectId,
    operationId,
    ...request,
  }))

  section.data.atomicOperation = undefined

  if (result.createdIds.length !== request.creates.length || result.restoredClipIds.length !== request.restoreRecoveryIds.length) {
    throw new Error('The server answered a section edit with a different number of clips.')
  }

  const projections = staged.map((stage) => stage(result))
  const added = projections.flatMap((projection) => projection.added)
  const timings = projections.flatMap((projection) => projection.timings)

  for (const projection of projections) projection.settle()

  for (const { clip } of added) deps.grantClipWrite(clip.id, { projectId: deps.projectId, userId: deps.userId })

  // One synchronous step, before any await: the server already holds the new state, so the local overlays must switch with it.
  // The sources and the merged clip, or the original and its halves, never show together.
  // The mutation promise cannot resolve later than the rows reach the screen: convex@1.51.0 src/browser/sync/client.ts:472-475
  // resolves it (request_manager.ts:169-175, removeCompleted) and then, in the same onMessage call, publishes the query results to
  // the onUpdate listeners (simple_client.ts:447-486); useConvexQuery writes them with setQueryData (src/lib/convex.ts:106-113) and
  // TanStack's notifyManager hands them to subscribers in a setTimeout(0) task (query-core notifyManager.ts:17,35). This
  // continuation is a microtask of the message task, so the swap lands before the rows are observable and no frame separates them.
  // A tempo that moved in flight made the server convert what this request carried, so the overlays would show seconds the
  // rows do not hold: none is kept, and the snapshot swaps the whole section at once.
  if (!rebasedInFlight(deps)) {
    const removed = projections.flatMap((projection) => projection.removed)

    if (removed.length > 0) deps.actions.removeLocalClips(removed)

    for (const { trackId, clip } of added) deps.actions.insertLocalClip(trackId, clip)

    for (const { clipId, timing } of timings) {
      deps.actions.commitClipTiming(clipId, timing)

      if (timing.audioWarp) deps.actions.commitClipAudioWarp(clipId, timing.audioWarp)
    }
  }

  const changedIds = [...added.map(({ clip }) => clip.id), ...timings.map(({ clipId }) => clipId)]
  const loads = added.flatMap(({ clip }) => clip.sampleUrl ? [deps.ensureClipBuffer?.(clip.id, clip.sampleUrl)] : [])

  // The history step is complete once both timelines hold the section, so the caller can move and persist the entry. Audio
  // loads on afterwards; a failed load leaves a clip without its buffer, which the clip's own media status shows, not a failed replay.
  if (loads.length === 0) deps.actions.rescheduleChangedClips(changedIds)
  else {
    void Promise.all(loads)
      .catch((error) => console.error('[Timeline] Section audio failed to load', error))
      .then(() => deps.actions.rescheduleChangedClips(changedIds))
  }

  return true
}
