import { z } from 'zod'
import { isLocalId, normalizeClipTimingPatch } from '@daw-browser/shared'
import { normalizeClipFades, type ClipFades } from '@daw-browser/timeline-core/clip-fades'
import { trackFreezeClipKey } from '@daw-browser/timeline-core/track-freeze'
import type { Track } from '@daw-browser/timeline-core/types'
import { buildClipCreateHistoryEntry, createProjectedClips, createProjectedLocalClips, type BatchClipCreateItem } from '~/lib/clip-create'
import type { ClipBufferWriter } from '~/lib/clip-buffer-cache'
import type { OptimisticGrantScope } from '~/lib/optimistic-grant-scope'
import { isSharedOutboxQueuedError, SharedOutboxQueuedError } from '~/lib/shared-outbox'
import { publishDurableSharedTimelineOperation } from '~/lib/shared-outbox-publishers'
import { buildSharedClipSplitOperation } from '~/lib/shared-timeline-operations-api'
import { createTimelineClipWriteAdapter } from '~/lib/timeline-clip-write-adapter'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'
import type { RuntimeClip } from '~/lib/timeline-runtime-types'
import type { PlannedClipSplit } from '~/lib/timeline-split'
import { buildClipTimingHistoryEntry } from '~/lib/undo/builders'
import type { HistoryEntry } from '~/lib/undo/types'

type SplitTiming = {
  startSec: number
  duration: number
  leftPadSec?: number
  bufferOffsetSec?: number
  midiOffsetBeats?: number
  fades?: ClipFades
}

type SplitEntry = Extract<HistoryEntry, { type: 'section-edit' }>

const timingOf = (clip: SplitTiming): SplitTiming => ({
  startSec: clip.startSec,
  duration: clip.duration,
  leftPadSec: clip.leftPadSec,
  bufferOffsetSec: clip.bufferOffsetSec,
  midiOffsetBeats: clip.midiOffsetBeats,
  fades: clip.fades,
})

type SplitCommitInput = {
  projectId: string
  userId: string | undefined
  basisTempoBpm?: number
  plan: readonly PlannedClipSplit[]
  insertLocalClip: (trackId: Track['id'], clip: RuntimeClip) => void
  removeLocalClips: (clipIds: Iterable<string>) => void
  commitClipTiming: (clipId: string, patch: SplitTiming) => void
  audioBufferCache: ClipBufferWriter
  bufferOf?: (clip: RuntimeClip) => AudioBuffer | null
  grantClipWrites?: (clipIds: Iterable<string>, scope?: OptimisticGrantScope | null) => void
}

type SplitCreated = { trackId: Track['id']; clipId: string; clip: BatchClipCreateItem['clip'] }

// A create is written before the trim that shortens its source. A refused trim takes the creates back, so no half of a split stays.
const createLocalSplit = async (input: SplitCommitInput, items: BatchClipCreateItem[]) => {
  const created = await createProjectedLocalClips({
    projectId: input.projectId,
    items,
    insertLocalClip: input.insertLocalClip,
    removeLocalClips: input.removeLocalClips,
    audioBufferCache: input.audioBufferCache,
  })

  const writes = createTimelineClipWriteAdapter({ projectId: input.projectId, userId: input.userId, basisTempoBpm: input.basisTempoBpm })

  const restoreTiming = async (planned: PlannedClipSplit) => {
    if (!await writes.updateClipTiming({ clipId: planned.clip.id, ...timingOf(planned.clip) })) throw new Error('A trim could not be put back.')
  }

  const trimmed: PlannedClipSplit[] = []

  try {
    for (const planned of input.plan) {
      if (!await writes.updateClipTiming({ clipId: planned.clip.id, ...timingOf(planned.left) })) throw new Error('The clip to split no longer exists.')
      trimmed.push(planned)
    }
  } catch (error) {
    const clipIds = created.map((item) => item.clipId)

    for (const clipId of clipIds) input.audioBufferCache.removeBuffer(clipId)
    input.removeLocalClips(clipIds)

    const outcomes = await Promise.allSettled([
      createLocalTimelineRepository(input.projectId).deleteClips(clipIds),
      ...trimmed.map(restoreTiming),
    ])

    const failures = outcomes.flatMap((outcome) => outcome.status === 'rejected' ? [outcome.reason] : [])

    if (failures.length === 0) throw error

    throw new AggregateError([error, ...failures], `${String(error)} The split could not be fully undone: ${failures.map(String).join('; ')}`)
  }

  return created
}

const splitResultSchema = z.object({
  result: z.array(z.string().nullable()),
  completionOwner: z.enum(['background', 'caller']),
})

// The split is one durable outbox operation. Offline, or when another drain finishes it first, the outbox owns the undo entry
// and nothing is projected here; the halves arrive through the subscription.
const createCloudSplit = async (input: SplitCommitInput, items: BatchClipCreateItem[], pendingEntry: SplitEntry) => {
  const { userId } = input

  if (!userId) throw new Error('A cloud split needs a signed-in user.')

  try {
    return await createProjectedClips({
      projectId: input.projectId,
      items,
      basisTempoBpm: input.basisTempoBpm,
      createMany: async (creates, operationId) => {
        let offset = 0

        const splits = input.plan.map((planned) => {
          const halves = creates.slice(offset, offset + planned.creates.length)
          offset += planned.creates.length
          const timing = normalizeClipTimingPatch(timingOf(planned.left))

          return {
            timing: { clipId: planned.clip.id, ...timing, basisTempoBpm: input.basisTempoBpm, fades: planned.left.fades ? normalizeClipFades(planned.left.fades, timing.duration) : undefined },
            expected: { startSec: planned.clip.startSec, duration: planned.clip.duration },
            creates: halves,
          }
        })

        const published = splitResultSchema.parse(await publishDurableSharedTimelineOperation({
          projectId: input.projectId,
          userId,
          operation: buildSharedClipSplitOperation({ splits }, operationId),
          completion: { kind: 'clips.split', entry: pendingEntry },
          completionOwner: 'caller',
          throwQueued: true,
        }))

        if (published.completionOwner === 'background') throw new SharedOutboxQueuedError('clips.split', operationId)

        return published.result
      },
      insertLocalClip: input.insertLocalClip,
      audioBufferCache: input.audioBufferCache,
      grantClipWrites: input.grantClipWrites,
      grantScope: { projectId: input.projectId, userId },
    })
  } catch (error) {
    if (isSharedOutboxQueuedError(error)) return undefined
    throw error
  }
}

const buildSplitEntry = (input: SplitCommitInput, items: readonly BatchClipCreateItem[], created: readonly SplitCreated[]): SplitEntry => {
  const trackRefs = new Map(input.plan.map((planned) => [planned.trackId, planned.trackRef]))

  const entries: HistoryEntry[] = [
    ...created.map((item, index) => buildClipCreateHistoryEntry({
      projectId: input.projectId,
      trackId: item.trackId,
      trackRef: trackRefs.get(item.trackId),
      clipId: item.clipId,
      clip: item.clip,
      freezeSourceClipKey: items[index]?.freezeSourceClipKey,
    })),
    ...input.plan.map((planned) => buildClipTimingHistoryEntry({
      projectId: input.projectId,
      clip: planned.clip,
      from: timingOf(planned.clip),
      to: timingOf(planned.left),
    })),
  ]

  return { type: 'section-edit', projectId: input.projectId, basisTempoBpm: input.basisTempoBpm, data: { entries } }
}

// One user command: every right half is created, the originals are shortened, and one history entry reverses all of it.
// A cloud split the outbox still holds returns no entry; the outbox pushes it when the server applies the split.
export const commitTimelineSplit = async (input: SplitCommitInput) => {
  if (input.plan.length === 0) return undefined

  const items: BatchClipCreateItem[] = input.plan.flatMap((planned) => planned.creates.map((clip) => ({
    trackId: planned.trackId,
    freezeSourceClipKey: trackFreezeClipKey(planned.clip),
    buffer: input.bufferOf?.(planned.clip) ?? planned.clip.buffer,
    clip,
  })))

  const created = isLocalId('project', input.projectId)
    ? await createLocalSplit(input, items)
    : await createCloudSplit(input, items, buildSplitEntry(input, items, items.map((item) => ({ trackId: item.trackId, clipId: '', clip: item.clip }))))

  if (!created) return { created: [], entry: undefined }

  for (const planned of input.plan) input.commitClipTiming(planned.clip.id, timingOf(planned.left))

  return { created, entry: buildSplitEntry(input, items, created) }
}
