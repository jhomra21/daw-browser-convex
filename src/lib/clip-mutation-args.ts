import type { FunctionArgs } from 'convex/server'

import { normalizeClipStartSec } from '@daw-browser/shared'
import { toCloudClipId, toCloudTrackIdOptional } from '~/lib/cloud-id-args'
import type { convexApi } from '~/lib/convex'

export function buildClipMoveMutationInput(input: {
  clipId: string
  startSec: number
  basisTempoBpm?: number
  toTrackId?: string
}): FunctionArgs<typeof convexApi.clips.move> {
  return {
    clipId: toCloudClipId(input.clipId),
    startSec: normalizeClipStartSec(input.startSec),
    basisTempoBpm: input.basisTempoBpm,
    toTrackId: toCloudTrackIdOptional(input.toTrackId),
  }
}

export function buildClipRemoveManyMutationInput(input: {
  projectId: string
  clipIds: string[]
  operationId: string
}): FunctionArgs<typeof convexApi.clips.removeMany> {
  return {
    projectId: input.projectId,
    clipIds: input.clipIds.map(toCloudClipId),
    operationId: input.operationId,
  }
}
