import { buildClipHistorySnapshot } from '~/lib/clip-history-snapshot'
import type { AutomationEnvelope, ClipCreateSnapshot, ProjectLocator, ProjectMidiMapping } from '@daw-browser/shared'
import { createTimelineTrackIndex } from '@daw-browser/timeline-core/track-index'
import type { ExternalSidechainRoute, Track, TrackKind, TrackRouting } from '@daw-browser/timeline-core/types'
import type { ClipFades } from '@daw-browser/timeline-core/clip-fades'
import type { TrackFreeze } from '@daw-browser/timeline-core/track-freeze'
import { midiNotesEqual, type MidiEditorNote } from '~/lib/midi-editor-grid'
import type { FlattenSnapshot } from '../../../convex/trackFlatten'
import type { FlattenWireClip } from '~/lib/freeze/flatten-track'

import { buildTrackRoutingHistorySnapshot, getClipHistoryRef, getTrackHistoryRef } from './refs'
import type {
  EffectParamsCommitPayload,
  EffectParamsHistoryEntry,
  HistoryEntry,
  HistoryScope,
  LocatorHistoryEntry,
  MidiMappingHistoryEntry,
  MidiNoteHistoryChange,
  NameHistoryEntry,
  TempoHistoryEntry,
  TrackAutomationSnapshot,
  TrackEffectSnapshot,
  SidechainRouteHistorySnapshot,
  TrackBounceCloudHistoryEntry,
  TrackBounceHistoryEntry,
  TrackFlattenCloudHistoryEntry,
  TrackFlattenHistoryEntry,
  TrackFlattenState,
  TrackFreezeHistoryEntry,
  TrackRef,
} from './types'

export function buildControlRangeDeleteHistoryEntry(input: {
  projectId: string
  tracks: Track[]
  trackIds: Track['id'][]
  startSec: number
  endSec: number
  recoveryId: string
  basisTempoBpm?: number
}): Extract<HistoryEntry, { type: 'control-range-delete' }> {
  const tracksById = new Map(input.tracks.map((track) => [track.id, track]))

  return {
    type: 'control-range-delete',
    projectId: input.projectId,
    basisTempoBpm: input.basisTempoBpm,
    data: {
      trackRefs: input.trackIds.map((trackId) => getTrackHistoryRef(tracksById.get(trackId))),
      startSec: input.startSec,
      endSec: input.endSec,
      recoveryId: input.recoveryId,
    },
  }
}

export function buildTrackCreateHistoryEntry(input: {
  projectId: string
  trackId: Track['id']
  name?: string
  index: number
  kind?: TrackKind
  channelRole?: Track['channelRole']
  collapsed?: boolean
  color?: string
}): Extract<HistoryEntry, { type: 'track-create' }> {
  return {
    type: 'track-create',
    projectId: input.projectId,
    data: {
      trackRef: input.trackId,
      currentTrackId: input.trackId,
      name: input.name,
      index: input.index,
      kind: input.kind,
      channelRole: input.channelRole,
      collapsed: input.collapsed,
      color: input.color,
    },
  }
}

export function buildTrackClipCreateHistoryEntry(input: {
  projectId: string
  track: Track
  tracks: Track[]
  clipId: string
  clip: ClipCreateSnapshot
}): Extract<HistoryEntry, { type: 'track-clip-create' }> {
  const trackRef = getTrackHistoryRef(input.track)

  return {
    type: 'track-clip-create',
    projectId: input.projectId,
    data: {
      track: {
        trackRef,
        currentTrackId: input.track.id,
        name: input.track.name,
        index: input.tracks.findIndex((entry) => entry.id === input.track.id),
        kind: input.track.kind,
        channelRole: input.track.channelRole,
      },
      clip: {
        trackRef,
        clipRef: input.clipId,
        currentId: input.clipId,
        ...input.clip,
      },
    },
  }
}

export function buildTrackDeleteHistoryEntry(input: {
  projectId: string
  track: Track
  tracks: Track[]
  effects?: TrackEffectSnapshot
  automation?: TrackAutomationSnapshot
  sidechainRoutes?: ExternalSidechainRoute[]
}): Extract<HistoryEntry, { type: 'track-delete' }> {
  const { projectId, track, tracks, effects, automation } = input
  const trackRef = getTrackHistoryRef(track)
  const trackRefById = new Map(tracks.map((entry) => [entry.id, getTrackHistoryRef(entry)]))
  const trackIndex = tracks.findIndex((entry) => entry.id === track.id)

  const inboundRouting = tracks
    .filter((entry) => entry.id !== track.id)
    .flatMap((entry) => {
      const sends = (entry.sends ?? []).filter((send) => send.targetId === track.id)
      const outputTargetId = entry.outputTargetId === track.id ? track.id : undefined

      if (sends.length === 0 && !outputTargetId) return []

      return [{
        sourceTrackRef: getTrackHistoryRef(entry),
        ...buildTrackRoutingHistorySnapshot({ sends, outputTargetId }, tracks),
      }]
    })

  const sidechainRoutes: SidechainRouteHistorySnapshot[] = (input.sidechainRoutes ?? [])
    .filter((route) => route.sourceTrackId === track.id || route.targetTrackId === track.id)
    .map((route) => ({
      sourceTrackRef: trackRefById.get(route.sourceTrackId) ?? '',
      targetTrackRef: trackRefById.get(route.targetTrackId) ?? '',
      effectInstanceId: route.effectInstanceId,
    }))
    .filter((route) => route.sourceTrackRef && route.targetTrackRef)

  return {
    type: 'track-delete',
    projectId,
    data: {
      track: {
        trackRef,
        index: trackIndex,
        name: track.name,
        volume: track.volume,
        pan: track.pan,
        muted: track.muted,
        soloed: track.soloed,
        kind: track.kind,
        channelRole: track.channelRole,
        groupRef: track.groupId ? getTrackHistoryRef(tracks.find((entry) => entry.id === track.groupId)) : undefined,
        collapsed: track.collapsed,
        color: track.color,
        routing: buildTrackRoutingHistorySnapshot(track, tracks),
      },
      clips: track.clips.map((clip) => buildClipHistorySnapshot(clip)),
      effects,
      automation,
      inboundRouting,
      sidechainRoutes,
      freeze: track.freeze,
    },
  }
}

export function buildTrackGroupHistoryEntry(input: {
  projectId: string
  tracks: Track[]
  groupTrack: Track
  groupTrackIndex: number
  childTrackIds: Track['id'][]
  nextOutputTargetIdsByTrackId?: ReadonlyMap<Track['id'], Track['id'] | undefined>
}): Extract<HistoryEntry, { type: 'track-group' }> {
  const childIds = new Set(input.childTrackIds)
  const trackRefById = new Map(input.tracks.map((track) => [track.id, getTrackHistoryRef(track)]))
  trackRefById.set(input.groupTrack.id, getTrackHistoryRef(input.groupTrack))

  return {
    type: 'track-group',
    projectId: input.projectId,
    data: {
      groupTrackRef: getTrackHistoryRef(input.groupTrack),
      currentGroupTrackId: input.groupTrack.id,
      groupTrack: {
        index: input.groupTrackIndex,
        name: input.groupTrack.name,
        color: input.groupTrack.color,
      },
      childUpdates: input.tracks
        .filter((track) => childIds.has(track.id))
        .map((track) => {
          const nextOutputTargetId = input.nextOutputTargetIdsByTrackId?.has(track.id)
            ? input.nextOutputTargetIdsByTrackId.get(track.id)
            : input.groupTrack.id

          return {
            trackRef: getTrackHistoryRef(track),
            previousGroupRef: track.groupId ? trackRefById.get(track.groupId) : undefined,
            previousOutputTargetRef: track.outputTargetId ? trackRefById.get(track.outputTargetId) : undefined,
            nextOutputTargetRef: nextOutputTargetId ? trackRefById.get(nextOutputTargetId) : undefined,
          }
        }),
    },
  }
}

export function buildTrackUngroupHistoryEntry(input: {
  projectId: string
  tracks: Track[]
  groupTrack: Track
  childTrackIds: Track['id'][]
  nextOutputTargetIdsByTrackId?: ReadonlyMap<Track['id'], Track['id'] | undefined>
  effects?: TrackEffectSnapshot
  automation?: TrackAutomationSnapshot
  sidechainRoutes?: ExternalSidechainRoute[]
}): Extract<HistoryEntry, { type: 'track-ungroup' }> {
  const childIds = new Set(input.childTrackIds)
  const trackRefById = new Map(input.tracks.map((track) => [track.id, getTrackHistoryRef(track)]))

  return {
    type: 'track-ungroup',
    projectId: input.projectId,
    data: {
      groupTrackRef: getTrackHistoryRef(input.groupTrack),
      sourceGroupTrackId: input.groupTrack.id,
      restoreOperationId: crypto.randomUUID(),
      groupTrack: {
        trackRef: getTrackHistoryRef(input.groupTrack),
        index: input.tracks.findIndex((track) => track.id === input.groupTrack.id),
        name: input.groupTrack.name,
        volume: input.groupTrack.volume,
        pan: input.groupTrack.pan,
        muted: input.groupTrack.muted,
        soloed: input.groupTrack.soloed,
        kind: input.groupTrack.kind,
        channelRole: input.groupTrack.channelRole,
        groupRef: input.groupTrack.groupId ? trackRefById.get(input.groupTrack.groupId) : undefined,
        collapsed: input.groupTrack.collapsed,
        color: input.groupTrack.color,
        routing: buildTrackRoutingHistorySnapshot(input.groupTrack, input.tracks),
      },
      effects: input.effects,
      automation: input.automation,
      sidechainRoutes: (input.sidechainRoutes ?? [])
        .filter((route) => route.sourceTrackId === input.groupTrack.id || route.targetTrackId === input.groupTrack.id)
        .map((route) => ({
          sourceTrackRef: trackRefById.get(route.sourceTrackId) ?? '',
          targetTrackRef: trackRefById.get(route.targetTrackId) ?? '',
          effectInstanceId: route.effectInstanceId,
        }))
        .filter((route) => route.sourceTrackRef && route.targetTrackRef),
      childSnapshots: input.tracks
        .filter((track) => childIds.has(track.id))
        .map((track) => {
          const nextOutputTargetId = input.nextOutputTargetIdsByTrackId?.get(track.id)

          return {
            trackRef: getTrackHistoryRef(track),
            previousGroupRef: getTrackHistoryRef(input.groupTrack),
            previousOutputTargetRef: track.outputTargetId ? trackRefById.get(track.outputTargetId) : undefined,
            nextOutputTargetRef: nextOutputTargetId ? trackRefById.get(nextOutputTargetId) : undefined,
          }
        }),
    },
  }
}

export function buildTrackColorCascadeHistoryEntry(input: {
  projectId: string
  tracks: Track[]
  trackUpdates: Array<{ trackId: Track['id']; from: string | undefined; to: string | undefined }>
  clipUpdates: Array<{ clipId: string; from: string; to: string }>
}): Extract<HistoryEntry, { type: 'track-color-cascade' }> {
  const trackById = new Map(input.tracks.map((track) => [track.id, track]))
  const clipById = new Map(input.tracks.flatMap((track) => track.clips.map((clip) => [clip.id, clip] as const)))

  return {
    type: 'track-color-cascade',
    projectId: input.projectId,
    data: {
      tracks: input.trackUpdates.flatMap((update) => {
        const track = trackById.get(update.trackId)

        return track ? [{ trackRef: getTrackHistoryRef(track), from: update.from, to: update.to }] : []
      }),
      clips: input.clipUpdates.flatMap((update) => {
        const clip = clipById.get(update.clipId)

        return clip ? [{ clipRef: getClipHistoryRef(clip), from: update.from, to: update.to }] : []
      }),
    },
  }
}

export function buildClipColorHistoryEntry(input: {
  projectId: string
  clip: Track['clips'][number]
  from: string | undefined
  to: string | undefined
}): Extract<HistoryEntry, { type: 'clip-color' }> {
  return {
    type: 'clip-color',
    projectId: input.projectId,
    data: {
      clipRef: getClipHistoryRef(input.clip),
      from: input.from,
      to: input.to,
    },
  }
}

export function buildTrackReorderHistoryEntry(input: {
  projectId: string
  tracks: Track[]
  patches: Array<{ trackId: Track['id']; index: number; groupId: Track['id'] | undefined; outputTargetId: Track['id'] | undefined }>
}): Extract<HistoryEntry, { type: 'track-reorder' }> {
  const trackById = new Map(input.tracks.map((track, index) => [track.id, { track, index }]))

  return {
    type: 'track-reorder',
    projectId: input.projectId,
    data: {
      patches: input.patches.flatMap((patch) => {
        const entry = trackById.get(patch.trackId)

        if (!entry) return []

        return [{
          trackRef: getTrackHistoryRef(entry.track),
          fromIndex: entry.index,
          toIndex: patch.index,
          fromGroupRef: entry.track.groupId ? getTrackHistoryRef(trackById.get(entry.track.groupId)?.track) : undefined,
          toGroupRef: patch.groupId ? getTrackHistoryRef(trackById.get(patch.groupId)?.track) : undefined,
          fromOutputTargetRef: entry.track.outputTargetId ? getTrackHistoryRef(trackById.get(entry.track.outputTargetId)?.track) : undefined,
          toOutputTargetRef: patch.outputTargetId ? getTrackHistoryRef(trackById.get(patch.outputTargetId)?.track) : undefined,
        }]
      }),
    },
  }
}

export function buildTrackVolumeHistoryEntry(input: {
  projectId: string
  track: Track
  scope: HistoryScope
  from: number
  to: number
}): Extract<HistoryEntry, { type: 'track-volume' }> {
  return {
    type: 'track-volume',
    projectId: input.projectId,
    data: {
      trackRef: getTrackHistoryRef(input.track),
      scope: input.scope,
      from: input.from,
      to: input.to,
    },
  }
}

export function buildTrackPanHistoryEntry(input: {
  projectId: string
  track: Track
  scope: HistoryScope
  from: number
  to: number
}): Extract<HistoryEntry, { type: 'track-pan' }> {
  return {
    type: 'track-pan',
    projectId: input.projectId,
    data: {
      trackRef: getTrackHistoryRef(input.track),
      scope: input.scope,
      from: input.from,
      to: input.to,
    },
  }
}

export function buildTrackBooleanHistoryEntry(input: {
  type: 'track-mute' | 'track-solo'
  projectId: string
  track: Track
  scope: HistoryScope
  from: boolean
  to: boolean
}): Extract<HistoryEntry, { type: 'track-mute' | 'track-solo' }> {
  return {
    type: input.type,
    projectId: input.projectId,
    data: {
      trackRef: getTrackHistoryRef(input.track),
      scope: input.scope,
      from: input.from,
      to: input.to,
    },
  }
}

export function buildTrackRoutingHistoryEntry(input: {
  projectId: string
  track: Track
  tracks: Track[]
  from: TrackRouting
  to: TrackRouting
}): Extract<HistoryEntry, { type: 'track-routing' }> {
  return {
    type: 'track-routing',
    projectId: input.projectId,
    data: {
      trackRef: getTrackHistoryRef(input.track),
      from: buildTrackRoutingHistorySnapshot(input.from, input.tracks),
      to: buildTrackRoutingHistorySnapshot(input.to, input.tracks),
    },
  }
}

type EffectParamsHistoryEntryInput = {
  projectId: string
  tracks: Track[]
  payload: EffectParamsCommitPayload
}

export function buildEffectParamsHistoryEntry(input: EffectParamsHistoryEntryInput): EffectParamsHistoryEntry {
  const track = input.tracks.find((entry) => entry.id === input.payload.targetId)
  const trackRef = track ? getTrackHistoryRef(track) : undefined
  const { targetId: _targetId, edit: _edit, ...data } = input.payload

  return {
    type: 'effect-params',
    projectId: input.projectId,
    data: {
      ...data,
      trackRef,
    },
  }
}

export function buildAutomationEnvelopeHistoryEntry(input: {
  projectId: string
  before: AutomationEnvelope | null
  after: AutomationEnvelope | null
  basisTempoBpm?: number
}): Extract<HistoryEntry, { type: 'automation-envelope-change' }> {
  return {
    type: 'automation-envelope-change',
    projectId: input.projectId,
    basisTempoBpm: input.basisTempoBpm,
    data: {
      before: input.before,
      after: input.after,
    },
  }
}

export function buildMidiMappingHistoryEntry(input: {
  projectId: string
  before: ProjectMidiMapping | null
  after: ProjectMidiMapping | null
}): MidiMappingHistoryEntry {
  return { type: 'midi-mapping-change', projectId: input.projectId, data: { before: input.before, after: input.after } }
}

export function buildLocatorHistoryEntry(input: {
  projectId: string
  before: ProjectLocator | null
  after: ProjectLocator | null
}): LocatorHistoryEntry {
  return { type: 'locator-change', projectId: input.projectId, data: { before: input.before, after: input.after } }
}

export function buildNameHistoryEntry(input: {
  projectId: string
  target: NameHistoryEntry['data']['target']
  ref: NameHistoryEntry['data']['ref']
  from: string
  to: string
}): NameHistoryEntry {
  const { projectId, ...data } = input

  return { type: 'name-change', projectId, data }
}

export function buildTempoHistoryEntry(input: {
  projectId: string
  fromBpm: number
  toBpm: number
}): TempoHistoryEntry {
  const { projectId, ...data } = input

  return { type: 'tempo-change', projectId, data }
}

export function buildTrackFlattenHistoryEntry(input: {
  projectId: string
  trackRef: TrackRef
  before: TrackFlattenState
  after: TrackFlattenState
}): TrackFlattenHistoryEntry {
  return { type: 'track-flatten', projectId: input.projectId, data: { trackRef: input.trackRef, before: input.before, after: input.after } }
}

export function buildTrackFlattenCloudHistoryEntry(input: {
  projectId: string
  trackRef: TrackRef
  freezeId: string
  clips: FlattenWireClip[]
  name?: string
  before: FlattenSnapshot
}): TrackFlattenCloudHistoryEntry {
  return { type: 'track-flatten-cloud', projectId: input.projectId, data: { trackRef: input.trackRef, freezeId: input.freezeId, clips: input.clips, name: input.name, before: input.before } }
}

export function buildTrackBounceHistoryEntry(input: {
  projectId: string
  trackRef: TrackRef
  before: TrackFlattenState
  after: TrackFlattenState
}): TrackBounceHistoryEntry {
  return { type: 'track-bounce', projectId: input.projectId, data: { trackRef: input.trackRef, before: input.before, after: input.after } }
}

export function buildTrackBounceCloudHistoryEntry(input: {
  projectId: string
  trackRef: TrackRef
  assetKeys: string[]
  name: string
  clips: FlattenWireClip[]
  before: FlattenSnapshot
}): TrackBounceCloudHistoryEntry {
  return { type: 'track-bounce-cloud', projectId: input.projectId, data: { trackRef: input.trackRef, assetKeys: input.assetKeys, name: input.name, clips: input.clips, before: input.before } }
}

export function buildTrackFreezeHistoryEntry(input: {
  projectId: string
  trackRef: TrackRef
  before: TrackFreeze | null
  after: TrackFreeze | null
}): TrackFreezeHistoryEntry {
  return { type: 'track-freeze-change', projectId: input.projectId, data: { trackRef: input.trackRef, before: input.before, after: input.after } }
}

export function buildClipDeleteHistoryEntry(input: {
  projectId: string
  tracks: Track[]
  clipIds: Iterable<string>
  recoveryIdsByClipId?: ReadonlyMap<string, string>
  recoveryOperationId?: string
}): Extract<HistoryEntry, { type: 'clip-delete' }> {
  const selectedIds = new Set(input.clipIds)

  return {
    type: 'clip-delete',
    projectId: input.projectId,
    data: {
      items: input.tracks.flatMap((track) => track.clips
        .filter((clip) => selectedIds.has(clip.id))
        .map((clip) => ({
          trackRef: getTrackHistoryRef(track),
          clip: {
            ...buildClipHistorySnapshot(clip),
            recoveryId: input.recoveryIdsByClipId?.get(clip.id) ? input.recoveryIdsByClipId.get(clip.id) : undefined,
            recoveryOperationId: input.recoveryOperationId ? input.recoveryOperationId : undefined,
            recoverySourceClipId: input.recoveryOperationId ? clip.id : undefined,
          },
        }))),
    },
  }
}

export function buildClipsMoveHistoryEntry(input: {
  projectId: string
  tracks: Track[]
  moves: Array<{
    clipId: string
    from: { trackId: Track['id']; startSec: number }
    to: { trackId: Track['id']; startSec: number }
  }>
  basisTempoBpm?: number
}): Extract<HistoryEntry, { type: 'clips-move' }> {
  const trackIndex = createTimelineTrackIndex(input.tracks)

  return {
    type: 'clips-move',
    projectId: input.projectId,
    basisTempoBpm: input.basisTempoBpm,
    data: {
      moves: input.moves.map((move) => ({
        clipRef: getClipHistoryRef(trackIndex.clipById.get(move.clipId)),
        from: {
          trackRef: getTrackHistoryRef(trackIndex.trackById.get(move.from.trackId)),
          startSec: move.from.startSec,
        },
        to: {
          trackRef: getTrackHistoryRef(trackIndex.trackById.get(move.to.trackId)),
          startSec: move.to.startSec,
        },
      })),
    },
  }
}

export function buildClipTimingHistoryEntry(input: {
  projectId: string
  clip: Track['clips'][number]
  from: Extract<HistoryEntry, { type: 'clip-timing' }>['data']['from']
  to: Extract<HistoryEntry, { type: 'clip-timing' }>['data']['to']
  basisTempoBpm?: number
}): Extract<HistoryEntry, { type: 'clip-timing' }> {
  return {
    type: 'clip-timing',
    projectId: input.projectId,
    basisTempoBpm: input.basisTempoBpm,
    data: {
      clipRef: getClipHistoryRef(input.clip),
      from: input.from,
      to: input.to,
    },
  }
}

export function buildClipFadesHistoryEntry(input: {
  projectId: string
  clip: Track['clips'][number]
  from: ClipFades
  to: ClipFades
}): Extract<HistoryEntry, { type: 'clip-fades' }> {
  return {
    type: 'clip-fades',
    projectId: input.projectId,
    data: {
      clipRef: getClipHistoryRef(input.clip),
      from: input.from,
      to: input.to,
    },
  }
}

function diffMidiNotesById(from: MidiEditorNote[], to: MidiEditorNote[]): MidiNoteHistoryChange[] {
  const fromById = new Map<string, MidiEditorNote>(from.map((note) => [note.id, note]))
  const toById = new Map<string, MidiEditorNote>(to.map((note) => [note.id, note]))
  const ids = new Set([...fromById.keys(), ...toById.keys()])

  return Array.from(ids, (id) => ({ id, before: fromById.get(id), after: toById.get(id) }))
    .filter(({ before, after }) => !(before && after && midiNotesEqual(before, after)))
}

export function buildClipMidiNotesHistoryEntry(input: {
  projectId: string
  clip: Track['clips'][number]
  from: MidiEditorNote[]
  to: MidiEditorNote[]
}): Extract<HistoryEntry, { type: 'clip-midi-notes' }> | undefined {
  const changes = diffMidiNotesById(input.from, input.to)

  if (changes.length === 0) return undefined

  return {
    type: 'clip-midi-notes',
    projectId: input.projectId,
    data: {
      clipRef: getClipHistoryRef(input.clip),
      changes,
    },
  }
}
