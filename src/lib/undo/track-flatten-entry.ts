import { applyTrackFlattenState } from '~/lib/freeze/local-flatten-rows'
import { isLocalHistoryProject } from './history-persistence'
import type { Deps } from './exec'
import { resolveTrackId, type HistoryRefIndex } from './refs'
import type { TrackBounceCloudHistoryEntry, TrackBounceHistoryEntry, TrackFlattenCloudHistoryEntry, TrackFlattenHistoryEntry } from './types'

// A direction writes the side it names and removes the rows only the other side has, so undoing twice or redoing twice ends in the same project.
// A Bounce stores the same two sides: its before side simply holds no freeze record.
export const applyTrackFlattenEntry = async (entry: TrackFlattenHistoryEntry | TrackBounceHistoryEntry, deps: Deps, direction: 'undo' | 'redo') => {
  const { before, after } = entry.data
  const refreshTimeline = async () => { await deps.actions.refreshLocalTimeline?.() }

  if (direction === 'undo') await applyTrackFlattenState(deps.projectId, before, after, { order: 'devices-first', refreshTimeline })
  else await applyTrackFlattenState(deps.projectId, after, before, { order: 'clips-first', refreshTimeline })
}

// Undo hands the server what its flatten removed. Redo flattens again with the same clips and keeps what the server returns: the
// restored clips have new ids, so the earlier snapshot no longer matches.
export const applyTrackFlattenCloudEntry = async (
  entry: TrackFlattenCloudHistoryEntry,
  deps: Deps,
  direction: 'undo' | 'redo',
  context: { refIndex: HistoryRefIndex },
) => {
  const trackId = resolveTrackId(context.refIndex, entry.data.trackRef)

  if (!trackId || isLocalHistoryProject(deps)) throw new Error('Track not found for track-flatten-cloud history entry')

  const { projectId } = deps
  const { freezeId, clips, name, before } = entry.data

  if (direction === 'undo') await deps.convexClient.mutation(deps.convexApi.trackFreezes.unflatten, { projectId, trackId, before })
  else entry.data.before = (await deps.convexClient.mutation(deps.convexApi.trackFreezes.flatten, { projectId, trackId, freezeId, clips, name })).before
}

// Redo of a bounce has no freeze to flatten: the audio was kept as hidden freeze files, and the server puts it on the track again.
export const applyTrackBounceCloudEntry = async (
  entry: TrackBounceCloudHistoryEntry,
  deps: Deps,
  direction: 'undo' | 'redo',
  context: { refIndex: HistoryRefIndex },
) => {
  const trackId = resolveTrackId(context.refIndex, entry.data.trackRef)

  if (!trackId || isLocalHistoryProject(deps)) throw new Error('Track not found for track-bounce-cloud history entry')

  const { projectId } = deps
  const { assetKeys, name, clips, before } = entry.data

  if (direction === 'undo') await deps.convexClient.mutation(deps.convexApi.trackFreezes.unflatten, { projectId, trackId, before })
  else entry.data.before = (await deps.convexClient.mutation(deps.convexApi.trackFreezes.rebounce, { projectId, trackId, assetKeys, clips, name })).before
}
