import { isLocalId } from '@daw-browser/shared'
import type { Track } from '@daw-browser/timeline-core/types'
import { getLocalAsset, readLocalAssetBytes } from '~/lib/local-assets'

// Ids of the frozen tracks whose freeze file cannot be read. Only local projects are checked: a cloud project fetches the
// file when it plays, and a failed fetch is that session's own fault.
export const missingFrozenTrackIds = async (
  projectId: string | undefined,
  tracks: readonly Pick<Track, 'id' | 'freeze'>[],
): Promise<Set<string>> => {
  if (!projectId || !isLocalId('project', projectId)) return new Set()

  const readable = new Map<string, Promise<boolean>>()

  const isReadable = (assetKey: string) => {
    const known = readable.get(assetKey)

    if (known) return known

    const check = getLocalAsset(projectId, assetKey).then(async (row) => (
      row !== undefined && (await readLocalAssetBytes(projectId, assetKey)).status === 'ready'
    ))

    readable.set(assetKey, check)

    return check
  }

  const missing = await Promise.all(tracks.map(async ({ id, freeze }) => (
    freeze && !(await Promise.all(freeze.segments.map((segment) => isReadable(segment.assetKey)))).every(Boolean) ? id : undefined
  )))

  return new Set(missing.filter((trackId) => trackId !== undefined))
}

// A frozen track whose file is missing plays nothing. Its devices are gone from the substituted track, so its real clips must not play either.
export const silenceTracks = <TTrack extends Pick<Track<AudioBuffer | null>, 'id' | 'clips'>>(tracks: readonly TTrack[], silent: ReadonlySet<string>): TTrack[] => (
  tracks.map((track) => silent.has(track.id) ? { ...track, clips: [] } : track)
)
