import type { TrackFreeze } from '@daw-browser/timeline-core/track-freeze'
import type { AudioWarp, Clip, Track } from '@daw-browser/timeline-core/types'
import type { RuntimeTrack } from '~/lib/timeline-runtime-types'
import { buildTrackFlattenCloudHistoryEntry, buildTrackFlattenHistoryEntry } from '~/lib/undo/builders'
import { getTrackHistoryRef } from '~/lib/undo/refs'
import type { HistoryEntry } from '~/lib/undo/types'
import { deriveFrozenTrackClips } from './apply-track-freezes'
import type { FreezeProject } from './freeze-project'
import { missingFrozenTrackIds } from './frozen-audio-availability'
import { flattenLocalTrack } from './local-flatten-rows'
import { readLocalFrozenTrackFingerprints } from './local-track-freeze-fingerprints'

export type FlattenRefusal = 'not-frozen' | 'stale' | 'asset-missing'

export type FlattenOutcome =
  | { type: 'flattened' }
  | { type: 'refused'; reason: FlattenRefusal; message: string }
  | { type: 'error'; message: string }

// A missing file is named before a stale freeze: with no file there is nothing to keep, however current the freeze is.
export const flattenRefusal = (input: { freeze: TrackFreeze | undefined; stale: boolean; missing: boolean }): FlattenRefusal | undefined => (
  !input.freeze ? 'not-frozen' : input.missing ? 'asset-missing' : input.stale ? 'stale' : undefined
)

export const flattenRefusalMessage = (reason: FlattenRefusal) => {
  switch (reason) {
    case 'not-frozen': return 'Freeze the track first: only a frozen track can be flattened.'
    case 'stale': return 'The frozen audio no longer matches the track. Unfreeze and freeze it again, then flatten.'
    case 'asset-missing': return 'The frozen audio file is not available on this device, so the track cannot be flattened.'
  }
}

/**
 * The audio clips a Flatten leaves on the track: exactly what the frozen track plays at this tempo, tails as clips of their own.
 * Their stretch is always on and names the freeze tempo as the source tempo, so the clips follow later tempo changes the way a
 * warped clip does in Live.
 */
export const flattenTrackClips = (track: Track<unknown>, freeze: TrackFreeze, bpm: number, name = `${track.name} (Flattened)`): Clip[] =>
  deriveFrozenTrackClips(track, freeze, bpm).map((clip) => ({
    ...clip,
    name,
    audioWarp: { enabled: true, mode: 'stretch', sourceBpm: freeze.renderedBpm },
  }))

/** The fields of a flattened clip the server stores: it reads the source's length, rate and channels from the asset itself. */
export type FlattenWireClip = Pick<Clip, 'id' | 'name' | 'color' | 'startSec' | 'duration' | 'historyRef' | 'leftPadSec' | 'bufferOffsetSec' | 'fades'> & { sourceAssetKey: string; audioWarp: AudioWarp }

export const toFlattenWireClip = ({ id, historyRef, name, color, startSec, duration, leftPadSec, bufferOffsetSec, sourceAssetKey, audioWarp, fades }: Clip): FlattenWireClip => ({
  id, historyRef, name, color, startSec, duration, leftPadSec, bufferOffsetSec, sourceAssetKey: sourceAssetKey ?? '', audioWarp: audioWarp ?? { enabled: false, mode: 'stretch' as const }, fades,
})

const refused = (reason: FlattenRefusal): FlattenOutcome => ({ type: 'refused', reason, message: flattenRefusalMessage(reason) })

/**
 * Flattens a frozen track into ordinary audio clips (Live 11 "Flatten"): devices go, the frozen audio stays as clips, the freeze record goes.
 * A local flatten is one IndexedDB transaction and pushes one `track-flatten` history entry.
 */
export const flattenTrack = async (input: {
  projectId: string
  project: FreezeProject
  trackId: string
  bpm: number
  /** A Bounce of a frozen track is this Flatten with the track renamed. */
  name?: string
  readTrack: (trackId: string) => Promise<RuntimeTrack | undefined>
  /** Reloads the open timeline from the stored project, so its clips match the rows a local flatten wrote. */
  refreshTimeline: () => Promise<void>
  pushHistory: (entry: HistoryEntry) => void
}): Promise<FlattenOutcome> => {
  const found = await input.readTrack(input.trackId)

  if (!found?.freeze) return refused('not-frozen')

  const { freeze, ...track } = found
  const frozenTrack = { ...track, freeze }

  try {
    if (input.project.kind === 'cloud') {
      const clips = flattenTrackClips(frozenTrack, freeze, input.bpm, input.name).map(toFlattenWireClip)
      const { before } = await input.project.port.flatten({ trackId: track.id, freezeId: freeze.id, clips, name: input.name })

      input.pushHistory(buildTrackFlattenCloudHistoryEntry({ projectId: input.projectId, trackRef: getTrackHistoryRef(track), freezeId: freeze.id, clips, name: input.name, before }))

      return { type: 'flattened' }
    }

    const [fingerprints, missing] = await Promise.all([
      readLocalFrozenTrackFingerprints(input.projectId, track),
      missingFrozenTrackIds(input.projectId, [{ id: track.id, freeze }]),
    ])

    const reason = flattenRefusal({ freeze, stale: fingerprints.lockedInputsFingerprint !== freeze.lockedInputsFingerprint, missing: missing.has(track.id) })

    if (reason) return refused(reason)

    const change = await flattenLocalTrack(input.projectId, track.id, flattenTrackClips(frozenTrack, freeze, input.bpm, input.name), input.refreshTimeline, { name: input.name })

    input.pushHistory(buildTrackFlattenHistoryEntry({ projectId: input.projectId, trackRef: getTrackHistoryRef(track), ...change }))

    return { type: 'flattened' }
  } catch (error) {
    return { type: 'error', message: error instanceof Error ? error.message : 'The track could not be flattened.' }
  }
}
