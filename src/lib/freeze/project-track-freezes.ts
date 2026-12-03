import type { TrackFreeze } from '@daw-browser/timeline-core/track-freeze'
import type { Track } from '@daw-browser/timeline-core/types'

// Puts each freeze on the runtime track it belongs to. Local rows and Convex rows both end here; a freeze whose track is
// gone is dropped, and a track without a freeze keeps its identity.
export const projectTrackFreezes = <Frozen extends Pick<Track, 'id'>>(
  tracks: readonly Frozen[],
  freezes: readonly TrackFreeze[],
): Array<Frozen & { freeze?: TrackFreeze }> => {
  const freezeByTrackId = new Map(freezes.map((freeze) => [freeze.trackId, freeze]))

  return tracks.map((track) => {
    const freeze = freezeByTrackId.get(track.id)

    return freeze ? { ...track, freeze } : track
  })
}
