import type { TrackFreeze } from '@daw-browser/timeline-core/track-freeze'
import { isFreezeTempoOutsideQuality } from './apply-track-freezes'
import type { TrackFreezeFingerprints } from './local-track-freeze-fingerprints'

export type FrozenTrackStatus = {
  // 'asset-missing' wins over 'stale': a track that cannot play has nothing to refreeze against.
  state: 'frozen' | 'stale' | 'asset-missing'
  // Clips changed since the freeze. The file still plays; time-based effects were not recalculated for the edit.
  edited: boolean
  renderedBpm: number
  // Project tempo over the tempo the track was frozen at: the stretch ratio of its frozen audio.
  ratio: number
  outsideQuality: boolean
}

export type FrozenTrackChanges = { stale: boolean; edited: boolean }

// What changed since the freeze: an input it baked (stale) and the clips it was rendered from (edited). Unread fingerprints read as unchanged.
export const freezeChanges = (freeze: Pick<TrackFreeze, 'lockedInputsFingerprint' | 'clipsFingerprintAtFreeze'>, current: TrackFreezeFingerprints | undefined): FrozenTrackChanges => ({
  stale: current !== undefined && current.lockedInputsFingerprint !== freeze.lockedInputsFingerprint,
  edited: current !== undefined && current.clipsFingerprint !== freeze.clipsFingerprintAtFreeze,
})

// Only what the freeze baked decides the state. Tempo and time signature are not inputs: frozen audio is stretched to the project tempo.
export const frozenTrackStatus = (freeze: Pick<TrackFreeze, 'renderedBpm'>, bpm: number, input: FrozenTrackChanges & { missing: boolean }): FrozenTrackStatus => ({
  state: input.missing ? 'asset-missing' : input.stale ? 'stale' : 'frozen',
  edited: input.edited,
  renderedBpm: freeze.renderedBpm,
  ratio: bpm / freeze.renderedBpm,
  outsideQuality: isFreezeTempoOutsideQuality(freeze, bpm),
})
