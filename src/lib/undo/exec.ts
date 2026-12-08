import { buildLocalClip } from '~/lib/clip-create'
import { isProjectControlError, isProjectControlRevisionConflict, type ProjectControlClient } from '~/lib/project-control-client'
import type { ControlActionV1, ControlCommitRequestV1 } from '@daw-browser/control'
import { commitMidiEditorOperations, flushMidiProjectWrites, type MidiEditorOperation } from '~/lib/midi/editor-persistence'
import type { MidiEditorNote } from '~/lib/midi-editor-grid'
import type { OptimisticGrantScope } from '~/lib/optimistic-grant-scope'
import type { convexApi, convexClient } from '~/lib/convex'
import type { LocalMixPatch } from '~/lib/timeline-storage'
import {
  AUDIO_EFFECT_KINDS,
  assert,
  assertDefined,
  isJsonObject,
  isJsonString,
  isLocalId,
  trackCreationCollapsed,
  type AutomationEnvelope,
} from '@daw-browser/shared'
import { createTimelineTrackIndex } from '@daw-browser/timeline-core/track-index'
import { normalizeTrackRouting } from '@daw-browser/timeline-core/track-routing'
import { createLocalTrack } from '~/lib/tracks'
import { isTrackRoutingEqual, readSoleSendChange, type SendChange } from '~/lib/track-routing-state'
import type { Track, TrackRouting } from '@daw-browser/timeline-core/types'
import {
  applyTrackClipCreateEntry,
  applyTrackDeleteEntry,
  applyTrackGroupEntry,
  applyTrackUngroupEntry,
} from './track-entry-executors'
import { planStructuralOps, planStructuralTransition, structuralOpsOfKind } from './project-track-structure'
import { applyAtomicClipSection } from './section-atomic'
import { flushSharedOutboxOperation } from '~/lib/shared-outbox'
import { readQueuedClipDeletionRecoveryIds } from '~/lib/shared-outbox-history'
import { applyLocatorEntry } from './locator-entry'
import { applyTempoEntry } from './tempo-entry'
import type { ProjectTempoChange } from '~/lib/timeline-repository/types'
import { applyNameEntry } from './name-entry'
import { clampFades, rebasedInFlight, retempoForReplay } from './tempo-replay'
import { applyMidiMappingEntry } from './midi-mapping-entry'
import { applyTrackBounceCloudEntry, applyTrackFlattenCloudEntry, applyTrackFlattenEntry } from './track-flatten-entry'
import { applyTrackFreezeEntry } from './track-freeze-entry'
import { applyDeviceDeleteEntry } from './device-delete-entry'
import { buildHistoryRefIndex, resolveClipId, resolveRemovedTrackId, resolveStoredTrackId, resolveTrackId, resolveTrackRoutingSnapshot } from './refs'
import type { EffectParamsByEffect, EffectType, HistoryEntry, MidiNoteHistoryChange, ReplayOutcome } from './types'
import type { LiveProcessorEditIdentity } from '~/lib/live-processor-control'
import {
  isLocalHistoryProject,
  persistHistoryEffectParams,
  persistHistoryAutomationEnvelope,
  persistHistoryClipAudioWarpOrThrow,
  persistHistoryClipFadesOrThrow,
  persistHistoryClipColorOrThrow,
  persistHistoryClipMovesOrThrow,
  persistHistoryClipTimingOrThrow,
  createHistoryClip,
  createHistoryTrack,
  persistHistoryTrackColor,
  persistHistoryColorBatch,
  persistHistoryTrackReorder,
  removeHistoryClipIdsOrThrow,
  removeHistoryTrackOrThrow,
  syncHistoryClipCreateEntryIds,
} from './history-persistence'
import {
  persistHistoryTrackMix,
  persistHistoryTrackPan,
  persistHistoryTrackRouting,
  persistHistoryTrackVolume,
} from './track-mix-history-persistence'

export type Deps = {
  convexClient: typeof convexClient
  convexApi: typeof convexApi
  getTracks: () => Track[]
  getHistoryEntries: () => HistoryEntry[]
  projectId: string
  userId: string
  // The project tempo now. A stamped entry is converted to it before it replays; `basisTempoBpm` is then the tempo its seconds are at.
  getBpm?: () => number
  basisTempoBpm?: number
  persistLocalMix: (projectId: string, trackId: Track['id'], patch: LocalMixPatch) => void
  isCurrentScope?: () => boolean
  replayInstanceEffectParams?: <Effect extends EffectType>(payload: {
    targetId: string
    effect: Effect
    instanceId: string
    params: EffectParamsByEffect[Effect]
  }) => boolean
  reserveInstanceEffectEdit?: <Effect extends EffectType>(payload: {
    targetId: string
    effect: Effect
    instanceId?: string
    params: EffectParamsByEffect[Effect]
  }) => LiveProcessorEditIdentity | undefined
  releaseInstanceEffectEdit?: (edit: LiveProcessorEditIdentity) => void
  ensureClipBuffer?: (clipId: string, sampleUrl?: string) => Promise<void>
  grantTrackWrite: (trackId: Track['id'], scope?: OptimisticGrantScope | null) => void
  grantClipWrite: (clipId: string, scope?: OptimisticGrantScope | null) => void
  persistHistory?: () => void
  // Rechecked before each section child: a recording take can start between the replay's awaits.
  refuseStep?: (entry: HistoryEntry) => string | undefined
  controlClient?: ProjectControlClient
  actions: {
    insertLocalTrack: (track: Track, index: number) => void
    removeLocalTrack: (trackId: Track['id']) => void
    insertLocalClip: (trackId: Track['id'], clip: Track['clips'][number]) => void
    replaceLocalClip: (trackId: Track['id'], clip: Track['clips'][number]) => void
    removeLocalClips: (clipIds: Iterable<string>) => void
    commitClipMoves: (moves: Array<{ clipId: string; trackId: Track['id']; startSec: number }>) => void
    commitClipTiming: (clipId: string, patch: Omit<Extract<HistoryEntry, { type: 'clip-timing' }>['data']['to'], 'audioWarp'>) => void
    commitClipAudioWarp: (clipId: string, audioWarp: Track['clips'][number]['audioWarp']) => void
    commitClipFades: (clipId: string, fades: NonNullable<Track['clips'][number]['fades']>) => void
    commitClipMidi: (clipId: string, midi: NonNullable<Track['clips'][number]['midi']>) => void
    rescheduleChangedClips: (clipIds: string[]) => void
    pauseTimelineFollow?: () => void
    refreshLocalTimeline?: () => Promise<void>
    cancelTrackVolumeWrite: (trackId: Track['id']) => void
    cancelTrackPanWrite?: (trackId: Track['id']) => void
    cancelTrackRoutingWrite: (trackId: Track['id'], sendTargetId?: Track['id']) => void
    cancelTrackMixWrite: (trackId: Track['id']) => void
    applyTrackVolume: (trackId: Track['id'], volume: number, scope?: 'local' | 'shared') => void
    applyTrackPan?: (trackId: Track['id'], pan: number, scope?: 'local' | 'shared') => void
    applyTrackMixState: (trackId: Track['id'], patch: { muted?: boolean; soloed?: boolean }, scope?: 'local' | 'shared') => void
    applyTrackRouting: (trackId: Track['id'], routing: TrackRouting) => void
    applyTrackSend?: (trackId: Track['id'], send: SendChange) => void
    applyTrackPatch: (trackId: Track['id'], patch: Partial<Pick<Track, 'groupId' | 'outputTargetId' | 'color'>> & { index?: number }) => void
    applyAutomationEnvelope: (envelope: AutomationEnvelope | undefined, targetKey: string) => void
    // Brings the views, the playhead and the engines up to a project tempo change the repository has already stored.
    applyProjectTempo?: (change: ProjectTempoChange) => Promise<void> | void
  }
}

type HistoryDirection = 'undo' | 'redo'

type HistoryEntryOf<Type extends HistoryEntry['type']> = Extract<HistoryEntry, { type: Type }>

type HistoryEntryDefinition<Type extends HistoryEntry['type']> = {
  // Returning nothing means everything the entry holds was written.
  apply: (entry: HistoryEntryOf<Type>, deps: Deps, direction: HistoryDirection) => Promise<ReplayOutcome | void>
}

type HistoryEntryDefinitions = { [Type in HistoryEntry['type']]: HistoryEntryDefinition<Type> }

function pickDirectionalValue<T>(direction: HistoryDirection, from: T, to: T) {
  return direction === 'undo' ? from : to
}

function buildRefIndex(deps: Deps) {
  return buildHistoryRefIndex(deps.getHistoryEntries(), deps.getTracks())
}

function requireResolved<T>(value: T | null | undefined, message: string): T {
  return assertDefined(value, message)
}

async function applyTrackVolumeEntry(entry: Extract<HistoryEntry, { type: 'track-volume' }>, deps: Deps, direction: HistoryDirection) {
  const index = buildRefIndex(deps)
  const trackId = requireResolved(resolveTrackId(index, entry.data.trackRef), 'Track not found for track-volume history entry')
  const volume = pickDirectionalValue(direction, entry.data.from, entry.data.to)
  deps.actions.cancelTrackVolumeWrite(trackId)
  await persistHistoryTrackVolume(deps, trackId, volume, entry.data.scope)
  deps.actions.applyTrackVolume(trackId, volume, entry.data.scope)
}

async function applyTrackPanEntry(entry: Extract<HistoryEntry, { type: 'track-pan' }>, deps: Deps, direction: HistoryDirection) {
  const index = buildRefIndex(deps)
  const trackId = requireResolved(resolveTrackId(index, entry.data.trackRef), 'Track not found for track-pan history entry')
  const pan = pickDirectionalValue(direction, entry.data.from, entry.data.to)
  deps.actions.cancelTrackPanWrite?.(trackId)
  await persistHistoryTrackPan(deps, trackId, pan, entry.data.scope)
  deps.actions.applyTrackPan?.(trackId, pan, entry.data.scope)
  deps.actions.cancelTrackPanWrite?.(trackId)
}

async function applyTrackBooleanEntry(
  entry: Extract<HistoryEntry, { type: 'track-mute' | 'track-solo' }>,
  deps: Deps,
  direction: HistoryDirection,
) {
  const index = buildRefIndex(deps)
  const trackId = requireResolved(resolveTrackId(index, entry.data.trackRef), `Track not found for ${entry.type} history entry`)
  const value = pickDirectionalValue(direction, entry.data.from, entry.data.to)
  const patch = entry.type === 'track-mute' ? { muted: value } : { soloed: value }
  deps.actions.cancelTrackMixWrite(trackId)
  await persistHistoryTrackMix(deps, trackId, patch, entry.data.scope)
  deps.actions.applyTrackMixState(trackId, patch, entry.data.scope)
}

async function applyTrackRoutingEntry(entry: Extract<HistoryEntry, { type: 'track-routing' }>, deps: Deps, direction: HistoryDirection) {
  const index = buildRefIndex(deps)
  const [patch] = structuralOpsOfKind(planStructuralOps(entry, direction), 'patch-track')
  const trackId = requireResolved(resolveTrackId(index, patch?.trackRef), 'Track not found for track-routing history entry')
  const tracks = deps.getTracks()
  const track = requireResolved(tracks.find((entryValue) => entryValue.id === trackId), 'Track not found for track-routing history entry')
  const routing = resolveTrackRoutingSnapshot(index, { sends: patch?.sends ?? [], outputTargetRef: patch?.outputTargetRef })
  const normalizedRouting = normalizeTrackRouting(track, routing, tracks)
  const replaced = normalizeTrackRouting(track, resolveTrackRoutingSnapshot(index, pickDirectionalValue(direction, entry.data.to, entry.data.from)), tracks)

  const cloud = !isLocalId('project', deps.projectId)

  // On a cloud project nothing is left to undo when both sides normalize equal, such as after the send's return track
  // was deleted; writing the routing then would only overwrite a collaborator's change.
  if (cloud && isTrackRoutingEqual(replaced, normalizedRouting)) return

  // A cloud entry that moved one send touches only that send, so a collaborator's change to the others survives.
  const sendChange = cloud ? readSoleSendChange(replaced, normalizedRouting) : undefined
  deps.actions.cancelTrackRoutingWrite(trackId, sendChange?.targetId)
  await persistHistoryTrackRouting(deps, trackId, normalizedRouting, sendChange)

  if (sendChange) deps.actions.applyTrackSend?.(trackId, sendChange)
  else deps.actions.applyTrackRouting(trackId, normalizedRouting)
}

async function applyTrackColorEntry(entry: Extract<HistoryEntry, { type: 'track-color' }>, deps: Deps, direction: HistoryDirection) {
  const index = buildRefIndex(deps)
  const trackId = requireResolved(resolveTrackId(index, entry.data.trackRef), 'Track not found for track-color history entry')
  const color = pickDirectionalValue(direction, entry.data.from, entry.data.to)
  await persistHistoryTrackColor(deps, trackId, color)
  deps.actions.applyTrackPatch(trackId, { color })
}

async function applyTrackColorCascadeEntry(entry: Extract<HistoryEntry, { type: 'track-color-cascade' }>, deps: Deps, direction: HistoryDirection) {
  const index = buildRefIndex(deps)

  const tracks = entry.data.tracks.map((update) => ({
    trackId: requireResolved(resolveTrackId(index, update.trackRef), 'Track not found for track-color-cascade history entry'),
    color: pickDirectionalValue(direction, update.from, update.to),
  }))

  const clips = entry.data.clips.map((update) => ({
    clipId: requireResolved(resolveClipId(index, update.clipRef), 'Clip not found for track-color-cascade history entry'),
    color: requireResolved(pickDirectionalValue(direction, update.from, update.to), 'Missing clip color for track-color-cascade history entry'),
  }))

  await persistHistoryColorBatch(deps, { tracks, clips })
  const trackIndex = createTimelineTrackIndex(deps.getTracks())

  for (const update of tracks) {
    deps.actions.applyTrackPatch(update.trackId, { color: update.color })
  }

  for (const update of clips) {
    const entry = trackIndex.clipEntryById.get(update.clipId)

    if (entry) deps.actions.replaceLocalClip(entry.trackId, { ...entry.clip, color: update.color })
  }
}

async function applyTrackReorderEntry(entry: Extract<HistoryEntry, { type: 'track-reorder' }>, deps: Deps, direction: HistoryDirection) {
  const index = buildRefIndex(deps)
  const currentTracks = deps.getTracks()

  const patches = structuralOpsOfKind(planStructuralOps(entry, direction), 'patch-track').map((patch) => ({
    trackId: requireResolved(resolveTrackId(index, patch.trackRef), 'Track not found for track-reorder history entry'),
    index: patch.index,
    groupId: resolveTrackId(index, patch.groupRef) ?? null,
    outputTargetId: resolveTrackId(index, patch.outputTargetRef) ?? null,
  }))

  const patchById = new Map(patches.map((patch) => [patch.trackId, patch]))

  const updates = currentTracks.map((track, trackIndex) => {
    const patch = patchById.get(track.id)

    return {
      trackId: track.id,
      index: patch?.index ?? trackIndex,
      groupId: patch ? patch.groupId : track.groupId ?? null,
      outputTargetId: patch ? patch.outputTargetId : track.outputTargetId ?? null,
    }
  })

  await persistHistoryTrackReorder(deps, updates)

  for (const patch of patches) {
    deps.actions.applyTrackPatch(patch.trackId, {
      index: patch.index,
      groupId: patch.groupId ?? undefined,
      outputTargetId: patch.outputTargetId ?? undefined,
    })
  }
}

type EffectParamsEntry = Extract<HistoryEntry, { type: 'effect-params' }>

function readEffectTrackId(entry: EffectParamsEntry, deps: Deps) {
  const index = buildRefIndex(deps)

  return requireResolved(resolveTrackId(index, entry.data.trackRef), `Track not found for ${entry.data.effect} history entry`)
}

function applyEffectParamsToEngine(entry: EffectParamsEntry, deps: Deps, targetId: string, direction: HistoryDirection) {
  if (deps.isCurrentScope && !deps.isCurrentScope()) return

  try {
    const replayParams = pickDirectionalValue(direction, entry.data.from, entry.data.to)

    if (entry.data.instanceId && deps.replayInstanceEffectParams?.({
      targetId,
      effect: entry.data.effect,
      instanceId: entry.data.instanceId,
      params: replayParams,
    })) return

    switch (entry.data.effect) {
      case 'master-eq':
      case 'master-reverb':
      case 'master-compressor':
      case 'master-saturator':
      case 'master-delay':
      case 'master-spectral':
      case 'eq':
      case 'reverb':
      case 'compressor':
      case 'saturator':
      case 'delay':
      case 'spectral': {
        const instanceId = entry.data.instanceId

        if (!instanceId) throw new Error(`Missing effect instance ID for ${entry.data.effect} history entry.`)
        const params = pickDirectionalValue(direction, entry.data.from, entry.data.to)

        if (!deps.replayInstanceEffectParams?.({ targetId, effect: entry.data.effect, instanceId, params })) {
          throw new Error(`Unable to replay effect instance ${instanceId}.`)
        }

        return
      }
    }
  } catch {}
}

const MASTER_EFFECT_TYPES: ReadonlySet<EffectType> = new Set(
  AUDIO_EFFECT_KINDS.map((effect): EffectType => `master-${effect}`),
)

async function applyEffectParamsEntry(entry: EffectParamsEntry, deps: Deps, direction: HistoryDirection) {
  const targetId = MASTER_EFFECT_TYPES.has(entry.data.effect)
    ? 'master'
    : readEffectTrackId(entry, deps)

  // An instance edit takes its identity at initiation, before persistence
  // awaits; the post-success replay (or its projection echo) adopts it. If a
  // newer write lands on the member during the await, the reservation is
  // retired and the replay is ordered at arrival, after that write, so the
  // value the panel shows is the value native plays.
  const edit = !(deps.isCurrentScope && !deps.isCurrentScope())
    ? deps.reserveInstanceEffectEdit?.({
      targetId,
      effect: entry.data.effect,
      instanceId: entry.data.instanceId,
      params: pickDirectionalValue(direction, entry.data.from, entry.data.to),
    })
    : undefined

  try {
    await persistHistoryEffectParams(deps, entry, targetId, direction)
  } catch (error) {
    if (edit) deps.releaseInstanceEffectEdit?.(edit)
    throw error
  }

  applyEffectParamsToEngine(entry, deps, targetId, direction)
}

async function applyAutomationEnvelopeEntry(entry: Extract<HistoryEntry, { type: 'automation-envelope-change' }>, deps: Deps, direction: HistoryDirection) {
  await persistHistoryAutomationEnvelope(deps, entry, direction)
  const envelope = pickDirectionalValue(direction, entry.data.before, entry.data.after)
  const targetKey = envelope?.targetKey ?? entry.data.before?.targetKey ?? entry.data.after?.targetKey

  if (targetKey) deps.actions.applyAutomationEnvelope(envelope ?? undefined, targetKey)
}

async function applyClipTimingEntry(entry: Extract<HistoryEntry, { type: 'clip-timing' }>, deps: Deps, direction: HistoryDirection) {
  const index = buildRefIndex(deps)
  const clipId = requireResolved(resolveClipId(index, entry.data.clipRef), 'Clip not found for clip-timing history entry')
  const timing = clampFades(pickDirectionalValue(direction, entry.data.from, entry.data.to))
  await persistHistoryClipTimingOrThrow(deps, clipId, timing, 'Failed to apply clip timing during history replay')

  if (!rebasedInFlight(deps)) {
    deps.actions.commitClipTiming(clipId, timing)

    if (timing.audioWarp) deps.actions.commitClipAudioWarp(clipId, timing.audioWarp)
  }

  deps.actions.rescheduleChangedClips([clipId])
}

async function applyClipAudioWarpEntry(entry: Extract<HistoryEntry, { type: 'clip-audio-warp' }>, deps: Deps, direction: HistoryDirection) {
  const index = buildRefIndex(deps)
  const clipId = requireResolved(resolveClipId(index, entry.data.clipRef), 'Clip not found for clip-audio-warp history entry')
  const snapshot = pickDirectionalValue(direction, entry.data.from, entry.data.to)
  await persistHistoryClipAudioWarpOrThrow(deps, clipId, snapshot.audioWarp, 'Failed to apply clip warp during history replay')
  deps.actions.commitClipAudioWarp(clipId, snapshot.audioWarp)
  deps.actions.rescheduleChangedClips([clipId])
}

async function applyClipFadesEntry(entry: Extract<HistoryEntry, { type: 'clip-fades' }>, deps: Deps, direction: HistoryDirection) {
  const index = buildRefIndex(deps)
  const clipId = requireResolved(resolveClipId(index, entry.data.clipRef), 'Clip not found for clip-fades history entry')
  const fades = pickDirectionalValue(direction, entry.data.from, entry.data.to)
  await persistHistoryClipFadesOrThrow(deps, clipId, fades, 'Failed to apply clip fades during history replay')
  deps.actions.commitClipFades(clipId, fades)
  deps.actions.rescheduleChangedClips([clipId])
}

// Only the fields the edit changed are written, so a collaborator's edits to other fields survive.
function changedMidiNoteFields(current: MidiEditorNote, target: MidiEditorNote) {
  const changes: Partial<Pick<MidiEditorNote, 'beat' | 'length' | 'pitch' | 'velocity' | 'channel'>> = {}

  if (current.beat !== target.beat) changes.beat = target.beat

  if (current.length !== target.length) changes.length = target.length

  if (current.pitch !== target.pitch) changes.pitch = target.pitch

  if (current.velocity !== target.velocity) changes.velocity = target.velocity

  if (current.channel !== target.channel) changes.channel = target.channel

  return changes
}

function midiNoteReplayOperation(change: MidiNoteHistoryChange, direction: HistoryDirection): MidiEditorOperation {
  const target = pickDirectionalValue(direction, change.before, change.after)
  const current = pickDirectionalValue(direction, change.after, change.before)

  if (!target) return { kind: 'delete', id: change.id }

  if (!current) return { kind: 'insert', note: target }

  return { kind: 'update', id: change.id, changes: changedMidiNoteFields(current, target) }
}

async function applyClipMidiNotesEntry(entry: Extract<HistoryEntry, { type: 'clip-midi-notes' }>, deps: Deps, direction: HistoryDirection) {
  const index = buildRefIndex(deps)
  const clipId = requireResolved(resolveClipId(index, entry.data.clipRef), 'Clip not found for clip-midi-notes history entry')
  // Pending editor writes must land first, or they would re-apply on top of this replay.
  await flushMidiProjectWrites(deps.projectId)

  const midi = await commitMidiEditorOperations({
    projectId: deps.projectId,
    clipId,
    operations: entry.data.changes.map((change) => midiNoteReplayOperation(change, direction)),
  })

  deps.actions.commitClipMidi(clipId, midi)
}

async function applyClipColorEntry(entry: Extract<HistoryEntry, { type: 'clip-color' }>, deps: Deps, direction: HistoryDirection) {
  const index = buildRefIndex(deps)
  const clipId = requireResolved(resolveClipId(index, entry.data.clipRef), 'Clip not found for clip-color history entry')
  const color = pickDirectionalValue(direction, entry.data.from, entry.data.to)
  await persistHistoryClipColorOrThrow(deps, clipId, color, 'Failed to apply clip color during history replay')
  const track = deps.getTracks().find((track) => track.clips.some((clip) => clip.id === clipId))
  const clip = track?.clips.find((clip) => clip.id === clipId)

  if (track && clip && color) deps.actions.replaceLocalClip(track.id, { ...clip, color })
}

async function recreateDeletedClips(entry: Extract<HistoryEntry, { type: 'clip-delete' }>, deps: Deps) {
  const grantScope = { projectId: deps.projectId, userId: deps.userId }
  const index = buildRefIndex(deps)
  const sourceItems = entry.data.items ?? []

  if (sourceItems.length === 0) return

  const items = sourceItems.map(({ trackRef, clip }) => {
    const trackId = requireResolved(resolveTrackId(index, trackRef), 'Track not found for clip-delete history entry')

    return {
      trackId,
      clip,
    }
  })

  if (!isLocalHistoryProject(deps)) {
    const persistedRecoveryIdsByOperation = new Map<string, Map<string, string>>()

    for (const item of items) {
      const { recoveryId, recoveryOperationId, recoverySourceClipId } = item.clip

      if (recoveryId || !recoveryOperationId || !recoverySourceClipId) continue
      let recoveryIds = persistedRecoveryIdsByOperation.get(recoveryOperationId)

      if (!recoveryIds) {
        recoveryIds = readQueuedClipDeletionRecoveryIds(deps.projectId, deps.userId, recoveryOperationId)
        persistedRecoveryIdsByOperation.set(recoveryOperationId, recoveryIds)
      }

      const persistedRecoveryId = recoveryIds.get(recoverySourceClipId)

      if (persistedRecoveryId) item.clip.recoveryId = persistedRecoveryId
    }

    const pendingOperationIds = new Set(
      items.flatMap((item) => item.clip.recoveryId || !item.clip.recoveryOperationId ? [] : [item.clip.recoveryOperationId]),
    )

    for (const operationId of pendingOperationIds) {
      const flushed = await flushSharedOutboxOperation(deps.projectId, deps.userId, operationId)

      if (flushed.status !== 'applied') {
        throw new Error('Cloud clip deletion recovery is still pending.')
      }

      const recoveryIds = readQueuedClipDeletionRecoveryIds(deps.projectId, deps.userId, operationId)

      if (isJsonObject(flushed.result) && Array.isArray(flushed.result.recoveries)) {
        for (const recovery of flushed.result.recoveries) {
          if (
            isJsonObject(recovery)
            && isJsonString(recovery.sourceClipId)
            && isJsonString(recovery.recoveryId)
          ) recoveryIds.set(recovery.sourceClipId, recovery.recoveryId)
        }
      }

      for (const item of items) {
        if (item.clip.recoveryOperationId !== operationId || !item.clip.recoverySourceClipId) continue
        const recoveryId = recoveryIds.get(item.clip.recoverySourceClipId)

        if (!recoveryId) throw new Error('Cloud clip deletion recovery is still pending.')
        item.clip.recoveryId = recoveryId
      }
    }
  }

  const recreatedClipIdsByRef = new Map((entry.data.recreatedClips ?? []).map((item) => [item.clipRef, item.clipId]))
  const pendingItems = items.filter((item) => !recreatedClipIdsByRef.has(item.clip.clipRef))

  if (pendingItems.length > 0) {
    if (isLocalHistoryProject(deps)) {
      for (const item of pendingItems) {
        const clipId = assertDefined(
          await createHistoryClip(deps, item.trackId, item.clip),
          'Failed to recreate clip',
        )

        recreatedClipIdsByRef.set(item.clip.clipRef, clipId)
      }
    } else {
      for (const item of pendingItems) {
        if (!item.clip.recoveryId) {
          if (!entry.data.legacyRecreate) {
            throw new Error('Cloud clip deletion history is missing its recovery descriptor.')
          }

          const clipId = assertDefined(
            await createHistoryClip(deps, item.trackId, item.clip),
            'Failed to recreate legacy cloud clip',
          )

          recreatedClipIdsByRef.set(item.clip.clipRef, clipId)
          continue
        }

        const result = await deps.convexClient.mutation(deps.convexApi.clips.restoreDeleted, {
          recoveryId: item.clip.recoveryId,
        })

        if (
          (result.status !== 'applied' && result.status !== 'noop')
          || !isJsonString(result.clipId)
        ) {
          throw new Error('Failed to restore deleted cloud clip.')
        }

        recreatedClipIdsByRef.set(item.clip.clipRef, result.clipId)
      }
    }
  }

  const perTrackAdds = new Map<Track['id'], Track['clips']>()

  for (const item of items) {
    const clipId = requireResolved(recreatedClipIdsByRef.get(item.clip.clipRef), 'Missing recreated clip id')
    deps.grantClipWrite(clipId, grantScope)

    if (item.clip.sampleUrl) {
      await deps.ensureClipBuffer?.(clipId, item.clip.sampleUrl)
    }

    const adds = perTrackAdds.get(item.trackId) ?? []
    adds.push(buildLocalClip({ id: clipId, clip: item.clip }))
    perTrackAdds.set(item.trackId, adds)
  }

  for (const [trackId, adds] of perTrackAdds) {
    for (const clip of adds) {
      deps.actions.insertLocalClip(trackId, clip)
    }
  }

  const recreatedClipIds = Array.from(recreatedClipIdsByRef.values())

  if (recreatedClipIds.length > 0) {
    deps.actions.rescheduleChangedClips(recreatedClipIds)
  }

  entry.data.recreatedClips = Array.from(recreatedClipIdsByRef.entries()).map(([clipRef, clipId]) => ({ clipRef, clipId }))
  syncHistoryClipCreateEntryIds(deps.getHistoryEntries(), recreatedClipIdsByRef)
}

async function applyControlRangeDeleteEntry(
  entry: Extract<HistoryEntry, { type: 'control-range-delete' }>,
  deps: Deps,
  direction: HistoryDirection,
) {
  const control = requireResolved(deps.controlClient, 'Control client is unavailable for range deletion history.')
  await flushMidiProjectWrites(deps.projectId)

  if (direction === 'undo') {
    if (entry.data.restoreOperationId === undefined || entry.data.restoreExpectedRevision === undefined) {
      const snapshot = await control.snapshotV2()
      entry.data.restoreOperationId = crypto.randomUUID()
      entry.data.restoreExpectedRevision = snapshot.project.revision
      deps.persistHistory?.()
    }

    const restoreRequest = (): ControlCommitRequestV1 => ({
      version: 'v1',
      projectId: deps.projectId,
      expectedRevision: entry.data.restoreExpectedRevision,
      idempotencyKey: entry.data.restoreOperationId!,
      actions: [{ kind: 'recovery.restore', recovery: { id: entry.data.recoveryId } }],
    })

    let restored

    try {
      restored = await control.commitV1(restoreRequest())
    } catch (error) {
      if (isProjectControlRevisionConflict(error)) {
        entry.data.restoreOperationId = undefined
        entry.data.restoreExpectedRevision = undefined
        const snapshot = await control.snapshotV2()
        entry.data.restoreOperationId = crypto.randomUUID()
        entry.data.restoreExpectedRevision = snapshot.project.revision
        deps.persistHistory?.()

        try {
          restored = await control.commitV1(restoreRequest())
        } catch (retryError) {
          if (isProjectControlRevisionConflict(retryError)) {
            entry.data.restoreOperationId = undefined
            entry.data.restoreExpectedRevision = undefined
            deps.persistHistory?.()
          }

          throw retryError
        }
      } else if (isProjectControlError(error)) {
        throw error
      } else {
        restored = await control.commitV1(restoreRequest())
      }
    }

    if (!restored.applied) throw new Error('Range deletion undo did not restore the project.')
    entry.data.restoreOperationId = undefined
    entry.data.restoreExpectedRevision = undefined
    deps.persistHistory?.()

    if (isLocalHistoryProject(deps)) await deps.actions.refreshLocalTimeline?.()
    deps.actions.pauseTimelineFollow?.()

    return
  }

  const index = buildRefIndex(deps)

  const trackIds = entry.data.trackRefs.map((trackRef) => (
    requireResolved(resolveTrackId(index, trackRef), 'Track not found for range deletion history')
  ))

  const action: Extract<ControlActionV1, { kind: 'timeline.range.delete' }> = {
    kind: 'timeline.range.delete',
    tracks: trackIds.map((id) => ({ source: 'persisted', id })),
    startSec: entry.data.startSec,
    endSec: entry.data.endSec,
  }

  if (
    entry.data.deleteOperationId === undefined
    || entry.data.deleteExpectedRevision === undefined
    || entry.data.deleteApprovalToken === undefined
  ) {
    const snapshot = await control.snapshotV2()

    const preview = await control.previewV1({
      version: 'v1',
      projectId: deps.projectId,
      expectedRevision: snapshot.project.revision,
      actions: [action],
    })

    if (!preview.applied) throw new Error('Range deletion redo did not change the project.')

    const approval = await control.requestApprovalV1({
      version: 'v1',
      projectId: deps.projectId,
      expectedRevision: snapshot.project.revision,
      actions: [action],
    })

    entry.data.deleteOperationId = crypto.randomUUID()
    entry.data.deleteExpectedRevision = snapshot.project.revision
    entry.data.deleteApprovalToken = approval.approvalToken
    deps.persistHistory?.()
  }

  const commitRequest = (): ControlCommitRequestV1 => ({
    version: 'v1',
    projectId: deps.projectId,
    expectedRevision: entry.data.deleteExpectedRevision,
    idempotencyKey: entry.data.deleteOperationId!,
    approvalToken: entry.data.deleteApprovalToken,
    actions: [action],
  })

  let committed

  try {
    committed = await control.commitV1(commitRequest())
  } catch (error) {
    if (isProjectControlRevisionConflict(error)) {
      entry.data.deleteOperationId = undefined
      entry.data.deleteExpectedRevision = undefined
      entry.data.deleteApprovalToken = undefined
      deps.persistHistory?.()

      return await applyControlRangeDeleteEntry(entry, deps, direction)
    }

    if (isProjectControlError(error)) throw error
    committed = await control.commitV1(commitRequest())
  }

  const recovery = committed.recoveries.find((candidate) => (
    candidate.actionIndex === 0 && candidate.kind === 'timeline.range.delete'
  ))

  if (!recovery) throw new Error('Range deletion redo did not return a recovery descriptor.')
  entry.data.recoveryId = recovery.id
  entry.data.restoreOperationId = undefined
  entry.data.restoreExpectedRevision = undefined
  entry.data.deleteOperationId = undefined
  entry.data.deleteExpectedRevision = undefined
  entry.data.deleteApprovalToken = undefined
  deps.persistHistory?.()

  if (isLocalHistoryProject(deps)) await deps.actions.refreshLocalTimeline?.()
  deps.actions.pauseTimelineFollow?.()
}

async function applySectionEditEntry(entry: HistoryEntryOf<'section-edit'>, deps: Deps, direction: HistoryDirection) {
  const entries = planStructuralTransition(entry, direction)

  if (await applyAtomicClipSection(entry, entries, deps, direction)) return

  const trackDeleteContext = direction === 'redo'
    ? { refIndex: buildRefIndex(deps), deletedTrackIds: new Set<Track['id']>() }
    : null

  const completed: HistoryEntry[] = []

  try {
    for (const child of entries) {
      const refusal = deps.refuseStep?.(child)

      if (refusal) throw new Error(refusal)

      if (trackDeleteContext && child.type === 'track-delete') {
        await applyTrackDeleteEntry(child, deps, direction, trackDeleteContext)
      } else {
        await execHistoryEntry(child, deps, direction)
      }

      completed.push(child)
    }
  } catch (error) {
    const compensationErrors: unknown[] = []
    const inverseDirection = direction === 'undo' ? 'redo' : 'undo'

    for (const child of completed.reverse()) {
      try {
        await execHistoryEntry(child, deps, inverseDirection)
      } catch (compensationError) {
        compensationErrors.push(compensationError)
      }
    }

    if (compensationErrors.length > 0) {
      throw new AggregateError(
        [error, ...compensationErrors],
        'Section history replay failed and compensation was incomplete.',
      )
    }

    throw error
  }
}

async function applyClipCreateEntry(entry: HistoryEntryOf<'clip-create'>, deps: Deps, direction: HistoryDirection) {
  const index = buildRefIndex(deps)

  if (direction === 'undo') {
    const clipId = requireResolved(resolveClipId(index, entry.data.clip.clipRef) ?? entry.data.clip.currentId, 'Clip not found for clip-create undo')
    const trackIdByClipId = createTimelineTrackIndex(deps.getTracks()).clipTrackIdById
    requireResolved(trackIdByClipId.get(clipId) ?? resolveTrackId(index, entry.data.trackRef), 'Track not found for clip-create undo')
    const deleteOperationId = entry.data.clip.deleteOperationId ?? crypto.randomUUID()
    entry.data.clip.deleteOperationId = deleteOperationId
    await removeHistoryClipIdsOrThrow(
      deps,
      [clipId],
      deleteOperationId,
      'Failed to remove clip during clip-create undo',
    )
    deps.actions.removeLocalClips([clipId])
    entry.data.clip.currentId = undefined
    entry.data.clip.deleteOperationId = undefined

    return
  }

  const trackId = requireResolved(resolveTrackId(index, entry.data.trackRef), 'Track not found for clip-create redo')
  const existingId = entry.data.clip.currentId
  const clipSnapshot = entry.data.clip
  const newId = existingId || await createHistoryClip(deps, trackId, clipSnapshot)
  const resolvedNewId = assertDefined(newId, 'Failed to recreate clip')
  entry.data.clip.currentId = resolvedNewId
  deps.grantClipWrite(resolvedNewId, { projectId: deps.projectId, userId: deps.userId })

  if (clipSnapshot.sampleUrl) {
    await deps.ensureClipBuffer?.(resolvedNewId, clipSnapshot.sampleUrl)
  }

  deps.actions.insertLocalClip(trackId, buildLocalClip({ id: resolvedNewId, clip: clipSnapshot }))
  deps.actions.rescheduleChangedClips([resolvedNewId])
}

async function applyClipDeleteEntry(entry: HistoryEntryOf<'clip-delete'>, deps: Deps, direction: HistoryDirection) {
  if (direction === 'undo') {
    await recreateDeletedClips(entry, deps)

    return
  }

  const ids = (entry.data.recreatedClips ?? []).map((item) => item.clipId)

  if (ids.length === 0) return
  const deleteOperationId = entry.data.deleteOperationId ?? crypto.randomUUID()
  entry.data.deleteOperationId = deleteOperationId

  const recoveryIdsByClipId = await removeHistoryClipIdsOrThrow(
    deps,
    ids,
    deleteOperationId,
    'Failed to remove clips during clip-delete redo',
  )

  deps.actions.removeLocalClips(ids)

  for (const item of entry.data.items) {
    const recreated = (entry.data.recreatedClips ?? []).find((entry) => entry.clipRef === item.clip.clipRef)

    if (!recreated) continue
    const recoveryId = recoveryIdsByClipId.get(recreated.clipId)

    if (recoveryId) item.clip.recoveryId = recoveryId
  }

  entry.data.recreatedClips = []
  entry.data.deleteOperationId = undefined
}

async function applyClipsMoveEntry(entry: HistoryEntryOf<'clips-move'>, deps: Deps, direction: HistoryDirection) {
  const index = buildRefIndex(deps)

  const moves = entry.data.moves.map((move) => {
    const clipId = requireResolved(resolveClipId(index, move.clipRef), 'Clip not found for clips-move history entry')
    const target = pickDirectionalValue(direction, move.from, move.to)
    const toTrackId = requireResolved(resolveTrackId(index, target.trackRef), 'Target track not found for clips-move history entry')

    return { clipId, trackId: toTrackId, startSec: target.startSec }
  })

  await persistHistoryClipMovesOrThrow(deps, moves, 'Failed to move clip during history replay')

  if (!rebasedInFlight(deps)) deps.actions.commitClipMoves(moves)
  deps.actions.rescheduleChangedClips(moves.map((move) => move.clipId))
}

async function applyTrackCreateEntry(entry: HistoryEntryOf<'track-create'>, deps: Deps, direction: HistoryDirection) {
  if (direction === 'undo') {
    const [removal] = structuralOpsOfKind(planStructuralOps(entry, direction), 'remove-track')

    const trackId = requireResolved(
      removal && resolveRemovedTrackId(buildRefIndex(deps), deps.getTracks(), removal),
      'Track not found for track-create undo',
    )

    await removeHistoryTrackOrThrow(deps, trackId, 'Failed to remove track during track-create undo')
    deps.actions.removeLocalTrack(trackId)
    entry.data.currentTrackId = undefined

    return
  }

  let newId = resolveStoredTrackId(deps.getTracks(), entry.data.currentTrackId)
  const collapsed = trackCreationCollapsed(entry.data.channelRole, entry.data.collapsed)
  let index = entry.data.index

  if (!newId) {
    const createdTrack = await createHistoryTrack(deps, {
      trackRef: entry.data.trackRef,
      name: entry.data.name,
      index: entry.data.index,
      kind: entry.data.kind,
      channelRole: entry.data.channelRole,
      collapsed,
      color: entry.data.color,
    })

    newId = createdTrack.trackId
    index = createdTrack.index
  }

  const resolvedNewId = assertDefined(newId, 'Failed to recreate track')
  entry.data.currentTrackId = resolvedNewId
  deps.grantTrackWrite(resolvedNewId, { projectId: deps.projectId, userId: deps.userId })
  deps.actions.insertLocalTrack(createLocalTrack({
    id: resolvedNewId,
    historyRef: entry.data.trackRef,
    index,
    name: entry.data.name,
    kind: entry.data.kind ?? 'audio',
    channelRole: entry.data.channelRole ?? 'track',
    collapsed,
    color: entry.data.color,
  }), index)
}

// One row per entry type; a missing row is a type error. What persists and merges lives in history-entry-format.ts.
const HISTORY_ENTRIES: HistoryEntryDefinitions = {
  'section-edit': { apply: applySectionEditEntry },
  'control-range-delete': { apply: applyControlRangeDeleteEntry },
  'clip-create': { apply: applyClipCreateEntry },
  'clip-delete': { apply: applyClipDeleteEntry },
  'clips-move': { apply: applyClipsMoveEntry },
  'clip-timing': { apply: applyClipTimingEntry },
  'clip-audio-warp': { apply: applyClipAudioWarpEntry },
  'clip-fades': { apply: applyClipFadesEntry },
  'clip-midi-notes': { apply: applyClipMidiNotesEntry },
  'clip-color': { apply: applyClipColorEntry },
  'track-create': { apply: applyTrackCreateEntry },
  'track-clip-create': { apply: (entry, deps, direction) => applyTrackClipCreateEntry(entry, deps, direction, { refIndex: buildRefIndex(deps) }) },
  'track-delete': { apply: (entry, deps, direction) => applyTrackDeleteEntry(entry, deps, direction, { refIndex: buildRefIndex(deps) }) },
  'track-volume': { apply: applyTrackVolumeEntry },
  'track-pan': { apply: applyTrackPanEntry },
  'track-mute': { apply: applyTrackBooleanEntry },
  'track-solo': { apply: applyTrackBooleanEntry },
  'track-routing': { apply: applyTrackRoutingEntry },
  'track-group': { apply: applyTrackGroupEntry },
  'track-ungroup': { apply: applyTrackUngroupEntry },
  'track-color': { apply: applyTrackColorEntry },
  'track-color-cascade': { apply: applyTrackColorCascadeEntry },
  'track-reorder': { apply: applyTrackReorderEntry },
  'effect-params': { apply: applyEffectParamsEntry },
  'automation-envelope-change': { apply: applyAutomationEnvelopeEntry },
  'midi-mapping-change': { apply: applyMidiMappingEntry },
  'locator-change': { apply: applyLocatorEntry },
  'name-change': { apply: applyNameEntry },
  'tempo-change': { apply: applyTempoEntry },
  'track-flatten': { apply: applyTrackFlattenEntry },
  'track-bounce': { apply: applyTrackFlattenEntry },
  'track-bounce-cloud': { apply: (entry, deps, direction) => applyTrackBounceCloudEntry(entry, deps, direction, { refIndex: buildRefIndex(deps) }) },
  'track-flatten-cloud': { apply: (entry, deps, direction) => applyTrackFlattenCloudEntry(entry, deps, direction, { refIndex: buildRefIndex(deps) }) },
  'track-freeze-change': { apply: (entry, deps, direction) => applyTrackFreezeEntry(entry, deps, direction, { refIndex: buildRefIndex(deps) }) },
  'device-delete': { apply: applyDeviceDeleteEntry },
}

const entryOf = <Type extends HistoryEntry['type']>(type: Type): HistoryEntryDefinition<Type> => HISTORY_ENTRIES[type]

async function execHistoryEntry(entry: HistoryEntry, deps: Deps, direction: HistoryDirection): Promise<ReplayOutcome> {
  assert(entry.projectId === deps.projectId, `History entry room mismatch: expected ${deps.projectId}, received ${entry.projectId}`)
  const bpm = retempoForReplay(entry, deps)

  return (await entryOf(entry.type).apply(entry, bpm === undefined ? deps : { ...deps, basisTempoBpm: bpm }, direction)) ?? { applied: true, skipped: [] }
}

export function execUndo(entry: HistoryEntry, deps: Deps) {
  return execHistoryEntry(entry, deps, 'undo')
}

export function execRedo(entry: HistoryEntry, deps: Deps) {
  return execHistoryEntry(entry, deps, 'redo')
}
