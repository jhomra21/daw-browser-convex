import { createMemo, type Accessor } from 'solid-js'

import { createTimelineTrackIndex } from '@daw-browser/timeline-core/track-index'
import { normalizeTrackRouting } from '@daw-browser/timeline-core/track-routing'
import type { Track } from '@daw-browser/timeline-core/types'
import { isTrackRoutingEqual } from '~/lib/track-routing-state'
import { isPendingTrackMixStateEqual, reuseMapIfEqual } from '~/lib/timeline-mixer-pending'
import type { LocalTrackRouting, ServerTrackState } from './timeline-mixer-controller-types'
import type { PendingTrackMixState } from '~/lib/timeline-mixer-pending'

export const createTimelineMixerPendingViews = (input: {
  serverTrackState: Accessor<ServerTrackState | null>
  tracks: Accessor<Track[]>
  sharedVolumes: Accessor<Map<Track['id'], number>>
  sharedPans: Accessor<Map<Track['id'], number>>
  sharedRouting: Accessor<Map<Track['id'], LocalTrackRouting>>
  sharedMix: Accessor<Map<Track['id'], PendingTrackMixState>>
}) => {
  const trackIndex = createMemo(() => createTimelineTrackIndex(input.tracks()))

  const pendingSharedTrackVolumes = createMemo((previous: Map<Track['id'], number> = new Map()) => {
    const serverState = input.serverTrackState()
    const next = new Map<Track['id'], number>()

    for (const [trackId, volume] of input.sharedVolumes()) {
      const serverVolume = serverState?.serverVolumes.get(trackId)

      if (serverVolume !== undefined && Math.abs(serverVolume - volume) < 1e-6) continue
      next.set(trackId, volume)
    }

    return reuseMapIfEqual(previous, next, (left, right) => right !== undefined && Math.abs(left - right) < 1e-6)
  })

  const pendingSharedTrackPans = createMemo((previous: Map<Track['id'], number> = new Map()) => {
    const serverState = input.serverTrackState()
    const next = new Map<Track['id'], number>()

    for (const [trackId, pan] of input.sharedPans()) {
      const serverPan = serverState?.serverPans?.get(trackId) ?? trackIndex().trackById.get(trackId)?.pan

      if (serverPan !== undefined && Math.abs(serverPan - pan) < 1e-6) continue
      next.set(trackId, pan)
    }

    return reuseMapIfEqual(previous, next, (left, right) => right !== undefined && Math.abs(left - right) < 1e-6)
  })

  const pendingSharedTrackRouting = createMemo((previous: Map<Track['id'], LocalTrackRouting> = new Map()) => {
    const serverState = input.serverTrackState()
    const tracks = input.tracks()
    const next = new Map<Track['id'], LocalTrackRouting>()

    for (const [trackId, routing] of input.sharedRouting()) {
      if (!serverState) {
        next.set(trackId, routing)
        continue
      }

      const normalized = normalizeTrackRouting(trackIndex().trackById.get(trackId), routing, tracks)
      const serverValue = serverState.serverRouting.get(trackId)

      if (serverValue && isTrackRoutingEqual(serverValue, normalized)) continue
      next.set(trackId, normalized)
    }

    return reuseMapIfEqual(previous, next, (left, right) => !!right && isTrackRoutingEqual(left, right))
  })

  const pendingSharedTrackMix = createMemo((previous: Map<Track['id'], PendingTrackMixState> = new Map()) => {
    const serverState = input.serverTrackState()
    const next = new Map<Track['id'], PendingTrackMixState>()

    for (const [trackId, mix] of input.sharedMix()) {
      const nextMix: PendingTrackMixState = {}
      const serverMuted = serverState?.serverMuted.get(trackId)
      const serverSoloed = serverState?.serverSoloed.get(trackId)

      if (mix.muted !== undefined && mix.muted !== serverMuted) nextMix.muted = mix.muted

      if (mix.soloed !== undefined && mix.soloed !== serverSoloed) nextMix.soloed = mix.soloed

      if (nextMix.muted !== undefined || nextMix.soloed !== undefined) next.set(trackId, nextMix)
    }

    return reuseMapIfEqual(previous, next, (left, right) => !!right && isPendingTrackMixStateEqual(left, right))
  })

  return { pendingSharedTrackVolumes, pendingSharedTrackPans, pendingSharedTrackRouting, pendingSharedTrackMix }
}
