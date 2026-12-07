import { mutation } from './_generated/server'
import { v } from 'convex/values'

import { getClipWriteAccess } from './clipWrites'
import {
  buildClipRowTimingPatch,
  clipCreateItemValidator,
  createOwnedClip,
  isTrackLockedByOther,
  removeManyForUser,
  restoreDeletedForUser,
  setClipTimingRow,
  timingAtCurrentProjectTempo,
} from './clips'
import { fail } from './errors'
import { requireAuthenticatedUserId } from './identity'
import { requireProjectRole } from './projectAccess'
import { withProjectEdit } from './projectRows'
import { runSharedOperationOnce } from './sharedOperationResults'
import { audioWarpValidator, clipFadesValidator } from './validators'

type SectionEditResult = {
  createdIds: string[]
  restoredClipIds: string[]
  recoveries: Array<{ sourceClipId: string; recoveryId: string }>
}

// One transaction for a clip-only history section (consolidate, split): any refusal throws, which rolls back every
// delete, restore, create and timing already written, so the project never holds both sides of the edit.
export const apply = mutation({
  args: {
    projectId: v.string(),
    operationId: v.string(),
    deleteClipIds: v.array(v.string()),
    restoreRecoveryIds: v.array(v.string()),
    creates: v.array(clipCreateItemValidator),
    timings: v.array(v.object({
      clipId: v.string(),
      startSec: v.number(),
      duration: v.number(),
      basisTempoBpm: v.optional(v.number()),
      leftPadSec: v.optional(v.number()),
      bufferOffsetSec: v.optional(v.number()),
      midiOffsetBeats: v.optional(v.number()),
      audioWarp: v.optional(audioWarpValidator),
      fades: v.optional(clipFadesValidator),
    })),
  },
  handler: async (ctx, { projectId, operationId, deleteClipIds, restoreRecoveryIds, creates, timings }) => {
    const userId = await requireAuthenticatedUserId(ctx)
    await requireProjectRole(ctx, projectId, userId, ['owner', 'editor'])

    const result = await runSharedOperationOnce(ctx, {
      projectId,
      userId,
      operationId,
      isResult: (value): value is SectionEditResult => typeof value === 'object' && value !== null && 'createdIds' in value && Array.isArray(value.createdIds),
      run: async (): Promise<SectionEditResult> => {
        if (deleteClipIds.length + restoreRecoveryIds.length + creates.length + timings.length === 0) fail('validation', 'A section edit requires at least one change.')
        const removeIds = deleteClipIds.map((clipId) => ctx.db.normalizeId('clips', clipId) ?? fail('validation', `Invalid clip deletion ID: ${clipId}.`))
        const restoredClipIds: string[] = []
        const createdIds: string[] = []

        const removed = await withProjectEdit(ctx, projectId, async (edit) => {
          // Restores first, so the recovery slots they free are there for the deletes that follow.
          for (const recoveryId of restoreRecoveryIds) {
            const restored = await restoreDeletedForUser(ctx, userId, recoveryId, edit)

            if (restored.status === 'rejected') fail('validation', `Clip restore was refused: ${'reason' in restored ? restored.reason : 'the recovery is unavailable'}.`)
            const restoredId = ctx.db.normalizeId('clips', restored.clipId)

            if (restoredId && (await ctx.db.get(restoredId))?.projectId !== projectId) fail('validation', 'Restored clips must belong to the requested project.')
            restoredClipIds.push(restored.clipId)
          }

          const deleted = removeIds.length > 0 ? await removeManyForUser(ctx, removeIds, userId, projectId, operationId, edit) : undefined

          for (const item of creates) {
            const trackId = ctx.db.normalizeId('tracks', item.trackId)

            if (!trackId || item.projectId !== projectId) fail('validation', 'Created clips must belong to the requested project.')
            const created = await createOwnedClip(ctx, { ...item, trackId, userId })

            if (!created) fail('forbidden', 'Actor cannot create this clip.')
            createdIds.push(created)
          }

          for (const { clipId: clipIdText, ...timing } of timings) {
            const clipId = ctx.db.normalizeId('clips', clipIdText)

            if (!clipId) fail('not-found', `Clip timing target was not found: ${clipIdText}.`)
            const access = await getClipWriteAccess(ctx, clipId, userId)

            if (!access || access.clip.projectId !== projectId) fail('forbidden', 'Actor cannot edit this clip.')

            if (await isTrackLockedByOther(ctx, access.clip.trackId, userId)) fail('forbidden', 'Actor cannot edit clips on a locked track.')
            const written = await setClipTimingRow(ctx, { projectId, clipId, patch: buildClipRowTimingPatch(access.clip, await timingAtCurrentProjectTempo(ctx, access.clip, timing)) })

            if (!written.snapshotChanged) fail('validation', 'Clip timing did not change.')
          }

          edit.stamp()

          return deleted
        })

        return { createdIds, restoredClipIds, recoveries: removed?.recoveries ?? [] }
      },
    })

    // A stored result is answered again after a lost reply, possibly after other edits: say which of its clips are gone now, so the caller never shows them.
    const absentClipIds: string[] = []

    for (const clipId of [...result.createdIds, ...result.restoredClipIds]) {
      const id = ctx.db.normalizeId('clips', clipId)

      if (!id || !(await ctx.db.get(id))) absentClipIds.push(clipId)
    }

    return { ...result, absentClipIds }
  },
})
