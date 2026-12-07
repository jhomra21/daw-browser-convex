import { z } from 'zod'
import { hashMidiClipSyncV1 } from '@daw-browser/control'
import { isLocalId } from '@daw-browser/shared'
import type { Track } from '@daw-browser/timeline-core/types'
import { buildClipCreateHistoryEntry, createProjectedClips, createProjectedLocalClips, type BatchClipCreateItem } from '~/lib/clip-create'
import type { ClipBufferWriter } from '~/lib/clip-buffer-cache'
import type { OptimisticGrantScope } from '~/lib/optimistic-grant-scope'
import { buildSharedClipConsolidateOperation, publishSharedTimelineOperation } from '~/lib/shared-timeline-operations-api'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'
import type { PlannedMidiConsolidation } from '~/lib/timeline-consolidate'
import type { RuntimeClip, RuntimeTrack } from '~/lib/timeline-runtime-types'
import { buildClipDeleteHistoryEntry } from '~/lib/undo/builders'
import type { HistoryEntry } from '~/lib/undo/types'

type ConsolidateCommitInput = {
  projectId: string
  userId: string | undefined
  basisTempoBpm?: number
  // The tracks the plan was made from; the delete entry snapshots the sources out of them.
  tracks: readonly RuntimeTrack[]
  plan: readonly PlannedMidiConsolidation[]
  insertLocalClip: (trackId: Track['id'], clip: RuntimeClip) => void
  removeLocalClips: (clipIds: Iterable<string>) => void
  audioBufferCache: ClipBufferWriter
  grantClipWrites?: (clipIds: Iterable<string>, scope?: OptimisticGrantScope | null) => void
}

type Created = Awaited<ReturnType<typeof createProjectedClips>>

const consolidateResultSchema = z.object({
  createdIds: z.array(z.string()),
  recoveries: z.array(z.object({ sourceClipId: z.string(), recoveryId: z.string() })),
})

// The merged clips are written before the sources go. A refused delete takes them back, so the sources are never lost.
const consolidateLocal = async (input: ConsolidateCommitInput, items: BatchClipCreateItem[], sourceIds: string[]) => {
  const created = await createProjectedLocalClips({
    projectId: input.projectId,
    items,
    insertLocalClip: input.insertLocalClip,
    removeLocalClips: input.removeLocalClips,
    audioBufferCache: input.audioBufferCache,
  })

  try {
    await createLocalTimelineRepository(input.projectId).deleteClips(sourceIds)
  } catch (error) {
    const clipIds = created.map((item) => item.clipId)
    input.removeLocalClips(clipIds)
    await createLocalTimelineRepository(input.projectId).deleteClips(clipIds)
    throw error
  }

  return { created, recoveryIdsByClipId: new Map<string, string>() }
}

// The server writes the merged clips and the deletes in one transaction, so a refusal leaves the timeline as it was.
const consolidateCloud = async (input: ConsolidateCommitInput, items: BatchClipCreateItem[]) => {
  const { userId } = input
  const recoveryIdsByClipId = new Map<string, string>()

  if (!userId) throw new Error('A cloud consolidate needs a signed-in user.')

  const created: Created = await createProjectedClips({
    projectId: input.projectId,
    items,
    basisTempoBpm: input.basisTempoBpm,
    createMany: async (creates, operationId) => {
      let offset = 0

      const consolidations = input.plan.map((planned) => {
        const own = creates.slice(offset, offset + planned.creates.length)
        offset += planned.creates.length

        const sources = planned.sources.flatMap((clip) => clip.midi ? [{
          clipId: clip.id,
          startSec: clip.startSec,
          duration: clip.duration,
          midiOffsetBeats: clip.midiOffsetBeats,
          midiDigest: hashMidiClipSyncV1(clip.midi),
          name: clip.name,
          color: clip.color,
        }] : [])

        return { creates: own, sources }
      })

      const result = consolidateResultSchema.parse(await publishSharedTimelineOperation(
        input.projectId,
        buildSharedClipConsolidateOperation({ consolidations }, operationId),
      ))

      for (const recovery of result.recoveries) recoveryIdsByClipId.set(recovery.sourceClipId, recovery.recoveryId)

      return result.createdIds
    },
    insertLocalClip: input.insertLocalClip,
    audioBufferCache: input.audioBufferCache,
    grantClipWrites: input.grantClipWrites,
    grantScope: { projectId: input.projectId, userId },
  })

  return { created, recoveryIdsByClipId }
}

// One user command: the merged clips are created, the sources are deleted, and one history entry reverses all of it.
export const commitTimelineConsolidate = async (input: ConsolidateCommitInput) => {
  if (input.plan.length === 0) return undefined

  const items: BatchClipCreateItem[] = input.plan.flatMap((planned) => planned.creates.map((clip) => ({ trackId: planned.trackId, clip })))
  const sourceIds = input.plan.flatMap((planned) => planned.sources.map((clip) => clip.id))

  const { created, recoveryIdsByClipId } = isLocalId('project', input.projectId)
    ? await consolidateLocal(input, items, sourceIds)
    : await consolidateCloud(input, items)

  input.removeLocalClips(sourceIds)

  const trackRefs = new Map(input.plan.map((planned) => [planned.trackId, planned.trackRef]))

  const entries: HistoryEntry[] = [
    ...created.map((item) => buildClipCreateHistoryEntry({
      projectId: input.projectId,
      trackId: item.trackId,
      trackRef: trackRefs.get(item.trackId),
      clipId: item.clipId,
      clip: item.clip,
    })),
    buildClipDeleteHistoryEntry({ projectId: input.projectId, tracks: [...input.tracks], clipIds: sourceIds, recoveryIdsByClipId }),
  ]

  // The merged clip leads each track's creates; what a time range leaves of the sources follows it.
  let offset = 0

  const consolidated = input.plan.flatMap((planned) => {
    const merged = created[offset]
    offset += planned.creates.length

    return merged ? [merged] : []
  })

  return { created, consolidated, entry: { type: 'section-edit' as const, projectId: input.projectId, basisTempoBpm: input.basisTempoBpm, data: { entries } } }
}
