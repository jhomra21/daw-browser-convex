import type { Clip, Track, TrackRouting } from '@daw-browser/timeline-core/types'

import type { ClipRef, HistoryEntry, TrackRef, TrackRoutingHistorySnapshot } from './types'

export type HistoryRefIndex = {
  trackIdByRef: Map<TrackRef, Track['id']>
  clipIdByRef: Map<ClipRef, string>
}

export function getTrackHistoryRef(track: Pick<Track, 'id' | 'historyRef'> | null | undefined): TrackRef {
  if (!track) return ''

  return String(track.historyRef ?? track.id)
}

export function getClipHistoryRef(clip: Pick<Clip, 'id' | 'historyRef'> | null | undefined): ClipRef {
  if (!clip) return ''

  return String(clip.historyRef ?? clip.id)
}

export function buildTrackRoutingHistorySnapshot(routing: TrackRouting | undefined, tracks: Track[]): TrackRoutingHistorySnapshot {
  const trackRefById = new Map(tracks.map((track) => [track.id, getTrackHistoryRef(track)]))

  return {
    sends: (routing?.sends ?? [])
      .map((send) => ({
        targetTrackRef: trackRefById.get(send.targetId) ?? send.targetId,
        amount: send.amount,
        tap: send.tap,
      }))
      .filter((send) => send.targetTrackRef),
    outputTargetRef: routing?.outputTargetId ? (trackRefById.get(routing.outputTargetId) ?? routing.outputTargetId) : undefined,
  }
}

export function resolveTrackRoutingSnapshot(index: HistoryRefIndex, snapshot: TrackRoutingHistorySnapshot): TrackRouting {
  return {
    sends: (snapshot.sends ?? [])
      .flatMap((send) => {
        const targetId = index.trackIdByRef.get(send.targetTrackRef)

        return targetId ? [{ targetId, amount: send.amount, tap: send.tap }] : []
      }),
    outputTargetId: snapshot.outputTargetRef ? index.trackIdByRef.get(snapshot.outputTargetRef) : undefined,
  }
}

export function resolveTrackId(index: HistoryRefIndex, trackRef: TrackRef | undefined): Track['id'] | undefined {
  if (!trackRef) return undefined

  return index.trackIdByRef.get(trackRef)
}

export function resolveStoredTrackId(tracks: Track[], trackId: string | undefined): Track['id'] | undefined {
  if (!trackId) return undefined

  return tracks.find((track) => track.id === trackId)?.id
}

export function resolveRemovedTrackId(
  index: HistoryRefIndex,
  tracks: Track[],
  removal: { trackRef: TrackRef | undefined; currentId: string | undefined },
): Track['id'] | undefined {
  return resolveTrackId(index, removal.trackRef) ?? resolveStoredTrackId(tracks, removal.currentId)
}

export function resolveClipId(index: HistoryRefIndex, clipRef: ClipRef | undefined): string | undefined {
  if (!clipRef) return undefined

  return index.clipIdByRef.get(clipRef)
}

// A section edit (consolidate, split) records its clip recreations in the entries it wraps.
const flattenSectionEdits = (entries: HistoryEntry[]): HistoryEntry[] => (
  entries.flatMap((entry) => entry.type === 'section-edit' ? [entry, ...flattenSectionEdits(entry.data.entries)] : [entry])
)

export function buildHistoryRefIndex(entries: HistoryEntry[] | undefined, tracks: Track[] = []): HistoryRefIndex {
  const trackIdByRef = new Map<TrackRef, Track['id']>()
  const clipIdByRef = new Map<ClipRef, string>()
  const currentTrackIdById = new Map<Track['id'], Track['id']>()
  const currentClipIdById = new Map<string, string>()

  for (const track of tracks) {
    trackIdByRef.set(getTrackHistoryRef(track), track.id)
    currentTrackIdById.set(track.id, track.id)

    for (const clip of track.clips) {
      clipIdByRef.set(getClipHistoryRef(clip), clip.id)
      currentClipIdById.set(clip.id, clip.id)
    }
  }

  for (const entry of flattenSectionEdits(entries ?? [])) {
    switch (entry.type) {
      case 'track-create':
        {
          const trackId = entry.data.currentTrackId
            ? currentTrackIdById.get(entry.data.currentTrackId)
            : undefined

          if (trackId) trackIdByRef.set(entry.data.trackRef, trackId)
        }

        break
      case 'track-clip-create':
        {
          const trackId = entry.data.track.currentTrackId
            ? currentTrackIdById.get(entry.data.track.currentTrackId)
            : undefined

          if (trackId) trackIdByRef.set(entry.data.track.trackRef, trackId)

          const clipId = entry.data.clip.currentId
            ? currentClipIdById.get(entry.data.clip.currentId)
            : undefined

          if (clipId) clipIdByRef.set(entry.data.clip.clipRef, clipId)
        }

        break
      case 'track-delete':
        {
          const recreatedTrackId = entry.data.recreatedTrackId
            ? currentTrackIdById.get(entry.data.recreatedTrackId)
            : undefined

          if (entry.data.track.trackRef && recreatedTrackId) {
            trackIdByRef.set(entry.data.track.trackRef, recreatedTrackId)
          }
        }

        for (const recreated of entry.data.recreatedClips ?? []) {
          const clipId = currentClipIdById.get(recreated.clipId)

          if (clipId) clipIdByRef.set(recreated.clipRef, clipId)
        }

        break
      case 'track-group':
        {
          const trackId = entry.data.currentGroupTrackId
            ? currentTrackIdById.get(entry.data.currentGroupTrackId)
            : undefined

          if (trackId) trackIdByRef.set(entry.data.groupTrackRef, trackId)
        }

        break
      case 'track-ungroup':
        {
          const trackId = entry.data.currentGroupTrackId
            ? currentTrackIdById.get(entry.data.currentGroupTrackId)
            : undefined

          if (trackId) trackIdByRef.set(entry.data.groupTrackRef, trackId)
        }

        break
      case 'clip-create':
        {
          const clipId = entry.data.clip.currentId
            ? currentClipIdById.get(entry.data.clip.currentId)
            : undefined

          if (clipId) {
            clipIdByRef.set(entry.data.clip.clipRef, clipId)
          }
        }

        break
      case 'clip-delete':
        for (const recreated of entry.data.recreatedClips ?? []) {
          const clipId = currentClipIdById.get(recreated.clipId)

          if (clipId) clipIdByRef.set(recreated.clipRef, clipId)
        }

        break
    }
  }

  return { trackIdByRef, clipIdByRef }
}
