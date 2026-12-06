import { createSignal, type Accessor } from 'solid-js'

import type { Track, TrackRouting, TrackSend } from '@daw-browser/timeline-core/types'
import type { LocalMixPatch } from '~/lib/timeline-storage'
import type { PendingTrackMixState } from '~/lib/timeline-mixer-pending'
import type { HistoryEntry } from '~/lib/undo/types'
import type { RecordingTargetLock } from '~/lib/track-recording-target'
import type { SendChange } from '~/lib/track-routing-state'
import type { TrackEdit } from './useTimelineHistory'

export type LocalTrackRouting = TrackRouting & { sends: TrackSend[] }

export type PendingTrackMixField = keyof PendingTrackMixState

export type PendingTrackMixWriteAt = Partial<Record<PendingTrackMixField, number>>

export type PendingLocalTrackMixHistory = {
  previous: { muted: boolean; soloed: boolean }
  patch: Partial<Pick<PendingTrackMixState, 'muted' | 'soloed'>>
  version: number
}

export type ServerTrackState = {
  serverVolumes: Map<Track['id'], number>
  serverPans?: Map<Track['id'], number>
  serverMuted: Map<Track['id'], boolean>
  serverSoloed: Map<Track['id'], boolean>
  serverRouting: Map<Track['id'], LocalTrackRouting>
}

export type UseTimelineMixerControllerOptions = {
  projectId: Accessor<string>
  userId: Accessor<string>
  syncMix: Accessor<boolean>
  tracks: Accessor<Track[]>
  localMix: {
    byTrackId: Accessor<Record<string, LocalMixPatch>>
    apply: (trackId: Track['id'], patch: LocalMixPatch) => void
    persist: (trackId: Track['id'], patch: LocalMixPatch) => void
  }
  optimisticTrackIds: Accessor<Set<Track['id']>>
  canWriteTrack: (trackId: Track['id']) => boolean
  pushHistory: (entry: HistoryEntry, mergeKey?: string, mergeWindowMs?: number) => void
  trackEdit?: TrackEdit
  onLocalSaveFailed?: (projectId: string, message: string) => void
  recordingTargetLock?: RecordingTargetLock
  notify?: (title: string, message: string) => void
  serverTrackState: Accessor<ServerTrackState | null>
}

export type UseTimelineMixerControllerReturn = {
  pendingSharedTrackVolumes: Accessor<Map<Track['id'], number>>
  pendingSharedTrackPans: Accessor<Map<Track['id'], number>>
  pendingSharedTrackRouting: Accessor<Map<Track['id'], LocalTrackRouting>>
  pendingSharedTrackMix: Accessor<Map<Track['id'], PendingTrackMixState>>
  cancelTrackVolumeWrite: (trackId: Track['id']) => void
  cancelTrackPanWrite: (trackId: Track['id']) => void
  // With a send target, cancels only that send's write.
  cancelTrackRoutingWrite: (trackId: Track['id'], sendTargetId?: Track['id']) => void
  cancelTrackMixWrite: (trackId: Track['id']) => void
  applyTrackVolume: (trackId: Track['id'], volume: number, scope?: 'local' | 'shared') => void
  applyTrackPan: (trackId: Track['id'], pan: number, scope?: 'local' | 'shared') => void
  applyTrackMixState: (
    trackId: Track['id'],
    patch: Partial<Pick<PendingTrackMixState, 'muted' | 'soloed'>>,
    scope?: 'local' | 'shared',
  ) => void
  applyConfirmedTrackMixState: (
    trackId: Track['id'],
    patch: Partial<Pick<PendingTrackMixState, 'muted' | 'soloed'>>,
    issuedAt?: number,
  ) => void
  applyTrackRouting: (trackId: Track['id'], routing: LocalTrackRouting) => void
  // Shows one send over the track's current routing, as an undo of that send does.
  applyTrackSend: (trackId: Track['id'], send: SendChange) => void
  // A volume or pan set by a mapped controller is saved without an undo entry.
  setTrackVolume: (trackId: Track['id'], volume: number, options?: { undoable?: false }) => void
  setTrackPan: (trackId: Track['id'], pan: number, options?: { undoable?: false }) => void
  handleToggleTrackMute: (trackId: Track['id']) => void
  handleToggleTrackSolo: (trackId: Track['id']) => void
  // A send knob gesture: previews while it lasts, then one commit (one undo entry) or a cancel back to where it began.
  previewTrackSendAmount: (trackId: Track['id'], targetId: Track['id'], amount: number) => void
  cancelTrackSendAmount: (trackId: Track['id']) => void
  updateTrackSendAmount: (trackId: Track['id'], targetId: Track['id'], amount: number) => void
  updateTrackOutputTargetId: (trackId: Track['id'], outputTargetId?: Track['id']) => void
}

export const createTimelineMixerControllerMap = <V,>() => {
  let map = new Map<Track['id'], V>()
  const [signal, publish] = createSignal(map)

  return {
    current: () => map,
    signal,
    set: (next: Map<Track['id'], V>) => {
      map = next
      publish(map)
    },
    update: (change: (current: Map<Track['id'], V>) => Map<Track['id'], V>) => {
      map = change(map)
      publish(map)
    },
  }
}
