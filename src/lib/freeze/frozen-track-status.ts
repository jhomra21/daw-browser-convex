import type { TrackFreeze } from '@daw-browser/timeline-core/track-freeze'
import { isFreezeTempoOutsideQuality } from './apply-track-freezes'

export type FrozenTrackStatus = {
  renderedBpm: number
  // Project tempo over the tempo the track was frozen at: the stretch ratio of its frozen audio.
  ratio: number
  outsideQuality: boolean
  missing: boolean
}

export const frozenTrackStatus = (freeze: Pick<TrackFreeze, 'renderedBpm'>, bpm: number, missing: boolean): FrozenTrackStatus => ({
  renderedBpm: freeze.renderedBpm,
  ratio: bpm / freeze.renderedBpm,
  outsideQuality: isFreezeTempoOutsideQuality(freeze, bpm),
  missing,
})
