import { isLocalId } from '@daw-browser/shared'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'
import { buildTrackMixMutationInput, buildTrackPanMutationInput, buildTrackVolumeMutationInput } from '~/lib/track-mutation-args'
import { buildTrackRoutingMutationInput } from '~/lib/track-routing-state'
import type { LocalMixPatch } from '~/lib/timeline-storage'
import type { Track, TrackRouting } from '@daw-browser/timeline-core/types'
import type { Deps } from './exec'

const isLocalHistoryProject = (deps: Pick<Deps, 'projectId'>) => isLocalId('project', deps.projectId)

export const persistHistoryTrackRouting = async (deps: Deps, trackId: Track['id'], routing: TrackRouting) => {
  if (isLocalHistoryProject(deps)) {
    await createLocalTimelineRepository(deps.projectId).updateTrack({
      trackId,
      outputTargetId: routing.outputTargetId ?? null,
      sends: routing.sends ?? [],
    })

    return
  }

  await deps.convexClient.mutation(
    deps.convexApi.tracks.setRouting,
    buildTrackRoutingMutationInput({
      trackId,
      routing: { sends: routing.sends ?? [], outputTargetId: routing.outputTargetId },
    }),
  )
}

export const persistHistoryTrackMixState = async (
  deps: Pick<Deps, 'convexClient' | 'convexApi' | 'userId'>,
  trackId: Track['id'],
  mix: { muted?: boolean; soloed?: boolean },
) => {
  if (mix.muted === undefined && mix.soloed === undefined) return

  await deps.convexClient.mutation(deps.convexApi.tracks.setMix, buildTrackMixMutationInput({
    trackId,
    muted: mix.muted,
    soloed: mix.soloed,
  }))
}

export const persistHistoryTrackVolume = async (
  deps: Deps,
  trackId: Track['id'],
  volume: number,
  scope?: 'local' | 'shared',
) => {
  if (isLocalHistoryProject(deps)) {
    await createLocalTimelineRepository(deps.projectId).updateTrack({ trackId, volume })
  } else if (scope === 'local') {
    deps.persistLocalMix(deps.projectId, trackId, { volume } satisfies LocalMixPatch)
  } else {
    await deps.convexClient.mutation(
      deps.convexApi.tracks.setVolume,
      buildTrackVolumeMutationInput({ trackId, volume }),
    )
  }
}

export const persistHistoryTrackPan = async (
  deps: Deps,
  trackId: Track['id'],
  pan: number,
  scope?: 'local' | 'shared',
) => {
  if (isLocalHistoryProject(deps)) {
    await createLocalTimelineRepository(deps.projectId).updateTrack({ trackId, pan })

    return
  }

  if (scope === 'local') {
    deps.persistLocalMix(deps.projectId, trackId, { pan } satisfies LocalMixPatch)
  } else {
    await deps.convexClient.mutation(
      deps.convexApi.tracks.serverSetPan,
      buildTrackPanMutationInput({ trackId, pan }),
    )
  }
}

export const persistHistoryTrackMix = async (
  deps: Deps,
  trackId: Track['id'],
  patch: { muted?: boolean; soloed?: boolean },
  scope?: 'local' | 'shared',
) => {
  if (isLocalHistoryProject(deps)) {
    await createLocalTimelineRepository(deps.projectId).updateTrack({ trackId, ...patch })
  } else if (scope !== 'local') {
    await persistHistoryTrackMixState(deps, trackId, patch)
  } else {
    deps.persistLocalMix(deps.projectId, trackId, patch)
  }
}
