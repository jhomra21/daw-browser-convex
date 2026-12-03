import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'
import type { RuntimeTrack } from '~/lib/timeline-runtime-types'
import { readLocalFrozenTrackFingerprints, type TrackFreezeFingerprints } from './local-track-freeze-fingerprints'
import { projectTrackFreezes } from './project-track-freezes'

// A local project's tracks as stored, so a freeze compares against what the user has done and not against a render
// store that is still catching up with the last edit.
const readLocalTracks = async (projectId: string): Promise<RuntimeTrack[]> => {
  const snapshot = await createLocalTimelineRepository(projectId).loadSnapshot()

  const tracks = snapshot.tracks.map((row): RuntimeTrack => ({
    ...row,
    clips: snapshot.clips.filter((clip) => clip.trackId === row.id).map((clip) => ({ ...clip, buffer: null })),
  }))

  return projectTrackFreezes(tracks, snapshot.freezes ?? [])
}

export const readLocalFrozenTrack = async (projectId: string, trackId: string): Promise<RuntimeTrack | undefined> => (
  (await readLocalTracks(projectId)).find((track) => track.id === trackId)
)

export const readLocalTrackFingerprints = async (projectId: string, trackId: string): Promise<TrackFreezeFingerprints | undefined> => {
  const track = await readLocalFrozenTrack(projectId, trackId)

  return track && readLocalFrozenTrackFingerprints(projectId, track)
}

// The fingerprints, as they are now, of every frozen track of the project.
export const readLocalFrozenFingerprints = async (projectId: string): Promise<Map<string, TrackFreezeFingerprints>> => new Map(
  await Promise.all((await readLocalTracks(projectId)).filter((track) => track.freeze).map(
    async (track) => [track.id, await readLocalFrozenTrackFingerprints(projectId, track)] as const,
  )),
)
