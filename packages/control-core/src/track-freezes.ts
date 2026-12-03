import type { SnapshotTrackFreeze } from '@daw-browser/control'
import { same } from './canonical'
import { planError } from './plan-error'

type FreezeSnapshot = {
  trackFreezes?: SnapshotTrackFreeze[]
  clips: Array<{ id: string; trackId: string }>
  sidechains: Array<{ targetTrackId: string }>
}

type FreezeTrack = { id: string; channelRole: string }

type FreezeSetAction = {
  freezeId: string
  segments: Array<{ id: string; asset: { id: string }; startSec: number; durationSec: number; sampleRate: number; channelCount: 1 | 2 }>
  windows: SnapshotTrackFreeze['windows']
  clipWindowIds: Record<string, string>
  renderedBpm: number
  renderedWith: SnapshotTrackFreeze['renderedWith']
  fingerprints: SnapshotTrackFreeze['fingerprints']
}

const freezesOf = (snapshot: FreezeSnapshot, actionIndex: number) => (
  snapshot.trackFreezes ?? planError(actionIndex, 'validation', 'Track freezes require a V2 project snapshot.')
)

const hasDuplicate = (ids: string[]) => new Set(ids).size !== ids.length

// The record a `track.freeze.set` action stores, after the same structural checks the stored record must pass to play.
const freezeFromAction = (
  snapshot: FreezeSnapshot,
  track: FreezeTrack,
  action: FreezeSetAction,
  actionIndex: number,
): SnapshotTrackFreeze => {
  if (track.channelRole !== 'track') planError(actionIndex, 'validation', 'Only regular tracks can be frozen.')
  const trackClipIds = new Set(snapshot.clips.filter((clip) => clip.trackId === track.id).map((clip) => clip.id))

  if (trackClipIds.size === 0) planError(actionIndex, 'validation', 'A track without clips cannot be frozen.')

  if (snapshot.sidechains.some((route) => route.targetTrackId === track.id)) {
    planError(actionIndex, 'validation', 'A track that receives a sidechain cannot be frozen.')
  }

  const segmentIds = new Set(action.segments.map((segment) => segment.id))
  const windowIds = new Set(action.windows.map((window) => window.id))

  if (hasDuplicate(action.segments.map((segment) => segment.id)) || hasDuplicate(action.windows.map((window) => window.id))) {
    planError(actionIndex, 'validation', 'Freeze segment and window IDs must be unique.')
  }

  if (hasDuplicate(action.segments.map((segment) => segment.asset.id))) {
    planError(actionIndex, 'validation', 'Each freeze segment needs its own asset.')
  }

  for (const window of action.windows) {
    if (!segmentIds.has(window.segmentId)) planError(actionIndex, 'validation', `Freeze window "${window.id}" names a segment that is not in the freeze.`)

    if (window.tailEndFileSec < window.bodyEndFileSec) planError(actionIndex, 'validation', `Freeze window "${window.id}" ends its tail before its body.`)
  }

  for (const [clipId, windowId] of Object.entries(action.clipWindowIds)) {
    if (!trackClipIds.has(clipId)) planError(actionIndex, 'validation', `Clip "${clipId}" is not on the frozen track.`)

    if (!windowIds.has(windowId)) planError(actionIndex, 'validation', `Clip "${clipId}" names a window that is not in the freeze.`)
  }

  return {
    id: action.freezeId,
    trackId: track.id,
    renderedBpm: action.renderedBpm,
    renderedWith: action.renderedWith,
    segments: action.segments.map(({ asset, ...segment }) => ({ ...segment, assetId: asset.id })),
    windows: action.windows,
    clipWindowIds: action.clipWindowIds,
    fingerprints: action.fingerprints,
    vst3: [],
  }
}

const putFreeze = (freezes: SnapshotTrackFreeze[], freeze: SnapshotTrackFreeze) => {
  const index = freezes.findIndex((entry) => entry.trackId === freeze.trackId)

  if (index >= 0 && same(freezes[index], freeze)) return false

  if (index >= 0) freezes.splice(index, 1, freeze)
  else freezes.push(freeze)
  freezes.sort((left, right) => left.trackId < right.trackId ? -1 : left.trackId > right.trackId ? 1 : 0)

  return true
}

// Stores the freeze, replacing any record the track already has. Returns whether the stored records changed.
export const setTrackFreeze = (
  snapshot: FreezeSnapshot,
  track: FreezeTrack,
  action: FreezeSetAction,
  actionIndex: number,
) => putFreeze(freezesOf(snapshot, actionIndex), freezeFromAction(snapshot, track, action, actionIndex))

export const clearTrackFreeze = (snapshot: FreezeSnapshot, trackId: string, actionIndex: number) => {
  const freezes = freezesOf(snapshot, actionIndex)
  const index = freezes.findIndex((entry) => entry.trackId === trackId)

  if (index < 0) return false
  freezes.splice(index, 1)

  return true
}

// A freeze lives and dies with its track.
export const dropTrackFreezes = (snapshot: FreezeSnapshot, trackIds: ReadonlySet<string>) => {
  if (snapshot.trackFreezes) snapshot.trackFreezes = snapshot.trackFreezes.filter((freeze) => !trackIds.has(freeze.trackId))
}

// Puts back the record a recovery captured. A `clear` recovery needs the track unfrozen; a `set` recovery needs the replacing freeze
// still in place.
export const restoreTrackFreeze = (
  snapshot: FreezeSnapshot,
  tracks: ReadonlyMap<string, unknown>,
  data: { trackId: string; freeze: SnapshotTrackFreeze; replacedBy?: string },
  actionIndex: number,
) => {
  const freezes = freezesOf(snapshot, actionIndex)

  if (!tracks.has(data.trackId)) planError(actionIndex, 'not-found', 'Recovery target track is unavailable.')
  const current = freezes.find((freeze) => freeze.trackId === data.trackId)

  if (data.replacedBy === undefined ? current !== undefined : current?.id !== data.replacedBy) {
    planError(actionIndex, 'validation', 'Recovery state has drifted.')
  }

  putFreeze(freezes, data.freeze)
}
