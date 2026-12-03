import { frozenEditRefusalMessages } from '@daw-browser/control-core'
import type { Track } from '@daw-browser/timeline-core/types'

type ClipMove = { clipId: string; trackId: Track['id']; startSec: number }

// A clip dragged into a frozen track has no window there to play. Dropping it inside its own track, or out of a frozen one, is fine.
export const frozenMoveRefusal = (
  tracks: readonly Pick<Track, 'id' | 'freeze'>[],
  moves: readonly ClipMove[],
  previous: ReadonlyMap<string, Pick<ClipMove, 'trackId'>>,
) => {
  const frozenTrackIds = new Set(tracks.filter((track) => track.freeze).map((track) => track.id))

  return moves.some((move) => frozenTrackIds.has(move.trackId) && previous.get(move.clipId)?.trackId !== move.trackId)
    ? frozenEditRefusalMessages['windowless-clip']
    : undefined
}
