import type { AudioSourceKind, AudioSourceMetadata } from '~/lib/audio-source'
import type { ArpeggiatorParams, AudioEffectKind, AudioEffectParamsByKind, AutomationEnvelope, ProjectLocator, ProjectMidiMapping, SynthParams, TrackInstrumentParams } from '@daw-browser/shared'
import type { AudioWarp, Track, TrackChannelRole, TrackKind, TrackSend } from '@daw-browser/timeline-core/types'
import type { ClipFades } from '@daw-browser/timeline-core/clip-fades'
import type { TrackFreeze } from '@daw-browser/timeline-core/track-freeze'
import type { MidiEditorNote } from '~/lib/midi-editor-grid'
import type { LiveProcessorEditIdentity } from '~/lib/live-processor-control'
import type { FlattenSnapshot } from '../../../convex/trackFlatten'
import type { FlattenWireClip } from '~/lib/freeze/flatten-track'
import type { LocalProjectEntityRow } from '~/lib/local-project-db'
import type { ExternalProcessor } from '@daw-browser/external-plugins'

export type TrackRef = string

export type ClipRef = string

export type MidiNoteHistoryChange = { id: string; before?: MidiEditorNote; after?: MidiEditorNote }

export type HistoryScope = 'shared' | 'local'

export type ClipTiming = {
  startSec: number
  duration: number
  leftPadSec?: number
  bufferOffsetSec?: number
  /** Legacy persisted undo entries may include audioWarp here. New warp history uses clip-audio-warp. */
  audioWarp?: AudioWarp
  gain?: number
  midiOffsetBeats?: number
  fades?: ClipFades
}

export type ClipAudioWarpSnapshot = {
  audioWarp: AudioWarp
}

export type ClipOffsets = Omit<ClipTiming, 'startSec' | 'duration'>

export type ClipSnapshot = {
  startSec: number
  duration: number
  name?: string
  sampleUrl?: string
  source?: AudioSourceMetadata
  sourceAssetKey?: string
  sourceKind?: AudioSourceKind
  midi?: any
  timing?: ClipOffsets
  audioWarp?: AudioWarp
  gain?: number
  fades?: ClipFades
}

export type HistoryClipSnapshot = ClipSnapshot & {
  clipRef: ClipRef
  legacyHistory?: boolean
  recoveryId?: string
  recoveryOperationId?: string
  recoverySourceClipId?: string
}

export type TrackRoutingSnapshot = {
  sends: TrackSend[]
  outputTargetId?: Track['id']
}

export type TrackRoutingHistorySnapshot = {
  sends: Array<{
    targetTrackRef: TrackRef
    amount: number
    tap?: 'pre-fx' | 'pre-fader' | 'post-fader'
  }>
  outputTargetRef?: TrackRef
}

export type InboundTrackRoutingSnapshot = TrackRoutingHistorySnapshot & {
  sourceTrackRef: TrackRef
}

export type SidechainRouteHistorySnapshot = {
  sourceTrackRef: TrackRef
  targetTrackRef: TrackRef
  effectInstanceId: string
}

export type TrackSnapshot = {
  trackRef?: TrackRef
  index: number
  name: string
  volume: number
  pan?: number
  muted?: boolean
  soloed?: boolean
  kind?: TrackKind
  channelRole?: TrackChannelRole
  groupRef?: TrackRef
  collapsed?: boolean
  color?: string
  routing: TrackRoutingHistorySnapshot
}

export type TrackEffect = AudioEffectKind | 'synth' | 'instrument' | 'arp'

export type EffectType = TrackEffect | `master-${AudioEffectKind}`

export type EffectParamsByEffect = AudioEffectParamsByKind & {
  [Kind in AudioEffectKind as `master-${Kind}`]: AudioEffectParamsByKind[Kind]
} & {
  synth: SynthParams
  instrument: TrackInstrumentParams
  arp: ArpeggiatorParams
}

export type TrackAudioEffectSnapshot = {
  [Effect in AudioEffectKind]: {
    effect: Effect
    instanceId?: string
    index?: number
    params: EffectParamsByEffect[Effect]
  }
}[AudioEffectKind]

type EffectTargetId<Effect extends EffectType> = Effect extends TrackEffect ? Track['id'] : 'master'

// The effect fields older history entries carry beside audioEffects.
export type TrackEffectSnapshot = Partial<Pick<AudioEffectParamsByKind, 'eq' | 'compressor' | 'saturator' | 'limiter' | 'delay' | 'reverb' | 'spectral'> & {
  audioEffects: TrackAudioEffectSnapshot[]
  synth: SynthParams
  instrument: TrackInstrumentParams
  arp: ArpeggiatorParams
}>

export type TrackAutomationSnapshot = AutomationEnvelope[]

type EffectParamsCommitPayloadMap = {
  [Effect in EffectType]: {
    targetId: EffectTargetId<Effect>
    effect: Effect
    instanceId?: string
    edit?: LiveProcessorEditIdentity
    from: EffectParamsByEffect[Effect]
    to: EffectParamsByEffect[Effect]
  }
}

export type EffectParamsCommitPayload<Effect extends EffectType = EffectType> = EffectParamsCommitPayloadMap[Effect]

export type EffectParamsCommitOptions = { mergeHistory?: boolean }

type EffectParamsHistoryEntryData<Effect extends EffectType = EffectType> =
  Effect extends EffectType
    ? Omit<EffectParamsCommitPayload<Effect>, 'targetId' | 'edit'> & { trackRef?: TrackRef }
    : never

export type EffectParamsHistoryEntry<Effect extends EffectType = EffectType> = {
  type: 'effect-params'
  projectId: string
  data: EffectParamsHistoryEntryData<Effect>
}

export type AutomationEnvelopeHistoryEntry = {
  type: 'automation-envelope-change'
  projectId: string
  data: {
    before: AutomationEnvelope | null
    after: AutomationEnvelope | null
  }
}

export type LocatorHistoryEntry = {
  type: 'locator-change'
  projectId: string
  data: { before: ProjectLocator | null; after: ProjectLocator | null }
}

// One project tempo change. A replay retimes the project again from the bpm it records, so the entry needs no row data.
export type TempoHistoryEntry = {
  type: 'tempo-change'
  projectId: string
  data: { fromBpm: number; toBpm: number }
}

// One rename of a track or a clip, replayed through project control.
export type NameHistoryEntry = {
  type: 'name-change'
  projectId: string
  data: { target: 'track' | 'clip'; ref: TrackRef | ClipRef; from: string; to: string }
}

export type MidiMappingHistoryEntry = {
  type: 'midi-mapping-change'
  projectId: string
  data: { before: ProjectMidiMapping | null; after: ProjectMidiMapping | null }
}

// One freeze or unfreeze of a track. The record is stored whole so a replay needs no render.
export type TrackFreezeHistoryEntry = {
  type: 'track-freeze-change'
  projectId: string
  data: { trackRef: TrackRef; before: TrackFreeze | null; after: TrackFreeze | null }
}

// One side of a Flatten: the stored rows it holds and the kind and name each freeze file is stored under. Both sides are kept whole so a replay needs no render,
// and the entry stays valid JSON.
export type TrackFlattenState = {
  rows: LocalProjectEntityRow[]
  assetKinds: { id: string; sourceKind: AudioSourceKind | 'freeze'; name?: string }[]
}

export type TrackFlattenHistoryEntry = {
  type: 'track-flatten'
  projectId: string
  data: { trackRef: TrackRef; before: TrackFlattenState; after: TrackFlattenState }
}

// A cloud Flatten: the server returns what it removed, and undo hands that back to it. A redo flattens again with the same clips.
export type TrackFlattenCloudHistoryEntry = {
  type: 'track-flatten-cloud'
  projectId: string
  data: { trackRef: TrackRef; freezeId: string; clips: FlattenWireClip[]; name?: string; before: FlattenSnapshot }
}

// A Bounce Track in Place of a local track: the same two row sets as a Flatten, but the before side never held a freeze record.
export type TrackBounceHistoryEntry = {
  type: 'track-bounce'
  projectId: string
  data: TrackFlattenHistoryEntry['data']
}

// A cloud Bounce: undo hands the server what the bounce removed. Redo puts the kept audio on the track again, with no render.
export type TrackBounceCloudHistoryEntry = {
  type: 'track-bounce-cloud'
  projectId: string
  data: { trackRef: TrackRef; assetKeys: string[]; name: string; clips: FlattenWireClip[]; before: FlattenSnapshot }
}

// A device the user can delete from a track or from the master chain. An instrument is identified by its track alone.
export type DeviceRef =
  | { kind: 'effect'; effectKind: AudioEffectKind; instanceId: string }
  | { kind: 'instrument' }

// One delete of an effect or an instrument. The delete went through project control and captured a recovery: undo restores that
// recovery (the device with its position, params, automation and sidechain routes), and redo deletes the device again, which captures the next one.
export type DeviceDeleteHistoryEntry = {
  type: 'device-delete'
  projectId: string
  data: { trackRef?: TrackRef; device: DeviceRef; recoveryId: string }
}

// One insert of an effect: undo deletes the device through project control, which captures the recovery that redo restores.
export type DeviceInsertHistoryEntry = {
  type: 'device-insert'
  projectId: string
  data: { trackRef?: TrackRef; device: DeviceRef; recoveryId?: string }
}

// A VST3 as the project stores it, with its saved plug-in state (base64) when there is one.
export type ExternalDeviceSnapshot = { processor: ExternalProcessor; state?: string }

// One insert or delete of a VST3 on this machine: the snapshot is null on the side where the plug-in is absent. Undo writes `before`, redo writes `after`.
// Removing a plug-in again re-captures it first, so a replay restores the params and state it had at that moment.
export type ExternalDeviceHistoryEntry = {
  type: 'external-device-change'
  projectId: string
  data: { trackRef?: TrackRef; instanceId: string; before: ExternalDeviceSnapshot | null; after: ExternalDeviceSnapshot | null }
}

type HistoryEntryBody =
  | {
      type: 'section-edit'
      projectId: string
      data: {
        entries: HistoryEntry[]
        // Set while a clip-only section is applied as one server transaction, until the server's answer is applied.
        atomicOperation?: { direction: 'undo' | 'redo'; operationId: string }
      }
    }
  | {
      type: 'control-range-delete'
      projectId: string
      data: {
        trackRefs: TrackRef[]
        startSec: number
        endSec: number
        recoveryId: string
        restoreOperationId?: string
        deleteOperationId?: string
        restoreExpectedRevision?: number
        deleteExpectedRevision?: number
        deleteApprovalToken?: string
      }
    }
  | {
      type: 'clip-create'
      projectId: string
      data: {
        trackRef: TrackRef
        clip: {
          clipRef: ClipRef
          currentId?: string
          startSec: number
          duration: number
          name?: string
          sampleUrl?: string
          source?: AudioSourceMetadata
          sourceAssetKey?: string
          sourceKind?: AudioSourceKind
          midi?: any
          timing?: ClipOffsets
          audioWarp?: AudioWarp
          fades?: ClipFades
          deleteOperationId?: string
          freezeSourceClipKey?: string
        }
      }
    }
  | {
      type: 'clip-delete'
      projectId: string
      data: {
        items: Array<{ trackRef: TrackRef; clip: HistoryClipSnapshot }>
        recreatedClips?: Array<{ clipRef: ClipRef; clipId: string }>
        legacyRecreate?: boolean
        deleteOperationId?: string
      }
    }
  | {
      type: 'clips-move'
      projectId: string
      data: {
        moves: Array<{
          clipRef: ClipRef
          from: { trackRef: TrackRef; startSec: number }
          to: { trackRef: TrackRef; startSec: number }
        }>
      }
    }
  | {
      type: 'clip-timing'
      projectId: string
      data: {
        clipRef: ClipRef
        from: ClipTiming
        to: ClipTiming
      }
    }
  | {
      type: 'clip-fades'
      projectId: string
      data: {
        clipRef: ClipRef
        from: ClipFades
        to: ClipFades
      }
    }
  | {
      type: 'clip-audio-warp'
      projectId: string
      data: {
        clipRef: ClipRef
        from: ClipAudioWarpSnapshot
        to: ClipAudioWarpSnapshot
      }
    }
  | {
      type: 'clip-midi-notes'
      projectId: string
      data: {
        clipRef: ClipRef
        changes: MidiNoteHistoryChange[]
      }
    }
  | {
      type: 'track-create'
      projectId: string
      data: { trackRef: TrackRef; currentTrackId?: string; name?: string; index: number; kind?: TrackKind; channelRole?: TrackChannelRole; collapsed?: boolean; color?: string }
    }
  | {
      type: 'track-clip-create'
      projectId: string
      data: {
        track: { trackRef: TrackRef; currentTrackId?: string; name?: string; index: number; kind?: TrackKind; channelRole?: TrackChannelRole }
        clip: {
          trackRef: TrackRef
          clipRef: ClipRef
          currentId?: string
          startSec: number
          duration: number
          name?: string
          sampleUrl?: string
          source?: AudioSourceMetadata
          sourceAssetKey?: string
          sourceKind?: AudioSourceKind
          midi?: any
          timing?: ClipOffsets
        }
      }
    }
  | {
    type: 'track-delete'
      projectId: string
      data: {
        track: TrackSnapshot
        clips: HistoryClipSnapshot[]
        effects?: TrackEffectSnapshot
        automation?: TrackAutomationSnapshot
        inboundRouting?: InboundTrackRoutingSnapshot[]
        sidechainRoutes?: SidechainRouteHistorySnapshot[]
        freeze?: TrackFreeze
        recreatedTrackId?: string
        recreatedClips?: Array<{ clipRef: ClipRef; clipId: string }>
      }
    }
  | {
      type: 'track-volume'
      projectId: string
      data: { trackRef: TrackRef; scope: HistoryScope; from: number; to: number }
    }
  | {
      type: 'track-pan'
      projectId: string
      data: { trackRef: TrackRef; scope: HistoryScope; from: number; to: number }
    }
  | {
      type: 'track-mute'
      projectId: string
      data: { trackRef: TrackRef; scope: HistoryScope; from: boolean; to: boolean }
    }
  | {
      type: 'track-solo'
      projectId: string
      data: { trackRef: TrackRef; scope: HistoryScope; from: boolean; to: boolean }
    }
  | {
      type: 'track-routing'
      projectId: string
      data: { trackRef: TrackRef; from: TrackRoutingHistorySnapshot; to: TrackRoutingHistorySnapshot }
    }
  | {
      type: 'track-group'
      projectId: string
      data: {
        groupTrackRef: TrackRef
        currentGroupTrackId?: string
        groupTrack: { index: number; name: string; color?: string }
        childUpdates: Array<{
          trackRef: TrackRef
          previousGroupRef?: TrackRef
          previousOutputTargetRef?: TrackRef
          nextOutputTargetRef?: TrackRef
        }>
      }
    }
  | {
      type: 'track-ungroup'
      projectId: string
      data: {
        groupTrackRef: TrackRef
        sourceGroupTrackId?: string
        currentGroupTrackId?: string
        restoreOperationId?: string
        groupTrack?: TrackSnapshot
        effects?: TrackEffectSnapshot
        automation?: TrackAutomationSnapshot
        sidechainRoutes?: SidechainRouteHistorySnapshot[]
        childSnapshots: Array<{
          trackRef: TrackRef
          previousGroupRef: TrackRef
          previousOutputTargetRef?: TrackRef
          nextOutputTargetRef?: TrackRef
        }>
      }
    }
  | {
      type: 'track-color'
      projectId: string
      data: { trackRef: TrackRef; from: string | undefined; to: string | undefined }
    }
  | {
      type: 'track-color-cascade'
      projectId: string
      data: {
        tracks: Array<{ trackRef: TrackRef; from: string | undefined; to: string | undefined }>
        clips: Array<{ clipRef: ClipRef; from: string | undefined; to: string }>
      }
    }
  | {
      type: 'track-reorder'
      projectId: string
      data: {
        patches: Array<{
          trackRef: TrackRef
          fromIndex: number
          toIndex: number
          fromGroupRef?: TrackRef
          toGroupRef?: TrackRef
          fromOutputTargetRef?: TrackRef
          toOutputTargetRef?: TrackRef
        }>
      }
    }
  | {
      type: 'clip-color'
      projectId: string
      data: { clipRef: ClipRef; from: string | undefined; to: string | undefined }
    }
  | AutomationEnvelopeHistoryEntry
  | EffectParamsHistoryEntry
  | MidiMappingHistoryEntry
  | LocatorHistoryEntry
  | NameHistoryEntry
  | TempoHistoryEntry
  | TrackFreezeHistoryEntry
  | TrackFlattenHistoryEntry
  | TrackFlattenCloudHistoryEntry
  | TrackBounceHistoryEntry
  | TrackBounceCloudHistoryEntry
  | DeviceDeleteHistoryEntry
  | DeviceInsertHistoryEntry
  | ExternalDeviceHistoryEntry

// The project tempo a cloud entry's seconds were made at, stamped when it is pushed. Replay sends it as basisTempoBpm so the
// server keeps the edit's beat after a tempo change. A section's children replay at the tempo of the section.
export type HistoryEntry = HistoryEntryBody & { basisTempoBpm?: number }

export type MergeKey = string

export type PersistedHistory = {
  undo: HistoryEntry[]
  redo: HistoryEntry[]
}

// What a replay did. `skipped` holds user-facing labels of the properties left as is because someone else changed them.
export type ReplayOutcome = { applied: boolean; skipped: string[] }
