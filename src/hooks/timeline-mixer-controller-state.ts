import { resolveTrackMixView } from '~/lib/timeline-mix-authority'
import type { LocalMixPatch } from '~/lib/timeline-storage'
import type { Track } from '@daw-browser/timeline-core/types'
import type { LocalTrackRouting, ServerTrackState } from './timeline-mixer-controller-types'
import type { PendingTrackMixState } from '~/lib/timeline-mixer-pending'

export const readTrackRoutingSnapshot = (input: {
  track?: Track
  local?: LocalMixPatch
  pending: Map<Track['id'], LocalTrackRouting>
  trackId: Track['id']
}): LocalTrackRouting => {
  const pendingRouting = input.pending.get(input.trackId)

  if (pendingRouting) return pendingRouting

  if (input.local?.sends !== undefined || input.local?.outputTargetId !== undefined) {
    return {
      sends: input.local.sends ?? input.track?.sends ?? [],
      outputTargetId: input.local.outputTargetId ?? undefined,
    }
  }

  return {
    sends: input.track?.sends ?? [],
    outputTargetId: input.track?.outputTargetId,
  }
}

export const readTrackMixSnapshot = (input: {
  trackId: Track['id']
  track?: Track
  local?: LocalMixPatch
  server: ServerTrackState | null
  pendingVolume?: number
  pendingMix?: PendingTrackMixState
  canWriteSharedMix: boolean
  syncMix: boolean
}) => resolveTrackMixView({
  canWriteSharedMix: input.canWriteSharedMix,
  syncMix: input.syncMix,
  current: { volume: input.track?.volume, muted: input.track?.muted, soloed: input.track?.soloed },
  local: input.local,
  server: {
    volume: input.server?.serverVolumes.get(input.trackId),
    muted: input.server?.serverMuted.get(input.trackId),
    soloed: input.server?.serverSoloed.get(input.trackId),
  },
  pendingShared: {
    volume: input.pendingVolume,
    muted: input.pendingMix?.muted,
    soloed: input.pendingMix?.soloed,
  },
})

export const readTrackPanSnapshot = (input: {
  trackId: Track['id']
  track?: Track
  local?: LocalMixPatch
  server: ServerTrackState | null
  pendingPan?: number
  canWriteSharedMix: boolean
  syncMix: boolean
}) => {
  const currentPan = input.track?.pan ?? 0
  const localPan = input.local?.pan
  const serverPan = input.server?.serverPans?.get(input.trackId)

  if (input.canWriteSharedMix) return input.pendingPan ?? serverPan ?? currentPan

  if (input.syncMix) return serverPan ?? currentPan ?? localPan ?? 0

  return localPan ?? currentPan ?? serverPan ?? 0
}

export const deleteMissingKeys = <T,>(map: Map<Track['id'], T>, trackIds: Set<Track['id']>) => {
  for (const trackId of map.keys()) {
    if (!trackIds.has(trackId)) map.delete(trackId)
  }
}
