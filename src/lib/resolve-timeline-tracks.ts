import type { FunctionReturnType } from 'convex/server'

import type { ClipMediaCache } from '~/lib/clip-buffer-cache'
import type { convexApi } from '~/lib/convex'
import { audioWarpEqual, isLocalId, isTrackKind, isLocalProjectAssetKey, normalizeAudioWarp, normalizeLegacyMidiClip, normalizeTrackChannelRole, sanitizeAudioSourceKind } from '@daw-browser/shared'
import { resolveTrackMixView } from '~/lib/timeline-mix-authority'
import type { PendingTrackMixState } from '~/lib/timeline-mixer-pending'
import type { TimelineSnapshot } from '~/lib/timeline-repository/types'
import { cloneTimelineClip, cloneTimelineTrack } from '~/lib/timeline-clone'
import { getDefaultClipColor } from '~/lib/clip-color'
import { reuseEqualByKey } from '~/lib/reuse-equal'
import { createTimelineTrackIndex } from '@daw-browser/timeline-core/track-index'
import type { LocalMixMap } from '~/lib/timeline-storage'
import { normalizeTrackRouting } from '@daw-browser/timeline-core/track-routing'
import type { Track, Clip, TrackRouting, TrackSend } from '@daw-browser/timeline-core/types'
import { clipFadesEqual, normalizeClipFades, type ClipFades } from '@daw-browser/timeline-core/clip-fades'
import type { RuntimeClip, RuntimeTrack } from '~/lib/timeline-runtime-types'
import { convexTrackFreezes } from '~/lib/freeze/convex-track-freezes'
import { projectTrackFreezes } from '~/lib/freeze/project-track-freezes'

type FullTimelineView = FunctionReturnType<typeof convexApi.timeline.fullView>

type TimelineTrackLike<TTrackId extends string = Track['id']> = Omit<Track, 'id' | 'outputTargetId' | 'sends'> & {
  id: TTrackId
  outputTargetId?: TTrackId
  sends?: Array<Omit<TrackSend, 'targetId'> & { targetId: TTrackId }>
}

export type TimelineViewTrackLike<TTrackId extends string = Track['id']> = {
  _id: TTrackId
  name?: string
  index: number
  pan?: number
  kind?: string
  groupId?: TTrackId
  collapsed?: boolean
  color?: string
  lockedBy?: string | null
  channelRole?: string
  outputTargetId?: TTrackId
  sends?: Array<Omit<TrackSend, 'targetId'> & { targetId: TTrackId }>
}

export type TimelineViewLike<TTrackId extends string = Track['id']> = {
  tracks: Array<TimelineViewTrackLike<TTrackId>>
  clips: Array<{ _id: string; trackId: TTrackId; startSec: number; duration: number; fades?: Partial<ClipFades>; sourceKind?: string } & Partial<Omit<Clip, 'fades' | 'sourceKind'>>>
}

export type ClipTimelinePatch<TTrackId extends string = Track['id']> = {
  color?: string
  trackId?: TTrackId
  startSec?: number
  duration?: number
  leftPadSec?: number
  bufferOffsetSec?: number
  audioWarp?: Clip['audioWarp']
  gain?: number
  fades?: ClipFades
  midiOffsetBeats?: number
}

export type PendingTrackEntry<TTrackId extends string = Track['id']> = {
  index: number
  track: TimelineTrackLike<TTrackId>
}

type TimelineRoutingState = {
  serverVolumes: Map<Track['id'], number>
  serverPans?: Map<Track['id'], number>
  serverMuted: Map<Track['id'], boolean>
  serverSoloed: Map<Track['id'], boolean>
  serverRouting: Map<Track['id'], TrackRouting & { sends: TrackSend[] }>
}

type ResolveTimelineTracksOptions = {
  projectId?: string
  server: {
    data?: FullTimelineView
    localSnapshot?: TimelineSnapshot | null
    trackState?: TimelineRoutingState | null
  }
  client: {
    mix: {
      syncMix: boolean
      writableTrackIds: Set<string>
      localByTrackId: LocalMixMap
      pendingSharedTrackVolumes: Map<string, number>
      pendingSharedTrackPans: Map<string, number>
      pendingSharedTrackRouting: Map<string, TrackRouting & { sends: TrackSend[] }>
      pendingSharedMixByTrackId: Map<string, PendingTrackMixState>
    }
    tracks: {
      pendingEntriesById: Map<Track['id'], PendingTrackEntry>
      removedIds: Set<Track['id']>
      pendingLocksById: Map<Track['id'], string | null>
      historyRefsById: Map<Track['id'], string>
      namesByHistoryRef: Map<string, string>
    }
    clips: {
      pendingCreatesById: Map<string, { trackId: Track['id']; clip: RuntimeClip }>
      removedIds: Set<string>
      committedEditsById: Map<string, ClipTimelinePatch>
      draftEditsById: Map<string, ClipTimelinePatch>
      previewByTrackId: Map<Track['id'], RuntimeClip[]>
      historyRefsById: Map<string, string>
    }
  }
  buffers: ClipMediaCache
}

type ServerTimelineIndex<TTrackId extends string = Track['id']> = {
  trackIds: Set<TTrackId>
  trackRowsById: Map<TTrackId, TimelineViewTrackLike<TTrackId>>
  clipIds: Set<string>
  clipRowsById: Map<string, { trackId: TTrackId; startSec: number; duration: number; color?: string; leftPadSec: number; bufferOffsetSec: number; audioWarp?: Clip['audioWarp']; gain?: number; fades?: ClipFades; midiOffsetBeats: number }>
  trackLocksById: Map<TTrackId, string | null>
}


const nearlyEqual = (left: number | undefined, right: number | undefined) => {
  if (left === undefined || right === undefined) return left === right

  return Math.abs(left - right) < 1e-6
}

const optionalIdEqual = (left: string | undefined, right: string | undefined) => (
  left === undefined || right === undefined
    ? left === right
    : String(left) === String(right)
)

const trackSendsEqual = (
  left: readonly TrackSend[] | undefined,
  right: readonly TrackSend[] | undefined,
) => {
  const leftSends = left ?? []
  const rightSends = right ?? []

  if (leftSends.length !== rightSends.length) return false

  return leftSends.every((send, index) => {
    const other = rightSends[index]

    return !!other
      && optionalIdEqual(send.targetId, other.targetId)
      && nearlyEqual(send.amount, other.amount)
      && (send.tap ?? "post-fader") === (other.tap ?? "post-fader")
  })
}

const normalizeTrackKind = (value: string | undefined): Track['kind'] => isTrackKind(value) ? value : undefined

const normalizeSourceKind = (value: string | undefined): Clip['sourceKind'] => {
  return sanitizeAudioSourceKind(value)
}

const normalizeMidi = (value: FullTimelineView['clips'][number]['midi']): Clip['midi'] => {
  if (!value) return undefined

  try {
    return normalizeLegacyMidiClip(value)
  } catch {
    return undefined
  }
}

const getWaveformAssetKey = (projectId: string | undefined, sourceAssetKey: string | undefined) => {
  if (!projectId || !sourceAssetKey) return sourceAssetKey

  return isLocalId('project', projectId) && isLocalProjectAssetKey(sourceAssetKey)
    ? `${projectId}:${sourceAssetKey}`
    : sourceAssetKey
}

const sortTrackClips = (track: RuntimeTrack) => {
  track.clips.sort((left, right) => left.startSec - right.startSec)
}

const attachClipBuffer = (
  clip: RuntimeClip,
  projectId: string | undefined,
  buffers: ClipMediaCache,
): RuntimeClip => ({
  ...clip,
  buffer: buffers.getBuffer(clip.id) ?? clip.buffer ?? null,
  mediaStatus: buffers.getMediaStatus(clip.id),
  waveformAssetKey: getWaveformAssetKey(projectId, clip.sourceAssetKey),
})

const resolveTrackName = (input: {
  historyRef: string
  explicitName?: string
  fallbackIndex: number
  namesByHistoryRef: Map<string, string>
}) => {
  if (input.explicitName) return input.explicitName
  const rememberedName = input.namesByHistoryRef.get(input.historyRef)

  if (rememberedName) return rememberedName

  return `Track ${input.fallbackIndex}`
}

const applyClipPatch = (clip: RuntimeClip, patch: ClipTimelinePatch | undefined): RuntimeClip => {
  if (!patch) return clip

  return {
    ...clip,
    startSec: patch.startSec ?? clip.startSec,
    duration: patch.duration ?? clip.duration,
    leftPadSec: patch.leftPadSec ?? clip.leftPadSec,
    bufferOffsetSec: patch.bufferOffsetSec ?? clip.bufferOffsetSec,
    audioWarp: patch.audioWarp === undefined ? clip.audioWarp : normalizeAudioWarp(patch.audioWarp),
    gain: patch.gain ?? clip.gain,
    fades: patch.fades === undefined ? clip.fades : normalizeClipFades(patch.fades, patch.duration ?? clip.duration),
    midiOffsetBeats: patch.midiOffsetBeats ?? clip.midiOffsetBeats,
  }
}

const removeClipFromTrack = (track: RuntimeTrack | undefined, clipId: string) => {
  if (!track) return
  track.clips = track.clips.filter((clip) => clip.id !== clipId)
}

const pushClipToTrack = (track: RuntimeTrack | undefined, clip: RuntimeClip) => {
  if (!track) return
  track.clips.push(clip)
}

const applyTrackMix = (
  track: RuntimeTrack,
  options: ResolveTimelineTracksOptions,
  tracks: RuntimeTrack[],
) => {
  const localMixState = options.client.mix.localByTrackId[track.id]
  const canWriteSharedMix = options.client.mix.writableTrackIds.has(track.id)
  const serverState = options.server.trackState
  const serverVolume = serverState?.serverVolumes.get(track.id)
  const pendingRouting = options.client.mix.pendingSharedTrackRouting.get(track.id)
  const pendingMix = options.client.mix.pendingSharedMixByTrackId.get(track.id)
  const pendingTrack = options.client.tracks.pendingEntriesById.get(track.id)?.track
  const serverRouting = serverState?.serverRouting.get(track.id)

  const localRouting = localMixState?.sends !== undefined || localMixState?.outputTargetId !== undefined
    ? {
        sends: localMixState.sends ?? track.sends ?? [],
        outputTargetId: localMixState.outputTargetId ?? undefined,
      }
    : undefined

  const pendingTrackRouting = pendingTrack
    ? {
        sends: pendingTrack.sends ?? track.sends ?? [],
        outputTargetId: pendingTrack.outputTargetId,
      }
    : undefined

  const resolvedMix = resolveTrackMixView({
    canWriteSharedMix,
    syncMix: options.client.mix.syncMix,
    current: {
      volume: track.volume,
      pan: track.pan,
      muted: track.muted,
      soloed: track.soloed,
    },
    local: localMixState,
    server: {
      volume: serverVolume,
      pan: serverState?.serverPans?.get(track.id),
      muted: serverState?.serverMuted.get(track.id),
      soloed: serverState?.serverSoloed.get(track.id),
    },
    pendingShared: {
      volume: options.client.mix.pendingSharedTrackVolumes.get(track.id),
      pan: options.client.mix.pendingSharedTrackPans.get(track.id),
      muted: pendingMix?.muted,
      soloed: pendingMix?.soloed,
    },
  })

  track.volume = resolvedMix.volume ?? track.volume
  track.pan = resolvedMix.pan ?? track.pan
  track.muted = resolvedMix.muted
  track.soloed = resolvedMix.soloed

  const routingSource = localRouting ?? (canWriteSharedMix && pendingRouting
    ? pendingRouting
    : pendingTrackRouting ?? serverRouting ?? { sends: track.sends ?? [], outputTargetId: track.outputTargetId })

  const normalizedRouting = normalizeTrackRouting(track, routingSource, tracks)
  track.sends = normalizedRouting.sends
  track.outputTargetId = normalizedRouting.outputTargetId
}

export function buildServerTimelineIndex<TTrackId extends string>(data: TimelineViewLike<TTrackId>): ServerTimelineIndex<TTrackId> {
  const trackIds = new Set<TTrackId>()
  const trackRowsById = new Map<TTrackId, TimelineViewTrackLike<TTrackId>>()
  const clipIds = new Set<string>()
  const clipRowsById = new Map<string, { trackId: TTrackId; startSec: number; duration: number; color?: string; leftPadSec: number; bufferOffsetSec: number; audioWarp?: Clip['audioWarp']; gain?: number; fades?: ClipFades; midiOffsetBeats: number }>()
  const trackLocksById = new Map<TTrackId, string | null>()

  for (const track of data.tracks) {
    const trackId = track._id
    trackIds.add(trackId)
    trackRowsById.set(trackId, track)
    trackLocksById.set(trackId, track.lockedBy ?? null)
  }

  for (const clip of data.clips) {
    const clipId = String(clip._id)
    clipIds.add(clipId)
    clipRowsById.set(clipId, {
      trackId: clip.trackId,
      startSec: clip.startSec,
      duration: clip.duration,
      color: clip.color,
      leftPadSec: clip.leftPadSec ?? 0,
      bufferOffsetSec: clip.bufferOffsetSec ?? 0,
      audioWarp: normalizeAudioWarp(clip.audioWarp),
      gain: clip.gain,
      fades: clip.fades ? normalizeClipFades(clip.fades, clip.duration) : undefined,
      midiOffsetBeats: clip.midiOffsetBeats ?? 0,
    })
  }

  return {
    trackIds,
    trackRowsById,
    clipIds,
    clipRowsById,
    trackLocksById,
  }
}

export function isTrackEntryReflected<TTrackId extends string>(
  entry: PendingTrackEntry<TTrackId>,
  serverTrack: TimelineViewTrackLike<TTrackId>,
): boolean {
  if (entry.index !== serverTrack.index) return false

  if (normalizeTrackKind(serverTrack.kind) !== normalizeTrackKind(entry.track.kind)) return false

  if (normalizeTrackChannelRole(serverTrack.channelRole) !== normalizeTrackChannelRole(entry.track.channelRole)) return false

  if (!optionalIdEqual(entry.track.groupId, serverTrack.groupId)) return false

  if (entry.track.collapsed !== serverTrack.collapsed) return false

  if (entry.track.color !== serverTrack.color) return false

  if (!optionalIdEqual(entry.track.outputTargetId, serverTrack.outputTargetId)) return false

  if (!trackSendsEqual(entry.track.sends, serverTrack.sends)) return false

  return true
}

export function isClipPatchReflected<TTrackId extends string>(
  patch: ClipTimelinePatch<TTrackId>,
  serverClip: ServerTimelineIndex<TTrackId>['clipRowsById'] extends Map<string, infer TValue> ? TValue : never,
): boolean {
  if (patch.color !== undefined && patch.color !== serverClip.color) return false

  if (patch.trackId !== undefined && patch.trackId !== serverClip.trackId) return false

  if (patch.startSec !== undefined && !nearlyEqual(patch.startSec, serverClip.startSec)) return false

  if (patch.duration !== undefined && !nearlyEqual(patch.duration, serverClip.duration)) return false

  if (patch.leftPadSec !== undefined && !nearlyEqual(patch.leftPadSec, serverClip.leftPadSec)) return false

  if (patch.bufferOffsetSec !== undefined && !nearlyEqual(patch.bufferOffsetSec, serverClip.bufferOffsetSec)) return false

  if (patch.audioWarp !== undefined && !audioWarpEqual(normalizeAudioWarp(patch.audioWarp), serverClip.audioWarp)) return false

  if (patch.gain !== undefined && !nearlyEqual(patch.gain, serverClip.gain)) return false

  if (patch.fades !== undefined && !clipFadesEqual(patch.fades, serverClip.fades, serverClip.duration)) return false

  if (patch.midiOffsetBeats !== undefined && !nearlyEqual(patch.midiOffsetBeats, serverClip.midiOffsetBeats)) return false

  return true
}

// Exhaustive against the persisted Clip shape: a newly added domain field must
// choose its normalization here rather than silently disappearing from full echoes.
export const normalizedPersistedClip = (clip: Partial<Omit<Clip, 'sourceKind'>> & { duration: number; sourceKind?: string }) => ({
  historyRef: clip.historyRef ?? clip.id,
  name: clip.name ?? 'Clip',
  color: clip.color ?? getDefaultClipColor({ sourceKind: sanitizeAudioSourceKind(clip.sourceKind), midi: clip.midi }),
  startSec: clip.startSec,
  duration: clip.duration,
  sourceAssetKey: clip.sourceAssetKey,
  sourceKind: sanitizeAudioSourceKind(clip.sourceKind),
  sourceDurationSec: clip.sourceDurationSec,
  sourceSampleRate: clip.sourceSampleRate,
  sourceChannelCount: clip.sourceChannelCount,
  sampleUrl: clip.sampleUrl,
  leftPadSec: clip.leftPadSec ?? 0,
  bufferOffsetSec: clip.bufferOffsetSec ?? 0,
  midiOffsetBeats: clip.midiOffsetBeats ?? 0,
  audioWarp: normalizeAudioWarp(clip.audioWarp),
  gain: clip.gain ?? 1,
  fades: normalizeClipFades(clip.fades, clip.duration),
  midi: clip.midi ? normalizeLegacyMidiClip(clip.midi) : undefined,
}) satisfies Record<keyof Omit<Clip, 'id' | 'mediaStatus' | 'waveformAssetKey'>, Clip[keyof Clip]>

export function resolveTimelineTracks(options: ResolveTimelineTracksOptions): RuntimeTrack[] {
  const projectedTracks: RuntimeTrack[] = []
  const projectedTrackIds = new Set<Track['id']>()
  const localSnapshot = options.server.localSnapshot

  const serverTracks = localSnapshot
    ? localSnapshot.tracks.map((track) => ({
        ...track,
        _id: track.id,
        lockedBy: null,
      }))
    : options.server.data?.tracks ?? []

  const serverClips = localSnapshot
    ? localSnapshot.clips.map((clip) => ({
        ...clip,
        _id: clip.id,
      }))
    : options.server.data?.clips ?? []

  const projectedTrackOrderById = new Map<Track['id'], number>()

  for (let index = 0; index < serverTracks.length; index++) {
    const trackRow = serverTracks[index]
    const trackId = trackRow._id

    if (options.client.tracks.removedIds.has(trackId)) continue

    const localTrackRow = localSnapshot ? localSnapshot.tracks[index] : undefined
    const historyRef = options.client.tracks.historyRefsById.get(trackId) ?? localTrackRow?.historyRef ?? trackRow.historyRef ?? trackId
    const serverVolume = options.server.trackState?.serverVolumes.get(trackId)
    const pendingTrack = options.client.tracks.pendingEntriesById.get(trackId)
    const pendingTrackValue = pendingTrack?.track
    projectedTrackOrderById.set(trackId, pendingTrack?.index ?? index)

    projectedTracks.push({
      id: trackId,
      historyRef,
      name: resolveTrackName({
        historyRef,
        explicitName: trackRow.name ?? localTrackRow?.name,
        fallbackIndex: index + 1,
        namesByHistoryRef: options.client.tracks.namesByHistoryRef,
      }),
      volume: serverVolume ?? localTrackRow?.volume ?? 0.8,
      pan: trackRow.pan ?? localTrackRow?.pan ?? 0,
      clips: [],
      muted: trackRow.muted ?? false,
      soloed: trackRow.soloed ?? false,
      lockedBy: trackRow.lockedBy ?? null,
      kind: normalizeTrackKind(trackRow.kind) ?? 'audio',
      channelRole: normalizeTrackChannelRole(trackRow.channelRole),
      groupId: pendingTrackValue ? pendingTrackValue.groupId : localTrackRow?.groupId ?? trackRow.groupId,
      collapsed: pendingTrackValue ? pendingTrackValue.collapsed : trackRow.collapsed ?? localTrackRow?.collapsed,
      color: pendingTrackValue ? pendingTrackValue.color : trackRow.color ?? localTrackRow?.color,
      sends: pendingTrackValue?.sends ?? localTrackRow?.sends ?? trackRow.sends ?? [],
      outputTargetId: pendingTrackValue ? pendingTrackValue.outputTargetId : localTrackRow?.outputTargetId ?? trackRow.outputTargetId,
    })
    projectedTrackIds.add(trackId)
  }

  projectedTracks.sort((left, right) => {
    const leftIndex = projectedTrackOrderById.get(left.id) ?? 0
    const rightIndex = projectedTrackOrderById.get(right.id) ?? 0

    return leftIndex - rightIndex
  })

  const pendingTrackEntries = Array.from(options.client.tracks.pendingEntriesById.values())
    .filter((entry) => !options.client.tracks.removedIds.has(entry.track.id))
    .sort((left, right) => left.index - right.index)

  for (const entry of pendingTrackEntries) {
    if (projectedTrackIds.has(entry.track.id)) continue
    const insertIndex = Math.max(0, Math.min(projectedTracks.length, entry.index))
    const clonedTrack = cloneTimelineTrack(entry.track)
    const historyRef = clonedTrack.historyRef ?? clonedTrack.id
    clonedTrack.historyRef = historyRef
    clonedTrack.name = resolveTrackName({
      historyRef,
      explicitName: clonedTrack.name,
      fallbackIndex: insertIndex + 1,
      namesByHistoryRef: options.client.tracks.namesByHistoryRef,
    })
    projectedTracks.splice(insertIndex, 0, clonedTrack)
    projectedTrackIds.add(clonedTrack.id)
  }

  const trackIndex = createTimelineTrackIndex(projectedTracks)
  const trackById = trackIndex.trackById
  const clipById = trackIndex.clipById
  const clipTrackIdById = trackIndex.clipTrackIdById

  for (const clipRow of serverClips) {
    const trackId = clipRow.trackId
    const track = trackById.get(trackId)
    const clipId = String(clipRow._id)

    if (!track || options.client.clips.removedIds.has(clipId)) continue
    const sourceKind = normalizeSourceKind(clipRow.sourceKind)
    const midi = normalizeMidi(clipRow.midi)

    const clip: RuntimeClip = {
      id: clipId,
      historyRef: options.client.clips.historyRefsById.get(clipId) ?? clipId,
      name: clipRow.name ?? 'Clip',
      buffer: options.buffers.getBuffer(clipId) ?? null,
      mediaStatus: options.buffers.getMediaStatus(clipId),
      startSec: clipRow.startSec,
      duration: clipRow.duration,
      sourceAssetKey: clipRow.sourceAssetKey,
      waveformAssetKey: getWaveformAssetKey(options.projectId, clipRow.sourceAssetKey),
      sourceKind,
      sourceDurationSec: clipRow.sourceDurationSec,
      sourceSampleRate: clipRow.sourceSampleRate,
      sourceChannelCount: clipRow.sourceChannelCount,
      leftPadSec: clipRow.leftPadSec ?? 0,
      bufferOffsetSec: clipRow.bufferOffsetSec ?? 0,
      audioWarp: normalizeAudioWarp(clipRow.audioWarp),
      gain: clipRow.gain,
      fades: clipRow.fades ? normalizeClipFades(clipRow.fades, clipRow.duration) : undefined,
      color: clipRow.color ?? getDefaultClipColor({ sourceKind, midi }),
      sampleUrl: clipRow.sampleUrl,
      midi,
      midiOffsetBeats: clipRow.midiOffsetBeats ?? 0,
    }

    pushClipToTrack(track, clip)
    clipById.set(clip.id, clip)
    clipTrackIdById.set(clip.id, trackId)
  }

  for (const [clipId, pending] of options.client.clips.pendingCreatesById) {
    if (options.client.clips.removedIds.has(clipId)) continue
    const track = trackById.get(pending.trackId)

    if (!track) continue
    const clip = attachClipBuffer(cloneTimelineClip(pending.clip), options.projectId, options.buffers)
    const currentTrackId = clipTrackIdById.get(clipId)
    const currentTrack = currentTrackId ? trackById.get(currentTrackId) : undefined

    if (currentTrack && currentTrack !== track) {
      removeClipFromTrack(currentTrack, clipId)
    }

    if (currentTrack === track) {
      track.clips = track.clips.map((entry) => entry.id === clipId ? clip : entry)
    } else {
      pushClipToTrack(track, clip)
    }

    clipById.set(clipId, clip)
    clipTrackIdById.set(clipId, pending.trackId)
  }

  const applyClipEdits = (edits: Map<string, ClipTimelinePatch>) => {
    const replacementsByTrack = new Map<RuntimeTrack, Map<string, RuntimeClip>>()

    for (const [clipId, patch] of edits) {
      const currentTrackId = clipTrackIdById.get(clipId)
      const currentTrack = currentTrackId ? trackById.get(currentTrackId) : undefined
      const currentClip = clipById.get(clipId)

      if (!currentClip) continue
      const nextTrackId = patch.trackId ?? currentTrackId
      const nextTrack = nextTrackId ? trackById.get(nextTrackId) : undefined

      if (!nextTrack || !currentTrackId || !currentTrack) continue
      const resolvedNextTrackId = nextTrack.id
      const nextClip = attachClipBuffer(applyClipPatch(currentClip, patch), options.projectId, options.buffers)

      if (resolvedNextTrackId !== currentTrackId) {
        removeClipFromTrack(currentTrack, clipId)
        pushClipToTrack(nextTrack, nextClip)
        clipTrackIdById.set(clipId, resolvedNextTrackId)
      } else {
        const replacements = replacementsByTrack.get(currentTrack) ?? new Map<string, RuntimeClip>()
        replacements.set(clipId, nextClip)
        replacementsByTrack.set(currentTrack, replacements)
      }

      clipById.set(clipId, nextClip)
    }

    for (const [track, replacements] of replacementsByTrack) {
      track.clips = track.clips.map((clip) => replacements.get(clip.id) ?? clip)
    }
  }

  applyClipEdits(options.client.clips.committedEditsById)
  applyClipEdits(options.client.clips.draftEditsById)

  for (const [trackId, clips] of options.client.clips.previewByTrackId) {
    const track = trackById.get(trackId)

    if (!track) continue

    for (const clip of clips) {
      pushClipToTrack(track, attachClipBuffer(cloneTimelineClip(clip), options.projectId, options.buffers))
    }
  }

  for (const track of projectedTracks) {
    if (options.client.tracks.pendingLocksById.has(track.id)) {
      track.lockedBy = options.client.tracks.pendingLocksById.get(track.id) ?? null
    }

    applyTrackMix(track, options, projectedTracks)
    track.clips = track.clips
      .filter((clip) => !options.client.clips.removedIds.has(clip.id))
      .map((clip) => attachClipBuffer(clip, options.projectId, options.buffers))
    sortTrackClips(track)
  }

  return projectTrackFreezes(projectedTracks, localSnapshot ? localSnapshot.freezes ?? [] : convexTrackFreezes(options.server.data?.trackFreezes ?? []))
}

// A fresh resolve rebuilds every track and clip. Keeping the previous object for an unchanged one keeps the clip lanes,
// waveforms and sidebar rows keyed on it mounted when another track changes.
export const reuseResolvedTracks = (previous: RuntimeTrack[], next: RuntimeTrack[]): RuntimeTrack[] => {
  const previousById = new Map(previous.map((track) => [track.id, track]))

  return reuseEqualByKey(previous, next.map((track) => {
    const before = previousById.get(track.id)

    return before ? { ...track, clips: reuseEqualByKey(before.clips, track.clips, (clip) => clip.id) } : track
  }), (track) => track.id)
}
