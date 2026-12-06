import type { AudioSourceKind } from '~/lib/audio-source'
import type { AutomationEnvelope, MidiClip } from '@daw-browser/shared'
import type { AudioWarp, ExternalSidechainRoute, TrackChannelRole, TrackId, TrackKind } from '@daw-browser/timeline-core/types'
import type { ClipFades } from '@daw-browser/timeline-core/clip-fades'
import type { TrackFreeze } from '@daw-browser/timeline-core/track-freeze'

export type TimelineTrackId = TrackId

export type TimelineClipId = string

export type TimelineAssetId = string

export type TimelineTrackRow = {
  id: TimelineTrackId
  historyRef: string
  name: string
  index: number
  volume: number
  pan?: number
  muted: boolean
  soloed: boolean
  kind: TrackKind
  channelRole: TrackChannelRole
  groupId?: TimelineTrackId
  collapsed?: boolean
  color?: string
  outputTargetId?: TimelineTrackId
  sends: { targetId: TimelineTrackId; amount: number; tap?: 'pre-fx' | 'pre-fader' | 'post-fader' }[]
  createdAt: number
  updatedAt: number
}

export type TimelineClipRow = {
  id: TimelineClipId
  trackId: TimelineTrackId
  historyRef: string
  name: string
  startSec: number
  duration: number
  color: string
  controlColorExplicit?: boolean
  sourceAssetId?: TimelineAssetId
  sourceAssetKey?: string
  sourceKind?: AudioSourceKind
  sourceDurationSec?: number
  sourceSampleRate?: number
  sourceChannelCount?: number
  leftPadSec?: number
  bufferOffsetSec?: number
  audioWarp?: AudioWarp
  gain?: number
  fades?: ClipFades
  sampleUrl?: string
  midi?: MidiClip
  midiOffsetBeats?: number
  createdAt: number
  updatedAt: number
}

export type TimelineSnapshot = {
  projectId: string
  tracks: TimelineTrackRow[]
  clips: TimelineClipRow[]
  sidechainRoutes?: ExternalSidechainRoute[]
  freezes?: TrackFreeze[]
}

export type CreateTrackInput = {
  id?: TimelineTrackId
  historyRef?: string
  name?: string
  index?: number
  volume?: number
  pan?: number
  muted?: boolean
  soloed?: boolean
  kind?: TrackKind
  channelRole?: TrackChannelRole
  groupId?: TimelineTrackId
  collapsed?: boolean
  color?: string
  outputTargetId?: TimelineTrackId
  sends?: { targetId: TimelineTrackId; amount: number; tap?: 'pre-fx' | 'pre-fader' | 'post-fader' }[]
}

export type CreateClipInput = {
  id?: TimelineClipId
  historyRef?: string
  trackId: TimelineTrackId
  name?: string
  startSec: number
  duration: number
  color?: string
  sourceAssetId?: TimelineAssetId
  sourceAssetKey?: string
  sourceKind?: AudioSourceKind
  sourceDurationSec?: number
  sourceSampleRate?: number
  sourceChannelCount?: number
  leftPadSec?: number
  bufferOffsetSec?: number
  audioWarp?: AudioWarp
  gain?: number
  fades?: ClipFades
  sampleUrl?: string
  midi?: TimelineClipRow['midi']
  midiOffsetBeats?: number
  // Split, duplicate and paste on a frozen track name the clip they copy; it is not stored on the clip.
  freezeSourceClipKey?: string
}

export type RestoreHistoryClipInput = CreateClipInput & {
  id: TimelineClipId
}

export type UpdateClipInput = {
  clipId: TimelineClipId
  trackId?: TimelineTrackId
  startSec?: number
  duration?: number
  name?: string
  leftPadSec?: number
  bufferOffsetSec?: number
  audioWarp?: AudioWarp
  gain?: number
  fades?: ClipFades
  color?: string
  sourceAssetId?: TimelineAssetId
  sourceAssetKey?: string
  sourceKind?: AudioSourceKind
  sourceDurationSec?: number
  sourceSampleRate?: number
  sourceChannelCount?: number
  sampleUrl?: string | null
  midi?: TimelineClipRow['midi']
  midiOffsetBeats?: number
}

export type MoveClipInput = {
  clipId: TimelineClipId
  trackId: TimelineTrackId
  startSec: number
}

export type UpdateTrackInput = {
  trackId: TimelineTrackId
  name?: string
  index?: number
  volume?: number
  pan?: number
  muted?: boolean
  soloed?: boolean
  outputTargetId?: TimelineTrackId | null
  groupId?: TimelineTrackId | null
  collapsed?: boolean
  color?: string | null
  sends?: { targetId: TimelineTrackId; amount: number; tap?: 'pre-fx' | 'pre-fader' | 'post-fader' }[]
}

export type ReorderAndGroupTrackInput = {
  trackId: TimelineTrackId
  index: number
  groupId?: TimelineTrackId | null
  outputTargetId?: TimelineTrackId | null
}

export type TrackColorBatchUpdate = {
  trackId: TimelineTrackId
  color?: string | null
}

export type ClipColorBatchUpdate = {
  clipId: TimelineClipId
  color: string
}

export type RestoreUngroupInput = {
  group: TimelineTrackRow
  children: Array<{ trackId: TimelineTrackId; outputTargetId?: TimelineTrackId; outputToGroup: boolean }>
  effects: Array<{
    id: string
    targetId: TimelineTrackId
    effect: string
    instanceId?: string
    params: unknown
    index?: number
    updatedAt: number
  }>
  automation: AutomationEnvelope[]
  sidechainRoutes: Array<{
    sourceTrackId?: TimelineTrackId
    targetTrackId?: TimelineTrackId
    effectInstanceId: string
  }>
}

export type ProjectTempoChange = { fromBpm: number; toBpm: number }

export type TimelineRepository = {
  loadSnapshot: () => Promise<TimelineSnapshot>
  loadSidechainRoutes: () => Promise<ExternalSidechainRoute[]>
  createTrack: (input: CreateTrackInput) => Promise<TimelineTrackRow>
  updateTrack: (input: UpdateTrackInput) => Promise<TimelineTrackRow | null>
  createClip: (input: CreateClipInput) => Promise<TimelineClipRow>
  restoreHistoryClip: (input: RestoreHistoryClipInput) => Promise<TimelineClipRow>
  updateClip: (input: UpdateClipInput) => Promise<TimelineClipRow | null>
  moveClips: (moves: MoveClipInput[]) => Promise<void>
  reorderAndGroup: (updates: ReorderAndGroupTrackInput[]) => Promise<void>
  ungroupTrack: (groupId: TimelineTrackId) => Promise<void>
  restoreUngroup: (input: RestoreUngroupInput) => Promise<void>
  applyColorBatch: (updates: { tracks: TrackColorBatchUpdate[]; clips: ClipColorBatchUpdate[] }) => Promise<void>
  deleteTrack: (trackId: TimelineTrackId) => Promise<void>
  deleteClip: (clipId: TimelineClipId) => Promise<void>
  deleteClips: (clipIds: TimelineClipId[]) => Promise<void>
  setSidechainRoute: (route: ExternalSidechainRoute) => Promise<void>
  removeSidechainRoute: (targetTrackId: string, effectInstanceId: string) => Promise<void>
  // Keeps every beat position of the project when its tempo changes; resolves undefined when the project is already at that tempo.
  setProjectTempo: (bpm: number) => Promise<ProjectTempoChange | undefined>
}
