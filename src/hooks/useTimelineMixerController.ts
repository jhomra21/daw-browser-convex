import { createEffect, createMemo, createSignal, onCleanup, type Accessor, untrack } from 'solid-js'

import { isLocalId } from '@daw-browser/shared'
import { resolveTrackMixView } from '~/lib/timeline-mix-authority'
import { createTimelineMixerLocalWrites } from '~/lib/timeline-mixer-local-writes'
import { createTimelineMixerWriteQueue, type ScheduledTrackWrite } from '~/lib/timeline-mixer-write-queue'
import { createTimelineTrackWriteAdapter } from '~/lib/timeline-track-write-adapter'
import { createTimelineTrackIndex } from '@daw-browser/timeline-core/track-index'
import type { LocalMixPatch } from '~/lib/timeline-storage'
import { type PendingTrackMixState, isPendingTrackMixStateEqual, pruneMapToKeys, reuseMapIfEqual } from '~/lib/timeline-mixer-pending'
import { buildTrackBooleanHistoryEntry, buildTrackRoutingHistoryEntry, buildTrackVolumeHistoryEntry } from '~/lib/undo/builders'
import type { HistoryEntry } from '~/lib/undo/types'
import { normalizeTrackRouting } from '@daw-browser/timeline-core/track-routing'
import { isTrackRoutingEqual } from '~/lib/track-routing-state'
import { RECORDING_TARGET_LOCKED_BADGE, type RecordingTargetLock } from '~/lib/track-recording-target'
import type { Track, TrackRouting, TrackSend } from '@daw-browser/timeline-core/types'

type LocalTrackRouting = TrackRouting & { sends: TrackSend[] }

type PendingTrackMixField = keyof PendingTrackMixState

type PendingTrackMixWriteAt = Partial<Record<PendingTrackMixField, number>>

type PendingLocalTrackMixHistory = {
  previous: { muted: boolean; soloed: boolean }
  patch: Partial<Pick<PendingTrackMixState, 'muted' | 'soloed'>>
  version: number
}

const readMixIssuedAt = () => globalThis.performance?.now() ?? Date.now()

type UseTimelineMixerControllerOptions = {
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
  onLocalSaveFailed?: (projectId: string, message: string) => void
  recordingTargetLock?: RecordingTargetLock
  notify?: (title: string, message: string) => void
  serverTrackState: Accessor<{
    serverVolumes: Map<Track['id'], number>
    serverMuted: Map<Track['id'], boolean>
    serverSoloed: Map<Track['id'], boolean>
    serverRouting: Map<Track['id'], LocalTrackRouting>
  } | null>
}

type UseTimelineMixerControllerReturn = {
  pendingSharedTrackVolumes: Accessor<Map<Track['id'], number>>
  pendingSharedTrackRouting: Accessor<Map<Track['id'], LocalTrackRouting>>
  pendingSharedTrackMix: Accessor<Map<Track['id'], PendingTrackMixState>>
  cancelTrackVolumeWrite: (trackId: Track['id']) => void
  cancelTrackRoutingWrite: (trackId: Track['id']) => void
  cancelTrackMixWrite: (trackId: Track['id']) => void
  applyTrackVolume: (trackId: Track['id'], volume: number, scope?: 'local' | 'shared') => void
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
  // A volume set by a mapped controller is saved without an undo entry.
  setTrackVolume: (trackId: Track['id'], volume: number, options?: { undoable?: false }) => void
  handleToggleTrackMute: (trackId: Track['id']) => void
  handleToggleTrackSolo: (trackId: Track['id']) => void
  updateTrackSends: (trackId: Track['id'], sends: TrackSend[]) => void
  updateTrackOutputTargetId: (trackId: Track['id'], outputTargetId?: Track['id']) => void
}

// The controller reads its own pending writes in the same call (snapshots, equality checks), so each map is a plain
// variable it owns; the signal only publishes the map to the memos and effects that derive from it.
const createControllerMap = <V,>() => {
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

export function useTimelineMixerController(
  options: UseTimelineMixerControllerOptions,
): UseTimelineMixerControllerReturn {
  const sharedVolumes = createControllerMap<number>()
  const sharedRouting = createControllerMap<LocalTrackRouting>()
  const sharedMix = createControllerMap<PendingTrackMixState>()
  const mixWriteAts = createControllerMap<PendingTrackMixWriteAt>()
  const volumeTimers = new Map<Track['id'], ScheduledTrackWrite>()
  const routingTimers = new Map<Track['id'], ScheduledTrackWrite>()
  const mixTimers = new Map<Track['id'], ScheduledTrackWrite>()
  const pendingLocalRoutingHistoryFrom = new Map<Track['id'], LocalTrackRouting>()
  const pendingLocalRoutingHistoryVersion = new Map<Track['id'], number>()
  const pendingLocalVolumeHistoryFrom = new Map<Track['id'], number>()
  const pendingLocalVolumeHistoryVersion = new Map<Track['id'], number>()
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

  const getLocalRouting = (trackId: Track['id']): LocalTrackRouting | undefined => {
    const localMix = options.localMix.byTrackId()[trackId]

    if (localMix?.sends === undefined && localMix?.outputTargetId === undefined) return undefined
    const track = getTrack(trackId)

    return {
      sends: localMix.sends ?? track?.sends ?? [],
      outputTargetId: localMix.outputTargetId ?? undefined,
    }
  }

  const getTrackRoutingSnapshot = (trackId: Track['id']): LocalTrackRouting => {
    const pendingRouting = sharedRouting.current().get(trackId)

    if (pendingRouting) return pendingRouting
    const localRouting = getLocalRouting(trackId)

    if (localRouting) return localRouting
    const track = getTrack(trackId)

    return {
      sends: track?.sends ?? [],
      outputTargetId: track?.outputTargetId,
    }
  }

  const resolveTrackMixSnapshot = (trackId: Track['id']) => {
    const track = getTrack(trackId)
    const localMix = options.localMix.byTrackId()[trackId]
    const pendingMix = sharedMix.current().get(trackId)
    const serverState = options.serverTrackState()

    return resolveTrackMixView({
      canWriteSharedMix: options.canWriteTrack(trackId),
      syncMix: options.syncMix(),
      current: {
        volume: track?.volume,
        muted: track?.muted,
        soloed: track?.soloed,
      },
      local: localMix,
      server: {
        volume: serverState?.serverVolumes.get(trackId),
        muted: serverState?.serverMuted.get(trackId),
        soloed: serverState?.serverSoloed.get(trackId),
      },
      pendingShared: {
        volume: sharedVolumes.current().get(trackId),
        muted: pendingMix?.muted,
        soloed: pendingMix?.soloed,
      },
    })
  }

  const getTrackVolumeSnapshot = (trackId: Track['id']) => {
    return resolveTrackMixSnapshot(trackId).volume
  }

  const getTrackMixSnapshot = (trackId: Track['id']) => {
    const resolvedMix = resolveTrackMixSnapshot(trackId)

    return {
      muted: resolvedMix.muted,
      soloed: resolvedMix.soloed,
    }
  }

  const writeQueue = createTimelineMixerWriteQueue<Track['id']>()

  const flushAllTimers = async () => {
    await writeQueue.flushTimers(volumeTimers)
    await writeQueue.flushTimers(routingTimers)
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

  const updatePendingTrackMix = (
    trackId: Track['id'],
    update: (current: PendingTrackMixState | undefined) => PendingTrackMixState | null,
  ) => {
    sharedMix.update((current) => {
      const nextValue = update(current.get(trackId))

      if (nextValue) {
        const previous = current.get(trackId)

        if (previous?.muted === nextValue.muted && previous?.soloed === nextValue.soloed) {
          return current
        }

        const next = new Map(current)
        next.set(trackId, nextValue)

        return next
      }

      if (!current.has(trackId)) return current
      const next = new Map(current)
      next.delete(trackId)

      return next
    })
  }

  const clearPendingTrackMixField = (
    trackId: Track['id'],
    field: PendingTrackMixField,
    expectedValue: boolean,
  ) => {
    updatePendingTrackMix(trackId, (current) => {
      if (!current || current[field] !== expectedValue) return current ?? null
      const next: PendingTrackMixState = {}

      if (field !== 'muted' && current.muted !== undefined) next.muted = current.muted

      if (field !== 'soloed' && current.soloed !== undefined) next.soloed = current.soloed

      return next.muted !== undefined || next.soloed !== undefined ? next : null
    })
  }

  const markTrackMixWriteAt = (
    trackId: Track['id'],
    patch: Partial<Record<PendingTrackMixField, boolean>>,
    issuedAt = readMixIssuedAt(),
  ) => {
    if (patch.muted === undefined && patch.soloed === undefined) return
    mixWriteAts.update((current) => {
      const previous = current.get(trackId)

      const nextValue = {
        muted: patch.muted !== undefined ? issuedAt : previous?.muted,
        soloed: patch.soloed !== undefined ? issuedAt : previous?.soloed,
      } satisfies PendingTrackMixWriteAt

      if (previous?.muted === nextValue.muted && previous?.soloed === nextValue.soloed) {
        return current
      }

      const next = new Map(current)
      next.set(trackId, nextValue)

      return next
    })
  }

  const clearTrackMixWriteAt = (
    trackId: Track['id'],
    fields: Partial<Record<PendingTrackMixField, boolean>>,
  ) => {
    if (fields.muted === undefined && fields.soloed === undefined) return
    mixWriteAts.update((current) => {
      const previous = current.get(trackId)

      if (!previous) return current

      const nextValue = {
        muted: fields.muted === undefined && previous.muted !== undefined ? previous.muted : undefined,
        soloed: fields.soloed === undefined && previous.soloed !== undefined ? previous.soloed : undefined,
      } satisfies PendingTrackMixWriteAt

      if (previous.muted === nextValue.muted && previous.soloed === nextValue.soloed) {
        return current
      }

      const next = new Map(current)

      if (nextValue.muted === undefined && nextValue.soloed === undefined) {
        next.delete(trackId)
      } else {
        next.set(trackId, nextValue)
      }

      return next
    })
  }

  const persistLocalTrackRouting = (trackId: Track['id'], routing: LocalTrackRouting) => {
    const localRoutingPatch: LocalMixPatch = {
      sends: routing.sends,
      outputTargetId: routing.outputTargetId ?? null,
    }

    options.localMix.persist(trackId, localRoutingPatch)
  }

  const applyTrackRouting = (trackId: Track['id'], next: LocalTrackRouting, persistLocal = true) => {
    writeQueue.clearScheduledWrite(routingTimers, trackId)
    const track = getTrack(trackId)

    if (!track) return
    const normalized = normalizeTrackRouting(track, next, options.tracks())

    if (persistLocal && !options.canWriteTrack(trackId)) persistLocalTrackRouting(trackId, normalized)
    const previous = sharedRouting.current().get(trackId)

    if (previous && isTrackRoutingEqual(previous, normalized)) return

    sharedRouting.update((current) => {
      if (isTrackRoutingEqual(current.get(trackId) ?? { sends: [], outputTargetId: undefined }, normalized)) {
        return current
      }

      const nextRouting = new Map(current)
      nextRouting.set(trackId, normalized)

      return nextRouting
    })
  }

  const persistTrackRouting = (trackId: Track['id'], routing: LocalTrackRouting, afterWrite?: () => void) => {
    scheduleProjectTrackWrite(routingTimers, trackId, (trackWrites) =>
      trackWrites.setRouting(trackId, routing).catch((error) => {
        sharedRouting.update((current) => {
          const pending = current.get(trackId)

          if (!pending || !isTrackRoutingEqual(pending, routing)) return current
          const nextRouting = new Map(current)
          nextRouting.delete(trackId)

          return nextRouting
        })
        throw error
      }),
      afterWrite,
    )
  }

  const setTrackRouting = (trackId: Track['id'], next: LocalTrackRouting) => {
    const projectId = options.projectId()
    const track = getTrack(trackId)

    if (!track || !options.canWriteTrack(trackId)) return

    const previous = getTrackRoutingSnapshot(trackId)
    const normalized = normalizeTrackRouting(track, next, options.tracks())

    if (isTrackRoutingEqual(previous, normalized)) return

    const refusal = options.recordingTargetLock?.refuseChange([{
      trackId, outputTargetId: normalized.outputTargetId, sends: normalized.sends,
    }])

    if (refusal) {
      options.notify?.(RECORDING_TARGET_LOCKED_BADGE, refusal)

      return
    }

    applyTrackRouting(trackId, normalized, false)
    const localProject = isLocalProject()
    const from = localProject ? (pendingLocalRoutingHistoryFrom.get(trackId) ?? previous) : previous
    let historyVersion = 0

    if (localProject && !pendingLocalRoutingHistoryFrom.has(trackId)) {
      pendingLocalRoutingHistoryFrom.set(trackId, previous)
    }

    if (localProject) {
      historyVersion = (pendingLocalRoutingHistoryVersion.get(trackId) ?? 0) + 1
      pendingLocalRoutingHistoryVersion.set(trackId, historyVersion)
    }

    const pushHistory = () => {
      if (localProject && pendingLocalRoutingHistoryVersion.get(trackId) !== historyVersion) return
      pendingLocalRoutingHistoryFrom.delete(trackId)
      pendingLocalRoutingHistoryVersion.delete(trackId)

      if (!projectId || isTrackRoutingEqual(from, normalized)) return
      options.pushHistory(
        buildTrackRoutingHistoryEntry({
          projectId,
          track,
          tracks: options.tracks(),
          from,
          to: normalized,
        }),
        `track:routing:${trackId}`,
        400,
      )
    }

    persistTrackRouting(trackId, normalized, localProject ? pushHistory : undefined)

    if (!localProject) pushHistory()
  }

  const updateTrackSends = (trackId: Track['id'], sends: TrackSend[]) => {
    const current = getTrackRoutingSnapshot(trackId)
    setTrackRouting(trackId, { ...current, sends })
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
        pendingLocalMixHistory.clear()
      })
    sharedVolumes.set(new Map())
    sharedRouting.set(new Map())
    sharedMix.set(new Map())
    mixWriteAts.set(new Map())
  }))

  createEffect(
    () => retainedTrackIds(),
    (trackIds) => {
      sharedVolumes.update((current) => pruneMapToKeys(current, trackIds))
      sharedRouting.update((current) => pruneMapToKeys(current, trackIds))
      sharedMix.update((current) => pruneMapToKeys(current, trackIds))
      pruneLocalHistoryMap(pendingLocalRoutingHistoryFrom, trackIds)
      pruneLocalHistoryMap(pendingLocalRoutingHistoryVersion, trackIds)
      pruneLocalHistoryMap(pendingLocalVolumeHistoryFrom, trackIds)
      pruneLocalHistoryMap(pendingLocalVolumeHistoryVersion, trackIds)
      pruneLocalHistoryMap(pendingLocalMixHistory, trackIds)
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

  createEffect(() => ({ serverState: options.serverTrackState(), routingTracks: options.tracks(), index: trackIndex() }), ({ serverState, routingTracks, index }) => {
    if (!serverState) return
    sharedRouting.update((current) => {
      let next: Map<Track['id'], LocalTrackRouting> | null = null

      for (const [trackId, routing] of current) {
        const normalized = normalizeTrackRouting(index.trackById.get(trackId), routing, routingTracks)
        const serverValue = serverState.serverRouting.get(trackId)

        if (!serverValue || !isTrackRoutingEqual(serverValue, normalized)) continue

        if (!next) next = new Map(current)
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

  const pendingSharedTrackVolumes = createMemo((previous: Map<Track['id'], number> = new Map()) => {
    const serverState = options.serverTrackState()
    const next = new Map<Track['id'], number>()

    for (const [trackId, volume] of sharedVolumes.signal()) {
      const serverVolume = serverState?.serverVolumes.get(trackId)

      if (serverVolume !== undefined && Math.abs(serverVolume - volume) < 1e-6) {
        continue
      }

      next.set(trackId, volume)
    }

    return reuseMapIfEqual(
      previous,
      next,
      (left, right) => right !== undefined && Math.abs(left - right) < 1e-6,
    )
  })

  const pendingSharedTrackRouting = createMemo((previous: Map<Track['id'], LocalTrackRouting> = new Map()) => {
    const serverState = options.serverTrackState()
    const routingTracks = options.tracks()
    const next = new Map<Track['id'], LocalTrackRouting>()

    for (const [trackId, routing] of sharedRouting.signal()) {
      if (!serverState) {
        next.set(trackId, routing)
        continue
      }

      const normalized = normalizeTrackRouting(trackIndex().trackById.get(trackId), routing, routingTracks)
      const serverValue = serverState.serverRouting.get(trackId)

      if (serverValue && isTrackRoutingEqual(serverValue, normalized)) {
        continue
      }

      next.set(trackId, normalized)
    }

    return reuseMapIfEqual(previous, next, (left, right) => !!right && isTrackRoutingEqual(left, right))
  })

  const pendingSharedTrackMix = createMemo((previous: Map<Track['id'], PendingTrackMixState> = new Map()) => {
    const serverState = options.serverTrackState()
    const next = new Map<Track['id'], PendingTrackMixState>()

    for (const [trackId, mix] of sharedMix.signal()) {
      const nextMix: PendingTrackMixState = {}
      const serverMuted = serverState?.serverMuted.get(trackId)
      const serverSoloed = serverState?.serverSoloed.get(trackId)

      if (mix.muted !== undefined && mix.muted !== serverMuted) {
        nextMix.muted = mix.muted
      }

      if (mix.soloed !== undefined && mix.soloed !== serverSoloed) {
        nextMix.soloed = mix.soloed
      }

      if (nextMix.muted !== undefined || nextMix.soloed !== undefined) {
        next.set(trackId, nextMix)
      }
    }

    return reuseMapIfEqual(previous, next, (left, right) => !!right && isPendingTrackMixStateEqual(left, right))
  })

  onCleanup(() => {
    void flushAllTimers().catch(() => undefined)
    localWrites.cleanup()
  })

  return {
    pendingSharedTrackVolumes,
    pendingSharedTrackRouting,
    pendingSharedTrackMix,
    cancelTrackVolumeWrite: (trackId) => writeQueue.clearScheduledWrite(volumeTimers, trackId),
    cancelTrackRoutingWrite: (trackId) => writeQueue.clearScheduledWrite(routingTimers, trackId),
    cancelTrackMixWrite: (trackId) => writeQueue.clearScheduledWrite(mixTimers, trackId),
    applyTrackVolume,
    applyTrackMixState,
    applyConfirmedTrackMixState,
    applyTrackRouting,
    setTrackVolume,
    handleToggleTrackMute,
    handleToggleTrackSolo,
    updateTrackSends,
    updateTrackOutputTargetId,
  }
}
