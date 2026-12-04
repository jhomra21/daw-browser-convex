import { isLocalId, normalizeClipTimingPatch, type JsonValue, type SharedTimelineOperation } from '@daw-browser/shared'
import { normalizeClipFades, type ClipFades } from '@daw-browser/timeline-core/clip-fades'
import { trackFreezeClipKey } from '@daw-browser/timeline-core/track-freeze'
import type { Track } from '@daw-browser/timeline-core/types'
import { buildClipCreateHistoryEntry, createProjectedClips, createProjectedLocalClips, type BatchClipCreateItem } from '~/lib/clip-create'
import type { ClipBufferWriter } from '~/lib/clip-buffer-cache'
import type { OptimisticGrantScope } from '~/lib/optimistic-grant-scope'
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
  plan: readonly PlannedClipSplit[]
  insertLocalClip: (trackId: Track['id'], clip: RuntimeClip) => void
  removeLocalClips: (clipIds: Iterable<string>) => void
  commitClipTiming: (clipId: string, patch: SplitTiming) => void
  audioBufferCache: ClipBufferWriter
  bufferOf?: (clip: RuntimeClip) => AudioBuffer | null
  // Cloud projects: sends the one shared operation that writes every create and trim together.
  publish?: (operation: SharedTimelineOperation) => Promise<JsonValue>
  grantClipWrites?: (clipIds: Iterable<string>, scope?: OptimisticGrantScope | null) => void
}

const isString = (value: JsonValue): value is string => typeof value === 'string'

// A create is written before the trim that shortens its source. A refused trim takes the creates back, so no half of a split stays.
const createLocalSplit = async (input: SplitCommitInput, items: BatchClipCreateItem[]) => {
  const created = await createProjectedLocalClips({
    projectId: input.projectId,
    items,
    insertLocalClip: input.insertLocalClip,
    removeLocalClips: input.removeLocalClips,
    audioBufferCache: input.audioBufferCache,
  })

  const writes = createTimelineClipWriteAdapter({ projectId: input.projectId, userId: input.userId })
  const trimmed: PlannedClipSplit[] = []

  try {
    for (const planned of input.plan) {
      await writes.updateClipTiming({ clipId: planned.clip.id, ...timingOf(planned.left) })
      trimmed.push(planned)
    }
  } catch (error) {
    const clipIds = created.map((item) => item.clipId)
    await createLocalTimelineRepository(input.projectId).deleteClips(clipIds)
    input.removeLocalClips(clipIds)

    for (const clipId of clipIds) input.audioBufferCache.removeBuffer(clipId)

    // The error that stopped the split is the one to report; a trim that cannot be put back adds nothing to it.
    await Promise.allSettled(trimmed.map((planned) => writes.updateClipTiming({ clipId: planned.clip.id, ...timingOf(planned.clip) })))
    throw error
  }

  return created
}

const createCloudSplit = async (input: SplitCommitInput, items: BatchClipCreateItem[]) => {
  const { publish, userId } = input

  if (!publish || !userId) throw new Error('A cloud split needs a signed-in user and a publisher.')

  return await createProjectedClips({
    projectId: input.projectId,
    items,
    createMany: async (creates, operationId) => {
      let offset = 0

      const splits = input.plan.map((planned) => {
        const halves = creates.slice(offset, offset + planned.creates.length)
        offset += planned.creates.length
        const timing = normalizeClipTimingPatch(timingOf(planned.left))

        return {
          timing: { clipId: planned.clip.id, ...timing, fades: planned.left.fades ? normalizeClipFades(planned.left.fades, timing.duration) : undefined },
          creates: halves,
        }
      })

      const result = await publish(buildSharedClipSplitOperation({ splits }, operationId))

      return Array.isArray(result) ? result.map((id) => isString(id) ? id : null) : []
    },
    insertLocalClip: input.insertLocalClip,
    audioBufferCache: input.audioBufferCache,
    grantClipWrites: input.grantClipWrites,
    grantScope: { projectId: input.projectId, userId },
  })
}

// One user command: every right half is created, the originals are shortened, and one history entry reverses all of it.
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
    : await createCloudSplit(input, items)

  const trackRefs = new Map(input.plan.map((planned) => [planned.trackId, planned.trackRef]))

  const entries: HistoryEntry[] = [
    ...created.map((item) => buildClipCreateHistoryEntry({
      projectId: input.projectId,
      trackId: item.trackId,
      trackRef: trackRefs.get(item.trackId),
      clipId: item.clipId,
      clip: item.clip,
    })),
    ...input.plan.map((planned) => buildClipTimingHistoryEntry({
      projectId: input.projectId,
      clip: planned.clip,
      from: timingOf(planned.clip),
      to: timingOf(planned.left),
    })),
  ]

  for (const planned of input.plan) input.commitClipTiming(planned.clip.id, timingOf(planned.left))

  const entry: HistoryEntry = { type: 'section-edit', projectId: input.projectId, data: { entries } }

  return { created, entry }
}
