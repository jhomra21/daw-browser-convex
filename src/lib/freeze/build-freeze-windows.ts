import { trackFreezeClipKey, type FrozenWindow, type TrackFreezeSegment } from '@daw-browser/timeline-core/track-freeze'
import type { Clip } from '@daw-browser/timeline-core/types'
import { clipContentOffsetFileSec } from './apply-track-freezes'

/**
 * One window per clip of a rendered group. File time is timeline time minus the segment start, because the render
 * is aligned to the group start. The tail of every clip runs to the end of the file; a later clip or the next
 * clip's start cuts it when the frozen track plays (see deriveFrozenTrackClips).
 */
export const buildFreezeWindows = (input: {
  segment: Pick<TrackFreezeSegment, 'id' | 'startSec' | 'durationSec'>
  clips: readonly Clip[]
  renderedBpm: number
  windowId: (clip: Clip) => string
}) => {
  const windows: FrozenWindow[] = []
  const clipWindowIds: Record<string, string> = {}

  for (const clip of input.clips) {
    const leftPadSec = clip.midi === undefined ? Math.max(0, clip.leftPadSec ?? 0) : 0
    const bodyEndFileSec = Math.min(input.segment.durationSec, clip.startSec + clip.duration - input.segment.startSec)
    const id = input.windowId(clip)

    windows.push({
      id,
      segmentId: input.segment.id,
      contentOriginFileSec: clip.startSec + leftPadSec - input.segment.startSec - clipContentOffsetFileSec(clip, input.renderedBpm),
      bodyEndFileSec,
      tailEndFileSec: Math.max(bodyEndFileSec, input.segment.durationSec),
    })
    clipWindowIds[trackFreezeClipKey(clip)] = id
  }

  return { windows, clipWindowIds }
}
