import { getTrackChannelRole } from '@daw-browser/timeline-core/track-routing'
import type { TrackFreeze } from '@daw-browser/timeline-core/track-freeze'
import type { ExternalSidechainRoute, Track } from '@daw-browser/timeline-core/types'

export type TrackFreezeRefusal =
  | 'not-a-track'
  | 'no-clips'
  | 'already-frozen'
  | 'sidechain-target'
  | 'unavailable-sample-assets'
  | 'warp-markers'
  | 'manual-override'

export type TrackFreezeEligibility =
  | { eligible: true }
  | { eligible: false; reason: TrackFreezeRefusal }

// The derived clips of a freeze convert the file offset of a trim linearly (sourceBpm over rendered BPM). Warp markers and a
// source beat offset bend that mapping, so such clips are refused instead of read at the wrong place.
const hasWarpMap = (track: Track) => track.clips.some(({ audioWarp }) => (
  audioWarp?.enabled === true && ((audioWarp.markers?.length ?? 0) > 0 || (audioWarp.sourceBeatOffset ?? 0) !== 0)
))

export const getTrackFreezeEligibility = (input: {
  track: Track
  existingFreeze: TrackFreeze | undefined
  sidechainRoutes: readonly ExternalSidechainRoute[]
  unavailableSampleAssetKeys: readonly string[]
  manualVstOverrideActive: boolean
}): TrackFreezeEligibility => {
  const { track } = input

  const reason: TrackFreezeRefusal | undefined = getTrackChannelRole(track) !== 'track'
    ? 'not-a-track'
    : track.clips.length === 0
      ? 'no-clips'
      : input.existingFreeze
        ? 'already-frozen'
        : input.sidechainRoutes.some((route) => route.targetTrackId === track.id)
          ? 'sidechain-target'
          : input.unavailableSampleAssetKeys.length > 0
            ? 'unavailable-sample-assets'
            : hasWarpMap(track)
              ? 'warp-markers'
              : input.manualVstOverrideActive
                ? 'manual-override'
                : undefined

  return reason ? { eligible: false, reason } : { eligible: true }
}
