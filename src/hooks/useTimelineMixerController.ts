import { createEffect, createMemo, onCleanup, untrack } from 'solid-js'

import { isLocalId } from '@daw-browser/shared'
import { createTimelineMixerLocalWrites } from '~/lib/timeline-mixer-local-writes'
import { createTimelineMixerWriteQueue, type ScheduledTrackWrite } from '~/lib/timeline-mixer-write-queue'
import { createTimelineTrackWriteAdapter } from '~/lib/timeline-track-write-adapter'
import { createTimelineTrackIndex } from '@daw-browser/timeline-core/track-index'
import type { LocalMixPatch } from '~/lib/timeline-storage'
import { type PendingTrackMixState, pruneMapToKeys } from '~/lib/timeline-mixer-pending'
import { buildTrackBooleanHistoryEntry, buildTrackPanHistoryEntry, buildTrackRoutingHistoryEntry, buildTrackVolumeHistoryEntry } from '~/lib/undo/builders'
import { normalizeTrackRouting } from '@daw-browser/timeline-core/track-routing'
import { isTrackRoutingEqual, type SendChange } from '~/lib/track-routing-state'
import { RECORDING_TARGET_LOCKED_BADGE } from '~/lib/track-recording-target'
import type { Track, TrackSend } from '@daw-browser/timeline-core/types'
import {
  createTimelineMixerControllerMap as createControllerMap,
  type LocalTrackRouting,
  type PendingLocalTrackMixHistory,
  type PendingTrackMixWriteAt,
  type UseTimelineMixerControllerOptions,
  type UseTimelineMixerControllerReturn,
} from './timeline-mixer-controller-types'
import { createTimelineMixerPendingViews } from './timeline-mixer-pending-views'
import { markOwnRouting, type OwnRouting, settlePendingRouting } from './timeline-mixer-pending-sends'
import { createPendingTrackMixOps, readMixIssuedAt } from './timeline-mixer-pending-mix'
import { readTrackMixSnapshot, readTrackPanSnapshot, readTrackRoutingSnapshot } from './timeline-mixer-controller-state'

type SendGesture = { from: LocalTrackRouting; targetId: Track['id']; tap: TrackSend['tap'] }

const sendTimerKey = (trackId: Track['id'], targetId: Track['id']) => `${trackId}\u0000${targetId}`

// The controller reads its own pending writes in the same call (snapshots, equality checks), so each map is a plain
// variable it owns; the signal only publishes the map to the memos and effects that derive from it.
export function useTimelineMixerController(
  options: UseTimelineMixerControllerOptions,
): UseTimelineMixerControllerReturn {
  const sharedVolumes = createControllerMap<number>()
  const sharedPans = createControllerMap<number>()
  const sharedRouting = createControllerMap<LocalTrackRouting>()
  const sharedMix = createControllerMap<PendingTrackMixState>()
  const mixWriteAts = createControllerMap<PendingTrackMixWriteAt>()
  const volumeTimers = new Map<Track['id'], ScheduledTrackWrite>()
  const panTimers = new Map<Track['id'], ScheduledTrackWrite>()
  const routingTimers = new Map<Track['id'], ScheduledTrackWrite>()
  const sendTimers = new Map<string, ScheduledTrackWrite>()
  const mixTimers = new Map<Track['id'], ScheduledTrackWrite>()
  const pendingLocalRoutingHistoryFrom = new Map<Track['id'], LocalTrackRouting>()
  const pendingLocalRoutingHistoryVersion = new Map<Track['id'], number>()
  const pendingLocalVolumeHistoryFrom = new Map<Track['id'], number>()
  const pendingLocalVolumeHistoryVersion = new Map<Track['id'], number>()
  const pendingLocalPanHistoryFrom = new Map<Track['id'], number>()
  const pendingLocalPanHistoryVersion = new Map<Track['id'], number>()
  const pendingTrackPanFrom = new Map<Track['id'], number>()
  // What a send gesture started from: previews overwrite the pending routing, so the commit reads the routing and the
  // send's tap here (a send dragged to 0 leaves the routing, and its tap with it).
  const pendingSendGesture = new Map<Track['id'], SendGesture>()
  const pendingOwnRouting = new Map<Track['id'], OwnRouting>()
  const pendingLocalMixHistory = new Map<Track['id'], PendingLocalTrackMixHistory>()
  const trackIndex = createMemo(() => createTimelineTrackIndex(options.tracks()))
  // A local project's writes land later through its write queue, so history is pushed after the write and coalesced per
  // track; a cloud project's history is pushed at once.
  const isLocalProject = createMemo(() => isLocalId('project', options.projectId()))

  const retainedTrackIds = createMemo(() => {
    const next = new Set(options.tracks().map((track) => track.id))

    for (const trackId of options.optimisticTrackIds()) {
      next.add(trackId)
    }

    const serverState = options.serverTrackState()

    if (serverState) {
      for (const trackId of serverState.serverVolumes.keys()) {
        next.add(trackId)
      }
    }

    return next
  })

  const getTrack = (trackId: Track['id']) => trackIndex().trackById.get(trackId)

  const getTrackRoutingSnapshot = (trackId: Track['id']): LocalTrackRouting => {
    return readTrackRoutingSnapshot({
      trackId,
      track: getTrack(trackId),
      local: options.localMix.byTrackId()[trackId],
      pending: sharedRouting.current(),
    })
  }

  const resolveTrackMixSnapshot = (trackId: Track['id']) => {
    return readTrackMixSnapshot({
      trackId,
      track: getTrack(trackId),
      local: options.localMix.byTrackId()[trackId],
      server: options.serverTrackState(),
      pendingVolume: sharedVolumes.current().get(trackId),
      pendingMix: sharedMix.current().get(trackId),
      canWriteSharedMix: options.canWriteTrack(trackId),
      syncMix: options.syncMix(),
    })
  }

  const getTrackVolumeSnapshot = (trackId: Track['id']) => resolveTrackMixSnapshot(trackId).volume

  const getTrackPanSnapshot = (trackId: Track['id']) => {
    return readTrackPanSnapshot({
      trackId,
      track: getTrack(trackId),
      local: options.localMix.byTrackId()[trackId],
      server: options.serverTrackState(),
      pendingPan: sharedPans.current().get(trackId),
      canWriteSharedMix: options.canWriteTrack(trackId),
      syncMix: options.syncMix(),
    })
  }

  const getTrackMixSnapshot = (trackId: Track['id']) => {
    const { muted, soloed } = resolveTrackMixSnapshot(trackId)

    return { muted, soloed }
  }

  const writeQueue = createTimelineMixerWriteQueue<Track['id']>()

  const flushAllTimers = async () => {
    await writeQueue.flushTimers(volumeTimers)
    await writeQueue.flushTimers(panTimers)
    await writeQueue.flushTimers(routingTimers)
    await writeQueue.flushTimers(sendTimers)
    await writeQueue.flushTimers(mixTimers)
  }

  const localWrites = createTimelineMixerLocalWrites(flushAllTimers)

  // Writes can settle after the project switches, so the issuing project is captured here.
  const scheduleProjectTrackWrite = <TResult,>(
    timers: Map<Track['id'], ScheduledTrackWrite>,
    trackId: Track['id'],
    write: (trackWrites: ReturnType<typeof createTimelineTrackWriteAdapter>) => Promise<TResult>,
    afterWrite?: () => void,
  ) => {
    const projectId = options.projectId()

    const trackWrites = createTimelineTrackWriteAdapter({
      projectId,
      userId: options.userId(),
      writeLocalTrack: (input) => localWrites.queueLocalTrackUpdate(projectId, input),
    })

    writeQueue.scheduleTrackWrite(timers, trackId, () => write(trackWrites).then(() => undefined, (cause) => {
      options.onLocalSaveFailed?.(projectId, cause instanceof Error ? cause.message : 'Local mix could not be saved.')
      throw cause
    }), afterWrite)
  }

  const pruneLocalHistoryMap = <T,>(map: Map<Track['id'], T>, trackIds: Set<Track['id']>) => {
    for (const [trackId] of map) {
      if (!trackIds.has(trackId)) map.delete(trackId)
    }
  }

  const { updatePendingTrackMix, clearPendingTrackMixField, markTrackMixWriteAt, clearTrackMixWriteAt } = createPendingTrackMixOps(sharedMix, mixWriteAts)

  const persistLocalTrackRouting = (trackId: Track['id'], routing: LocalTrackRouting) => {
    const localRoutingPatch: LocalMixPatch = {
      sends: routing.sends,
      outputTargetId: routing.outputTargetId ?? null,
    }

    options.localMix.persist(trackId, localRoutingPatch)
  }

  // Shows a routing while its write is pending, leaving the writes already scheduled for the track alone.
  const stagePendingRouting = (trackId: Track['id'], next: LocalTrackRouting) => {
    const track = getTrack(trackId)

    if (!track) return undefined
    const normalized = normalizeTrackRouting(track, next, options.tracks())

    const shown = getTrackRoutingSnapshot(trackId)
    pendingOwnRouting.set(trackId, markOwnRouting(pendingOwnRouting.get(trackId), shown, normalized))

    if (isTrackRoutingEqual(shown, normalized)) return normalized

    sharedRouting.update((current) => new Map(current).set(trackId, normalized))

    return normalized
  }

  const applyTrackRouting = (trackId: Track['id'], next: LocalTrackRouting, persistLocal = true) => {
    writeQueue.clearScheduledWrite(routingTimers, trackId)
    const normalized = stagePendingRouting(trackId, next)

    if (normalized && persistLocal && !options.canWriteTrack(trackId)) persistLocalTrackRouting(trackId, normalized)
  }

  const clearSendTimers = (trackId: Track['id']) => {
    for (const key of sendTimers.keys()) {
      if (key.startsWith(`${trackId}\u0000`)) writeQueue.clearScheduledWrite(sendTimers, key)
    }
  }

  // A cloud send has its own timer, so committing one send within the debounce of another does not replace its write.
  // A local project has one writer, so its track keeps the single routing timer and the latest snapshot wins.
  const persistTrackRouting = (
    trackId: Track['id'],
    routing: LocalTrackRouting,
    afterWrite?: () => void,
    send?: SendChange,
  ) => {
    const perSend = send && !isLocalProject()
    const timers = perSend ? sendTimers : routingTimers
    const timerKey = perSend ? sendTimerKey(trackId, send.targetId) : trackId

    scheduleProjectTrackWrite(timers, timerKey, (trackWrites) =>
      (perSend ? trackWrites.setSendAmount(trackId, send.targetId, send.amount, send.tap) : trackWrites.setRouting(trackId, routing)).catch((error) => {
        sharedRouting.update((current) => {
          const pending = current.get(trackId)

          if (!pending || !isTrackRoutingEqual(pending, routing)) return current
          const nextRouting = new Map(current)
          nextRouting.delete(trackId)
          pendingOwnRouting.delete(trackId)

          return nextRouting
        })
        throw error
      }),
      afterWrite,
    )
  }

  const setTrackRouting = (trackId: Track['id'], next: LocalTrackRouting, send?: SendChange) => {
    const projectId = options.projectId()
    const track = getTrack(trackId)

    if (!track || !options.canWriteTrack(trackId)) return

    const previous = pendingSendGesture.get(trackId)?.from ?? getTrackRoutingSnapshot(trackId)
    pendingSendGesture.delete(trackId)
    const normalized = normalizeTrackRouting(track, next, options.tracks())

    if (isTrackRoutingEqual(previous, normalized)) return

    const refusal = options.recordingTargetLock?.refuseChange([{
      trackId, outputTargetId: normalized.outputTargetId, sends: normalized.sends,
    }])

    if (refusal) {
      options.notify?.(RECORDING_TARGET_LOCKED_BADGE, refusal)

      return
    }

    stagePendingRouting(trackId, normalized)
    const localProject = isLocalProject()
    // Output changes within the debounce are one undo step; each send gesture is its own.
    const coalesce = localProject && !send
    const from = coalesce ? (pendingLocalRoutingHistoryFrom.get(trackId) ?? previous) : previous
    let historyVersion = 0

    if (coalesce && !pendingLocalRoutingHistoryFrom.has(trackId)) {
      pendingLocalRoutingHistoryFrom.set(trackId, previous)
    }

    if (coalesce) {
      historyVersion = (pendingLocalRoutingHistoryVersion.get(trackId) ?? 0) + 1
      pendingLocalRoutingHistoryVersion.set(trackId, historyVersion)
    }

    const pushHistory = () => {
      if (coalesce) {
        if (pendingLocalRoutingHistoryVersion.get(trackId) !== historyVersion) return
        pendingLocalRoutingHistoryFrom.delete(trackId)
        pendingLocalRoutingHistoryVersion.delete(trackId)
      }

      if (!projectId || isTrackRoutingEqual(from, normalized)) return

      const entry = buildTrackRoutingHistoryEntry({
        projectId,
        track,
        tracks: options.tracks(),
        from,
        to: normalized,
      })

      if (send) options.pushHistory(entry)
      else options.pushHistory(entry, `track:routing:${trackId}`, 400)
    }

    // A local history entry follows its write. The write replaces the track's one routing write, so it also pushes the
    // entries of the writes it replaced.
    const replaced = localProject ? routingTimers.get(trackId)?.afterWrite : undefined
    const afterWrite = localProject ? () => { replaced?.(); pushHistory() } : undefined

    persistTrackRouting(trackId, normalized, afterWrite, send)

    if (!localProject) pushHistory()
  }

  const routingWithSend = (trackId: Track['id'], send: SendChange): LocalTrackRouting => {
    const current = getTrackRoutingSnapshot(trackId)

    return { ...current, sends: [...current.sends.filter((entry) => entry.targetId !== send.targetId), send] }
  }

  const routingWithSendAmount = (trackId: Track['id'], targetId: Track['id'], amount: number): LocalTrackRouting => {
    const gesture = pendingSendGesture.get(trackId)
    const tap = gesture?.targetId === targetId ? gesture.tap : getTrackRoutingSnapshot(trackId).sends.find((send) => send.targetId === targetId)?.tap

    return routingWithSend(trackId, { targetId, amount, tap })
  }

  // An undo shows its one send over the routing as it is now, keeping a collaborator's change to the others.
  const applyTrackSend = (trackId: Track['id'], send: SendChange) => {
    stagePendingRouting(trackId, routingWithSend(trackId, send))
  }

  const previewTrackSendAmount = (trackId: Track['id'], targetId: Track['id'], amount: number) => {
    if (!getTrack(trackId) || !options.canWriteTrack(trackId)) return

    if (pendingSendGesture.get(trackId)?.targetId !== targetId) {
      const from = getTrackRoutingSnapshot(trackId)

      pendingSendGesture.set(trackId, {
        from,
        targetId,
        tap: from.sends.find((send) => send.targetId === targetId)?.tap,
      })
    }

    stagePendingRouting(trackId, routingWithSendAmount(trackId, targetId, amount))
  }

  const cancelTrackSendAmount = (trackId: Track['id']) => {
    const gesture = pendingSendGesture.get(trackId)
    pendingSendGesture.delete(trackId)

    if (!gesture) return
    stagePendingRouting(trackId, gesture.from)
  }

  // The cloud patches this one send, so a collaborator's change to another send of the track is kept.
  const updateTrackSendAmount = (trackId: Track['id'], targetId: Track['id'], amount: number) => {
    const next = routingWithSendAmount(trackId, targetId, amount)
    setTrackRouting(trackId, next, { targetId, amount, tap: next.sends.find((send) => send.targetId === targetId)?.tap })
  }

  const updateTrackOutputTargetId = (trackId: Track['id'], outputTargetId?: Track['id']) => {
    const current = getTrackRoutingSnapshot(trackId)
    setTrackRouting(trackId, { ...current, outputTargetId })
  }

  const applyTrackVolume = (
    trackId: Track['id'],
    volume: number,
    scope: 'local' | 'shared' = options.canWriteTrack(trackId) ? 'shared' : 'local',
  ) => {
    writeQueue.clearScheduledWrite(volumeTimers, trackId)

    if (scope === 'local') {
      options.localMix.apply(trackId, { volume })

      return
    }

    sharedVolumes.update((current) => {
      if (current.get(trackId) === volume) return current
      const next = new Map(current)
      next.set(trackId, volume)

      return next
    })
  }

  const persistTrackVolume = (trackId: Track['id'], volume: number, afterWrite?: () => void) => {
    scheduleProjectTrackWrite(volumeTimers, trackId, (trackWrites) =>
      trackWrites.setVolume(trackId, volume).catch((error) => {
        sharedVolumes.update((current) => {
          if (current.get(trackId) !== volume) return current
          const next = new Map(current)
          next.delete(trackId)

          return next
        })
        throw error
      }),
      afterWrite,
    )
  }

  const applyTrackPan = (
    trackId: Track['id'],
    pan: number,
    scope: 'local' | 'shared' = options.canWriteTrack(trackId) ? 'shared' : 'local',
  ) => {
    writeQueue.clearScheduledWrite(panTimers, trackId)

    if (!pendingTrackPanFrom.has(trackId)) pendingTrackPanFrom.set(trackId, getTrackPanSnapshot(trackId))

    if (scope === 'local') {
      options.localMix.apply(trackId, { pan })

      return
    }

    sharedPans.update((current) => {
      if (current.get(trackId) === pan) return current
      const next = new Map(current)
      next.set(trackId, pan)

      return next
    })
  }

  const persistTrackPan = (trackId: Track['id'], pan: number, afterWrite?: () => void) => {
    scheduleProjectTrackWrite(panTimers, trackId, (trackWrites) =>
      trackWrites.setPan(trackId, pan).catch((error) => {
        sharedPans.update((current) => {
          if (current.get(trackId) !== pan) return current
          const next = new Map(current)
          next.delete(trackId)

          return next
        })
        throw error
      }),
      afterWrite,
    )
  }

  const setTrackPan = (trackId: Track['id'], pan: number, { undoable = true } = {}) => {
    const projectId = options.projectId()
    const track = getTrack(trackId)
    const canWriteSharedMix = options.canWriteTrack(trackId)
    const previousPan = getTrackPanSnapshot(trackId)
    const localProject = isLocalProject()
    const from = pendingLocalPanHistoryFrom.get(trackId) ?? pendingTrackPanFrom.get(trackId) ?? previousPan
    let historyVersion = 0

    if (localProject && !pendingLocalPanHistoryFrom.has(trackId)) {
      pendingLocalPanHistoryFrom.set(trackId, previousPan)
    }

    if (localProject) {
      historyVersion = (pendingLocalPanHistoryVersion.get(trackId) ?? 0) + 1
      pendingLocalPanHistoryVersion.set(trackId, historyVersion)
    }

    const pushHistory = () => {
      if (localProject && pendingLocalPanHistoryVersion.get(trackId) !== historyVersion) return
      pendingLocalPanHistoryFrom.delete(trackId)
      pendingLocalPanHistoryVersion.delete(trackId)
      pendingTrackPanFrom.delete(trackId)

      if (!undoable || !projectId || !track || from === pan) return
      options.pushHistory(
        buildTrackPanHistoryEntry({
          projectId,
          track,
          scope: canWriteSharedMix ? 'shared' : 'local',
          from,
          to: pan,
        }),
      )
    }

    applyTrackPan(trackId, pan, canWriteSharedMix ? 'shared' : 'local')

    if (!canWriteSharedMix) {
      options.localMix.persist(trackId, { pan })
      pushHistory()

      return
    }

    persistTrackPan(trackId, pan, localProject ? pushHistory : undefined)

    if (!localProject) pushHistory()
  }

  const setTrackVolume = (trackId: Track['id'], volume: number, { undoable = true } = {}) => {
    const projectId = options.projectId()
    const track = getTrack(trackId)
    const canWriteSharedMix = options.canWriteTrack(trackId)
    const previousVolume = getTrackVolumeSnapshot(trackId) ?? volume
    const localProject = isLocalProject()
    const from = localProject ? (pendingLocalVolumeHistoryFrom.get(trackId) ?? previousVolume) : previousVolume
    let historyVersion = 0

    if (localProject && !pendingLocalVolumeHistoryFrom.has(trackId)) {
      pendingLocalVolumeHistoryFrom.set(trackId, previousVolume)
    }

    if (localProject) {
      historyVersion = (pendingLocalVolumeHistoryVersion.get(trackId) ?? 0) + 1
      pendingLocalVolumeHistoryVersion.set(trackId, historyVersion)
    }

    const pushHistory = () => {
      if (localProject && pendingLocalVolumeHistoryVersion.get(trackId) !== historyVersion) return
      pendingLocalVolumeHistoryFrom.delete(trackId)
      pendingLocalVolumeHistoryVersion.delete(trackId)

      if (!undoable || !projectId || !track || from === volume) return
      options.pushHistory(
        buildTrackVolumeHistoryEntry({
          projectId,
          track,
          scope: canWriteSharedMix ? 'shared' : 'local',
          from,
          to: volume,
        }),
        `track:vol:${trackId}`,
        600,
      )
    }

    applyTrackVolume(trackId, volume, canWriteSharedMix ? 'shared' : 'local')

    if (!canWriteSharedMix) {
      options.localMix.persist(trackId, { volume })
      pushHistory()

      return
    }

    persistTrackVolume(trackId, volume, localProject ? pushHistory : undefined)

    if (!localProject) pushHistory()
  }

  const applyTrackMixState = (
    trackId: Track['id'],
    patch: Partial<Pick<PendingTrackMixState, 'muted' | 'soloed'>>,
    scope: 'local' | 'shared' = options.canWriteTrack(trackId) ? 'shared' : 'local',
  ) => {
    writeQueue.clearScheduledWrite(mixTimers, trackId)
    const currentMix = getTrackMixSnapshot(trackId)
    const nextMuted = patch.muted ?? currentMix.muted
    const nextSoloed = patch.soloed ?? currentMix.soloed

    if (scope === 'local') {
      options.localMix.apply(trackId, {
        muted: patch.muted !== undefined ? nextMuted : undefined,
        soloed: patch.soloed !== undefined ? nextSoloed : undefined,
      })

      return
    }

    markTrackMixWriteAt(trackId, {
      muted: patch.muted !== undefined ? true : undefined,
      soloed: patch.soloed !== undefined ? true : undefined,
    })
    updatePendingTrackMix(trackId, (current) => ({
      muted: patch.muted ?? current?.muted,
      soloed: patch.soloed ?? current?.soloed,
    }))
  }

  const persistTrackMixState = (trackId: Track['id'], afterWrite?: () => void) => {
    const pendingMix = sharedMix.current().get(trackId)
    const muted = pendingMix?.muted
    const soloed = pendingMix?.soloed
    scheduleProjectTrackWrite(mixTimers, trackId, (trackWrites) =>
      trackWrites.setMix(trackId, { muted, soloed })
        .then((result) => {
          if (result?.status === 'applied' || result?.status === 'noop') return

          if (muted !== undefined) clearPendingTrackMixField(trackId, 'muted', muted)

          if (soloed !== undefined) clearPendingTrackMixField(trackId, 'soloed', soloed)
          throw new Error('Track mix write was not applied.')
        }).catch((error) => {
          if (muted !== undefined) clearPendingTrackMixField(trackId, 'muted', muted)

          if (soloed !== undefined) clearPendingTrackMixField(trackId, 'soloed', soloed)
          throw error
        }),
      afterWrite,
    )
  }

  const pushTrackMixHistory = (
    track: Track | undefined,
    currentMix: { muted: boolean; soloed: boolean },
    nextMix: { muted: boolean; soloed: boolean },
    patch: Partial<Pick<PendingTrackMixState, 'muted' | 'soloed'>>,
    scope: 'local' | 'shared',
  ) => {
    const projectId = options.projectId()

    if (!projectId || !track) return

    if (patch.muted !== undefined && currentMix.muted !== nextMix.muted) {
      options.pushHistory(buildTrackBooleanHistoryEntry({
        type: 'track-mute',
        projectId,
        track,
        scope,
        from: currentMix.muted,
        to: nextMix.muted,
      }))
    }

    if (patch.soloed !== undefined && currentMix.soloed !== nextMix.soloed) {
      options.pushHistory(buildTrackBooleanHistoryEntry({
        type: 'track-solo',
        projectId,
        track,
        scope,
        from: currentMix.soloed,
        to: nextMix.soloed,
      }))
    }
  }

  const setTrackMixState = (
    trackId: Track['id'],
    patch: Partial<Pick<PendingTrackMixState, 'muted' | 'soloed'>>,
  ) => {
    const track = getTrack(trackId)
    const currentMix = getTrackMixSnapshot(trackId)
    const nextMuted = patch.muted ?? currentMix.muted
    const nextSoloed = patch.soloed ?? currentMix.soloed
    const canWriteSharedMix = options.canWriteTrack(trackId)
    const changedMuted = patch.muted !== undefined && currentMix.muted !== nextMuted
    const changedSoloed = patch.soloed !== undefined && currentMix.soloed !== nextSoloed

    if (!changedMuted && !changedSoloed) return

    const localProject = isLocalProject()
    let historyPrevious = currentMix
    let historyPatch = patch
    let historyVersion = 0

    if (localProject) {
      const pendingHistory = pendingLocalMixHistory.get(trackId)

      if (pendingHistory) {
        historyPrevious = pendingHistory.previous
        historyPatch = { ...pendingHistory.patch, ...patch }
        historyVersion = pendingHistory.version + 1
        pendingLocalMixHistory.set(trackId, { previous: historyPrevious, patch: historyPatch, version: historyVersion })
      } else {
        historyVersion = 1
        pendingLocalMixHistory.set(trackId, { previous: currentMix, patch, version: historyVersion })
      }
    }

    const pushHistory = () => {
      if (localProject && pendingLocalMixHistory.get(trackId)?.version !== historyVersion) return
      pendingLocalMixHistory.delete(trackId)
      pushTrackMixHistory(
        track,
        historyPrevious,
        { muted: nextMuted, soloed: nextSoloed },
        historyPatch,
        canWriteSharedMix ? 'shared' : 'local',
      )
    }

    applyTrackMixState(trackId, patch, canWriteSharedMix ? 'shared' : 'local')

    if (!canWriteSharedMix) {
      options.localMix.persist(trackId, {
        muted: patch.muted !== undefined ? nextMuted : undefined,
        soloed: patch.soloed !== undefined ? nextSoloed : undefined,
      })
      pushHistory()

      return
    }

    persistTrackMixState(trackId, localProject ? pushHistory : undefined)

    if (!localProject) pushHistory()
  }

  const mirrorConfirmedTrackMixState = (
    trackId: Track['id'],
    patch: Partial<Pick<PendingTrackMixState, 'muted' | 'soloed'>>,
    issuedAt = readMixIssuedAt(),
  ) => {
    if (!options.canWriteTrack(trackId)) return
    const currentMix = getTrackMixSnapshot(trackId)
    const pendingMix = sharedMix.current().get(trackId)
    const writeAts = mixWriteAts.current().get(trackId)
    const nextPatch: Partial<Pick<PendingTrackMixState, 'muted' | 'soloed'>> = {}

    if (
      patch.muted !== undefined
      && (writeAts?.muted === undefined || writeAts.muted <= issuedAt)
      && (pendingMix?.muted !== patch.muted || currentMix.muted !== patch.muted)
    ) {
      nextPatch.muted = patch.muted
    }

    if (
      patch.soloed !== undefined
      && (writeAts?.soloed === undefined || writeAts.soloed <= issuedAt)
      && (pendingMix?.soloed !== patch.soloed || currentMix.soloed !== patch.soloed)
    ) {
      nextPatch.soloed = patch.soloed
    }

    if (nextPatch.muted === undefined && nextPatch.soloed === undefined) return

    clearTrackMixWriteAt(trackId, {
      muted: nextPatch.muted !== undefined ? true : undefined,
      soloed: nextPatch.soloed !== undefined ? true : undefined,
    })
    updatePendingTrackMix(trackId, (current) => ({
      muted: nextPatch.muted ?? current?.muted,
      soloed: nextPatch.soloed ?? current?.soloed,
    }))
  }

  const applyConfirmedTrackMixState = (
    trackId: Track['id'],
    patch: Partial<Pick<PendingTrackMixState, 'muted' | 'soloed'>>,
    issuedAt = readMixIssuedAt(),
  ) => {
    const currentMix = getTrackMixSnapshot(trackId)
    const nextMuted = patch.muted ?? currentMix.muted
    const nextSoloed = patch.soloed ?? currentMix.soloed

    if (patch.muted === undefined && patch.soloed === undefined) return

    if (
      (patch.muted === undefined || currentMix.muted === nextMuted)
      && (patch.soloed === undefined || currentMix.soloed === nextSoloed)
    ) {
      return
    }

    if (!options.canWriteTrack(trackId)) {
      const localPatch: LocalMixPatch = {
        muted: patch.muted !== undefined ? nextMuted : undefined,
        soloed: patch.soloed !== undefined ? nextSoloed : undefined,
      }

      options.localMix.apply(trackId, localPatch)
      options.localMix.persist(trackId, localPatch)

      return
    }

    mirrorConfirmedTrackMixState(trackId, patch, issuedAt)
  }

  const handleToggleTrackMute = (trackId: Track['id']) => {
    const current = getTrackMixSnapshot(trackId)
    setTrackMixState(trackId, { muted: !current.muted })
  }

  const handleToggleTrackSolo = (trackId: Track['id']) => {
    const current = getTrackMixSnapshot(trackId)
    setTrackMixState(trackId, { soloed: !current.soloed })
  }

  createEffect(() => ({ projectId: options.projectId(), local: isLocalProject() }), ({ projectId, local }) => untrack(() => {
    if (local) localWrites.ensureLocalTimelineFlusher(projectId)
    void flushAllTimers()
      .catch(() => undefined)
      .finally(() => {
        if (options.projectId() !== projectId) return
        pendingLocalRoutingHistoryFrom.clear()
        pendingLocalRoutingHistoryVersion.clear()
        pendingLocalVolumeHistoryFrom.clear()
        pendingLocalVolumeHistoryVersion.clear()
        pendingLocalPanHistoryFrom.clear()
        pendingLocalPanHistoryVersion.clear()
        pendingTrackPanFrom.clear()
        pendingLocalMixHistory.clear()
        pendingSendGesture.clear()
        pendingOwnRouting.clear()
      })
    sharedVolumes.set(new Map())
    sharedPans.set(new Map())
    sharedRouting.set(new Map())
    sharedMix.set(new Map())
    mixWriteAts.set(new Map())
  }))

  createEffect(
    () => retainedTrackIds(),
    (trackIds) => {
      sharedVolumes.update((current) => pruneMapToKeys(current, trackIds))
      sharedPans.update((current) => pruneMapToKeys(current, trackIds))
      sharedRouting.update((current) => pruneMapToKeys(current, trackIds))
      sharedMix.update((current) => pruneMapToKeys(current, trackIds))
      pruneLocalHistoryMap(pendingLocalRoutingHistoryFrom, trackIds)
      pruneLocalHistoryMap(pendingLocalRoutingHistoryVersion, trackIds)
      pruneLocalHistoryMap(pendingLocalVolumeHistoryFrom, trackIds)
      pruneLocalHistoryMap(pendingLocalVolumeHistoryVersion, trackIds)
      pruneLocalHistoryMap(pendingLocalPanHistoryFrom, trackIds)
      pruneLocalHistoryMap(pendingLocalPanHistoryVersion, trackIds)
      pruneLocalHistoryMap(pendingTrackPanFrom, trackIds)
      pruneLocalHistoryMap(pendingLocalMixHistory, trackIds)
      pruneLocalHistoryMap(pendingSendGesture, trackIds)
      pruneLocalHistoryMap(pendingOwnRouting, trackIds)
    },
  )

  createEffect(
    () => sharedMix.signal(),
    (pendingMixByTrackId) => {
      mixWriteAts.update((current) => {
        let next: Map<Track['id'], PendingTrackMixWriteAt> | null = null

        for (const [trackId, writeAts] of current) {
          const pending = pendingMixByTrackId.get(trackId)

          if (!pending) {
            if (!next) next = new Map(current)
            next.delete(trackId)
            continue
          }

          const nextWriteAts = {
            muted: pending.muted !== undefined && writeAts.muted !== undefined ? writeAts.muted : undefined,
            soloed: pending.soloed !== undefined && writeAts.soloed !== undefined ? writeAts.soloed : undefined,
          } satisfies PendingTrackMixWriteAt

          if (writeAts.muted === nextWriteAts.muted && writeAts.soloed === nextWriteAts.soloed) {
            continue
          }

          if (!next) next = new Map(current)

          if (nextWriteAts.muted === undefined && nextWriteAts.soloed === undefined) {
            next.delete(trackId)
          } else {
            next.set(trackId, nextWriteAts)
          }
        }

        return next ?? current
      })
    },
  )

  createEffect(options.serverTrackState, (serverState) => {
    if (!serverState) return
    sharedVolumes.update((current) => {
      let next: Map<Track['id'], number> | null = null

      for (const [trackId, volume] of current) {
        const serverVolume = serverState.serverVolumes.get(trackId)

        if (serverVolume === undefined || Math.abs(serverVolume - volume) >= 1e-6) continue

        if (!next) next = new Map(current)
        next.delete(trackId)
      }

      return next ?? current
    })
  })

  createEffect(options.serverTrackState, (serverState) => {
    if (!serverState) return
    sharedPans.update((current) => {
      let next: Map<Track['id'], number> | null = null

      for (const [trackId, pan] of current) {
        if (serverState.serverPans?.get(trackId) !== pan) continue

        if (!next) next = new Map(current)
        next.delete(trackId)
      }

      return next ?? current
    })
  })

  createEffect(() => ({ serverState: options.serverTrackState(), routingTracks: options.tracks(), index: trackIndex() }), ({ serverState, routingTracks, index }) => {
    if (!serverState) return
    sharedRouting.update((current) => {
      let next: Map<Track['id'], LocalTrackRouting> | null = null

      for (const [trackId, routing] of current) {
        const normalized = normalizeTrackRouting(index.trackById.get(trackId), routing, routingTracks)
        const serverValue = serverState.serverRouting.get(trackId)

        if (!serverValue) continue

        const own = pendingOwnRouting.get(trackId)
        const settled = own && settlePendingRouting(normalized, serverValue, own)

        if (own && settled) {
          pendingOwnRouting.set(trackId, settled.own)
          next ??= new Map(current)
          next.set(trackId, normalizeTrackRouting(index.trackById.get(trackId), settled.routing, routingTracks))
          continue
        }

        if (!own && !isTrackRoutingEqual(serverValue, normalized)) continue
        pendingOwnRouting.delete(trackId)
        next ??= new Map(current)
        next.delete(trackId)
      }

      return next ?? current
    })
  })

  createEffect(options.serverTrackState, (serverState) => {
    if (!serverState) return
    sharedMix.update((current) => {
      let next: Map<Track['id'], PendingTrackMixState> | null = null

      for (const [trackId, mix] of current) {
        const nextMix: PendingTrackMixState = {}

        if (mix.muted !== undefined && mix.muted !== serverState.serverMuted.get(trackId)) {
          nextMix.muted = mix.muted
        }

        if (mix.soloed !== undefined && mix.soloed !== serverState.serverSoloed.get(trackId)) {
          nextMix.soloed = mix.soloed
        }

        const hasMuted = nextMix.muted !== undefined
        const hasSoloed = nextMix.soloed !== undefined

        if (hasMuted === (mix.muted !== undefined) && hasSoloed === (mix.soloed !== undefined)) continue

        if (!next) next = new Map(current)

        if (!hasMuted && !hasSoloed) {
          next.delete(trackId)
          continue
        }

        next.set(trackId, nextMix)
      }

      return next ?? current
    })
  })

  const {
    pendingSharedTrackVolumes,
    pendingSharedTrackPans,
    pendingSharedTrackRouting,
    pendingSharedTrackMix,
  } = createTimelineMixerPendingViews({
    serverTrackState: options.serverTrackState,
    tracks: options.tracks,
    sharedVolumes: sharedVolumes.signal,
    sharedPans: sharedPans.signal,
    sharedRouting: sharedRouting.signal,
    sharedMix: sharedMix.signal,
  })

  onCleanup(() => {
    void flushAllTimers().catch(() => undefined)
    localWrites.cleanup()
  })

  return {
    pendingSharedTrackVolumes,
    pendingSharedTrackPans,
    pendingSharedTrackRouting,
    pendingSharedTrackMix,
    cancelTrackVolumeWrite: (trackId) => writeQueue.clearScheduledWrite(volumeTimers, trackId),
    cancelTrackPanWrite: (trackId) => {
      writeQueue.clearScheduledWrite(panTimers, trackId)
      pendingTrackPanFrom.delete(trackId)
      pendingLocalPanHistoryFrom.delete(trackId)
      pendingLocalPanHistoryVersion.delete(trackId)
    },
    cancelTrackRoutingWrite: (trackId, sendTargetId) => {
      if (sendTargetId) return writeQueue.clearScheduledWrite(sendTimers, sendTimerKey(trackId, sendTargetId))
      writeQueue.clearScheduledWrite(routingTimers, trackId)
      clearSendTimers(trackId)
    },
    cancelTrackMixWrite: (trackId) => writeQueue.clearScheduledWrite(mixTimers, trackId),
    applyTrackVolume,
    applyTrackPan,
    applyTrackMixState,
    applyConfirmedTrackMixState,
    applyTrackRouting,
    applyTrackSend,
    setTrackVolume,
    setTrackPan,
    handleToggleTrackMute,
    handleToggleTrackSolo,
    previewTrackSendAmount,
    cancelTrackSendAmount,
    updateTrackSendAmount,
    updateTrackOutputTargetId,
  }
}
