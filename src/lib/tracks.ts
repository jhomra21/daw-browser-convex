import type { OptimisticGrantScope } from '~/lib/optimistic-grant-scope'
import {
  buildSharedTrackCreateOperation,
  publishSharedTimelineOperation,
} from '~/lib/shared-timeline-operations-api'
import { buildTrackCreateHistoryEntry } from '~/lib/undo/builders'
import type { HistoryEntry } from '~/lib/undo/types'
import { isJsonString, normalizeMixerPan, trackCreationCollapsed } from '@daw-browser/shared'
import type { Clip, Track } from '@daw-browser/timeline-core/types'

type CreateLocalTrackOptions = {
  id: Track['id']
  historyRef?: string
  index: number
  name?: string
  kind?: Track['kind']
  channelRole?: Track['channelRole']
  groupId?: Track['id']
  collapsed?: boolean
  color?: string
  volume?: number
  pan?: number
  muted?: boolean
  soloed?: boolean
  lockedBy?: string | null
  clips?: Clip[]
  sends?: Track['sends']
  outputTargetId?: Track['id']
}

type EnsureLocalTrackOptions = Omit<CreateLocalTrackOptions, 'index'> & {
  index?: number
  insertLocalTrack: (track: Track, index: number) => void
}

type CreateOptimisticTrackOptions = {
  index?: number
  name?: string
  projectId: string
  insertLocalTrack: (track: Track, index: number) => void
  grantWrite?: (trackId: Track['id'], scope?: OptimisticGrantScope | null) => void
  grantScope?: OptimisticGrantScope
  kind?: Track['kind']
  channelRole?: Track['channelRole']
  collapsed?: boolean
  color?: string
}

type HistoryPush = (entry: HistoryEntry, mergeKey?: string, mergeWindowMs?: number) => void

export function createLocalTrack(options: CreateLocalTrackOptions): Track {
  const volume = options.volume ?? 0.8

  const track: Track = {
    id: options.id,
    historyRef: options.historyRef ?? options.id,
    name: options.name ?? `Track ${options.index + 1}`,
    volume: Number.isFinite(volume) ? volume : 0.8,
    pan: options.pan === undefined ? 0 : normalizeMixerPan(options.pan),
    clips: options.clips ?? [],
    muted: options.muted ?? false,
    soloed: options.soloed ?? false,
    kind: options.kind ?? 'audio',
    channelRole: options.channelRole ?? 'track',
    groupId: options.groupId,
    collapsed: options.collapsed,
    color: options.color,
    sends: options.sends ?? [],
    outputTargetId: options.outputTargetId,
  }

  if (options.lockedBy !== undefined) {
    track.lockedBy = options.lockedBy
  }

  return track
}

function ensureLocalTrack(options: EnsureLocalTrackOptions): Track {
  const index = options.index ?? 0

  const next = createLocalTrack({
    id: options.id,
    historyRef: options.historyRef,
    index,
    name: options.name,
    kind: options.kind,
    channelRole: options.channelRole,
    groupId: options.groupId,
    collapsed: options.collapsed,
    color: options.color,
    volume: options.volume,
    pan: options.pan,
    muted: options.muted,
    soloed: options.soloed,
    lockedBy: options.lockedBy,
    clips: options.clips,
    sends: options.sends,
    outputTargetId: options.outputTargetId,
  })

  options.insertLocalTrack(next, index)

  return next
}

export async function createOptimisticTrack(options: CreateOptimisticTrackOptions): Promise<Track | null> {
  const channelRole = options.channelRole ?? 'track'
  const index = options.index
  const collapsed = trackCreationCollapsed(channelRole, options.collapsed)

  const operation = buildSharedTrackCreateOperation({
    index,
    name: options.name,
    kind: options.kind,
    channelRole,
    collapsed,
    color: options.color,
  })

  const result = await publishSharedTimelineOperation(options.projectId, operation)
  const trackId = isJsonString(result) ? result : null

  if (!trackId) return null

  options.grantWrite?.(trackId, options.grantScope)

  return ensureLocalTrack({
    id: trackId,
    index,
    name: options.name,
    kind: options.kind,
    channelRole,
    collapsed,
    color: options.color,
    insertLocalTrack: options.insertLocalTrack,
  })
}

export function pushTrackCreateHistory(
  historyPush: HistoryPush | undefined,
  projectId: string | undefined,
  tracks: Track[],
  track: Pick<Track, 'id' | 'name' | 'kind' | 'channelRole' | 'collapsed' | 'color'> | null | undefined,
) {
  if (!track || !projectId || !historyPush) return
  const index = tracks.findIndex((entry) => entry.id === track.id)

  historyPush(buildTrackCreateHistoryEntry({
    projectId,
    trackId: track.id,
    name: track.name,
    index,
    kind: track.kind,
    channelRole: track.channelRole,
    collapsed: track.collapsed,
    color: track.color,
  }))
}
