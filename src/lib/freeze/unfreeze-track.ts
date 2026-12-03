import type { RuntimeTrack } from '~/lib/timeline-runtime-types'
import { buildTrackFreezeHistoryEntry } from '~/lib/undo/builders'
import { getTrackHistoryRef } from '~/lib/undo/refs'
import type { HistoryEntry } from '~/lib/undo/types'
import type { FreezeProject } from './freeze-project'
import { clearLocalTrackFreeze } from './local-track-freeze-store'

export type UnfreezeOutcome =
  | { type: 'unfrozen' }
  | { type: 'error'; reason: 'not-frozen' | 'unfreeze-failed'; message: string }

/**
 * Removes the freeze of a track. The real clips were never touched, so every edit made while frozen stays.
 * A local freeze keeps its files: undo puts the record back, and the history entry holds the record.
 */
export const unfreezeTrack = async (input: {
  projectId: string
  project: FreezeProject
  track: RuntimeTrack
  pushHistory: (entry: HistoryEntry) => void
}): Promise<UnfreezeOutcome> => {
  const { projectId, project, track } = input

  if (!track.freeze) return { type: 'error', reason: 'not-frozen', message: 'This track is not frozen.' }

  try {
    if (project.kind === 'cloud') {
      await project.port.unfreeze({ trackId: track.id })
    } else {
      const previous = await clearLocalTrackFreeze(projectId, track.id)

      if (previous) input.pushHistory(buildTrackFreezeHistoryEntry({ projectId, trackRef: getTrackHistoryRef(track), before: previous, after: null }))
    }
  } catch (error) {
    return { type: 'error', reason: 'unfreeze-failed', message: error instanceof Error ? error.message : 'The track could not be unfrozen.' }
  }

  return { type: 'unfrozen' }
}
