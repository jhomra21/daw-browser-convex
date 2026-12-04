import { splitClip, type ClipSplit } from '@daw-browser/timeline-core/split-clip'
import type { ClipCreateSnapshot } from '@daw-browser/shared'
import type { Track } from '@daw-browser/timeline-core/types'
import type { InsertMarker } from '~/lib/insert-marker'
import type { RuntimeClip, RuntimeTrack } from '~/lib/timeline-runtime-types'
import type { TimelineRangeSelection } from '~/lib/timeline-range-selection'
import { buildTrimmedClipCreateSnapshot } from '~/lib/timeline-section-edit'
import { getTrackHistoryRef } from '~/lib/undo/refs'

// Where to cut: every clip on some tracks, or one clip.
export type SplitTarget =
  | { cuts: readonly number[]; trackIds: ReadonlySet<Track['id']> }
  | { cuts: readonly number[]; clipId: string }

export type PlannedClipSplit = {
  trackId: Track['id']
  trackRef: string
  clip: RuntimeClip
  // The original clip keeps this first piece; every later piece becomes a new clip.
  left: ClipSplit['left']
  creates: ClipCreateSnapshot[]
}

// Like Live: a time selection isolates its range by cutting at both edges, else the insert marker cuts on its tracks.
export const timelineSplitTarget = (range: TimelineRangeSelection | null, marker: InsertMarker): SplitTarget => (
  range
    ? { cuts: [range.startSec, range.endSec], trackIds: new Set(range.trackIds) }
    : { cuts: [marker.sec], trackIds: new Set(marker.trackIds) }
)

const planClipSplit = (track: RuntimeTrack, clip: RuntimeClip, cuts: readonly number[], bpm: number): PlannedClipSplit[] => {
  const endSec = clip.startSec + clip.duration
  const inside = cuts.filter((cutSec) => cutSec > clip.startSec && cutSec < endSec)
  const [firstCut] = inside
  const split = firstCut === undefined ? null : splitClip({ ...clip, bufferDurationSec: clip.buffer?.duration }, firstCut, bpm)

  if (!split) return []
  const bounds = [...inside, endSec]

  return [{
    trackId: track.id,
    trackRef: getTrackHistoryRef(track),
    clip,
    // A frozen track locks its clips' fades, so the original keeps the ones it has.
    left: track.freeze ? { ...split.left, fades: clip.fades } : split.left,
    creates: inside.map((startSec, index) => buildTrimmedClipCreateSnapshot(clip, { startSec, endSec: bounds[index + 1], bpm })),
  }]
}

// A clip takes one split at a time: a second command planned against the same clip would cut the halves of the first again.
export const createSplitGate = () => {
  const inFlight = new Set<string>()

  return {
    claim: (plan: readonly PlannedClipSplit[]) => {
      const clipIds = plan.map((planned) => planned.clip.id)

      if (clipIds.some((clipId) => inFlight.has(clipId))) return undefined

      for (const clipId of clipIds) inFlight.add(clipId)

      return () => { for (const clipId of clipIds) inFlight.delete(clipId) }
    },
  }
}

export const planTimelineSplit = (input: {
  tracks: readonly RuntimeTrack[]
  bpm: number
  canSplitClip: (clipId: string) => boolean
  target: SplitTarget
}): PlannedClipSplit[] => {
  const cuts = [...new Set(input.target.cuts)].sort((left, right) => left - right)
  const { target } = input

  return input.tracks.flatMap((track) => {
    if ('trackIds' in target && !target.trackIds.has(track.id)) return []

    return track.clips.flatMap((clip) => (
      ('clipId' in target && clip.id !== target.clipId) || !input.canSplitClip(clip.id)
        ? []
        : planClipSplit(track, clip, cuts, input.bpm)
    ))
  })
}
