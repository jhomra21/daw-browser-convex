import { createEffect, createMemo, onCleanup, untrack } from 'solid-js'

import { isLocalId } from '@daw-browser/shared'
import { createTimelineMixerLocalWrites } from '~/lib/timeline-mixer-local-writes'
import { createTimelineMixerWriteQueue, type ScheduledTrackWrite } from '~/lib/timeline-mixer-write-queue'
import { createTimelineTrackWriteAdapter } from '~/lib/timeline-track-write-adapter'
import { createTimelineTrackIndex } from '@daw-browser/timeline-core/track-index'
import type { LocalMixPatch } from '~/lib/timeline-storage'
import { type PendingTrackMixState, pruneMapToKeys } from '~/lib/timeline-mixer-pending'
import { buildTrackBooleanHistoryEntry, buildTrackPanHistoryEntry, buildTrackVolumeHistoryEntry } from '~/lib/undo/builders'
import type { Track } from '@daw-browser/timeline-core/types'
import {
  createTimelineMixerControllerMap as createControllerMap,
  type PendingLocalTrackMixHistory,
  type PendingTrackMixWriteAt,
  type UseTimelineMixerControllerOptions,
  type UseTimelineMixerControllerReturn,
} from './timeline-mixer-controller-types'
import { createTimelineMixerPendingViews } from './timeline-mixer-pending-views'
import { createPendingTrackMixOps, readMixIssuedAt } from './timeline-mixer-pending-mix'
import { createTimelineMixerRouting } from './timeline-mixer-routing'
import { createWriteVersions, writeVersionKey } from './timeline-mixer-write-versions'
import { createWriteOutcomes, type ObserveWrite } from './timeline-mixer-write-outcome'
import { deleteMissingKeys, readTrackMixSnapshot, readTrackPanSnapshot } from './timeline-mixer-controller-state'

// The controller reads its own pending writes in the same call (snapshots, equality checks), so each map is a plain
// variable it owns; the signal only publishes the map to the memos and effects that derive from it.
export function useTimelineMixerController(
  options: UseTimelineMixerControllerOptions,
): UseTimelineMixerControllerReturn {
  const sharedVolumes = createControllerMap<number>()
  const sharedPans = createControllerMap<number>()
  const sharedMix = createControllerMap<PendingTrackMixState>()
  const mixWriteAts = createControllerMap<PendingTrackMixWriteAt>()
  const volumeVersions = createWriteVersions()
  const panVersions = createWriteVersions()
  const mixVersions = createWriteVersions()
  // Queued writes are followed to their outcome until the controller goes.
  const writeOutcomes = createWriteOutcomes()
  const volumeTimers = new Map<Track['id'], ScheduledTrackWrite>()
  const panTimers = new Map<Track['id'], ScheduledTrackWrite>()
  const mixTimers = new Map<Track['id'], ScheduledTrackWrite>()
  const pendingLocalVolumeHistoryFrom = new Map<Track['id'], number>()
  const pendingLocalVolumeHistoryVersion = new Map<Track['id'], number>()
  const pendingLocalPanHistoryFrom = new Map<Track['id'], number>()
  const pendingLocalPanHistoryVersion = new Map<Track['id'], number>()
  const pendingTrackPanFrom = new Map<Track['id'], number>()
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

    for (const timers of routing.timers) await writeQueue.flushTimers(timers)
    await writeQueue.flushTimers(mixTimers)
  }

  const localWrites = createTimelineMixerLocalWrites(flushAllTimers)

  // Writes can settle after the project switches, so the issuing project is captured here.
  const scheduleProjectTrackWrite = <TResult,>(
    timers: Map<Track['id'], ScheduledTrackWrite>,
    trackId: Track['id'],
    write: (trackWrites: ReturnType<typeof createTimelineTrackWriteAdapter>, observe: ObserveWrite) => Promise<TResult>,
    afterWrite?: () => void,
  ) => {
    const projectId = options.projectId()
    const userId = options.userId()

    const observeWrite = writeOutcomes.issue({ projectId, userId })

    const trackWrites = createTimelineTrackWriteAdapter({
      projectId,
      userId,
      writeLocalTrack: (input) => localWrites.queueLocalTrackUpdate(projectId, input),
    })

    const completion = writeQueue.scheduleTrackWrite(timers, trackId, () => write(trackWrites, observeWrite).then(() => undefined, (cause) => {
      options.onLocalSaveFailed?.(projectId, cause instanceof Error ? cause.message : 'Local mix could not be saved.')
      throw cause
    }), afterWrite)

    options.trackEdit?.(completion)
  }

  const routing = createTimelineMixerRouting({ options, getTrack, trackIndex, isLocalProject, writeQueue, scheduleProjectTrackWrite })

  const { updatePendingTrackMix, clearPendingTrackMixField, markTrackMixWriteAt, clearTrackMixWriteAt } = createPendingTrackMixOps(sharedMix, mixWriteAts)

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

    volumeVersions.touch(trackId)
    sharedVolumes.update((current) => {
      if (current.get(trackId) === volume) return current
      const next = new Map(current)
      next.set(trackId, volume)

      return next
    })
  }

  // A refused write drops its track's overlay entry, unless an edit made since owns it.
  const releaseOwned = <T,>(shared: { update: (fn: (current: Map<Track['id'], T>) => Map<Track['id'], T>) => void }, owned: () => string[], trackId: Track['id']) => {
    if (owned().length === 0) return
    shared.update((current) => {
      if (!current.has(trackId)) return current
      const next = new Map(current)
      next.delete(trackId)

      return next
    })
  }

  const persistTrackVolume = (trackId: Track['id'], volume: number, afterWrite?: () => void) => {
    const owned = volumeVersions.issue([trackId])

    const refused = () => releaseOwned(sharedVolumes, owned, trackId)

    scheduleProjectTrackWrite(volumeTimers, trackId, (trackWrites, observe) =>
      trackWrites.setVolume(trackId, volume).then((result) => {
        observe(result, refused)

        return result
      }).catch((error) => {
        refused()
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

    panVersions.touch(trackId)
    sharedPans.update((current) => {
      if (current.get(trackId) === pan) return current
      const next = new Map(current)
      next.set(trackId, pan)

      return next
    })
  }

  const persistTrackPan = (trackId: Track['id'], pan: number, afterWrite?: () => void) => {
    const owned = panVersions.issue([trackId])

    const refused = () => releaseOwned(sharedPans, owned, trackId)

    scheduleProjectTrackWrite(panTimers, trackId, (trackWrites, observe) =>
      trackWrites.setPan(trackId, pan).then((result) => {
        observe(result, refused)

        return result
      }).catch((error) => {
        refused()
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

    if (patch.muted !== undefined) mixVersions.touch(writeVersionKey(trackId, 'muted'))

    if (patch.soloed !== undefined) mixVersions.touch(writeVersionKey(trackId, 'soloed'))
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

    const carried = [
      ...(muted === undefined ? [] : [writeVersionKey(trackId, 'muted')]),
      ...(soloed === undefined ? [] : [writeVersionKey(trackId, 'soloed')]),
    ]

    // This write carries every pending field again, so an older write no longer owns the ones it shares with it.
    for (const key of carried) mixVersions.touch(key)
    const owned = mixVersions.issue(carried)

    const refused = () => {
      const keys = new Set(owned())

      if (muted !== undefined && keys.has(writeVersionKey(trackId, 'muted'))) clearPendingTrackMixField(trackId, 'muted', muted)

      if (soloed !== undefined && keys.has(writeVersionKey(trackId, 'soloed'))) clearPendingTrackMixField(trackId, 'soloed', soloed)
    }

    scheduleProjectTrackWrite(mixTimers, trackId, (trackWrites, observe) =>
      trackWrites.setMix(trackId, { muted, soloed })
        .then((result) => {
          if (result?.status === 'applied' || result?.status === 'noop') {
            observe(result, refused)

            return
          }

          refused()
          throw new Error('Track mix write was not applied.')
        }).catch((error) => {
          refused()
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

    if (nextPatch.muted !== undefined) mixVersions.touch(writeVersionKey(trackId, 'muted'))

    if (nextPatch.soloed !== undefined) mixVersions.touch(writeVersionKey(trackId, 'soloed'))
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
        routing.clearHistory()
        pendingLocalVolumeHistoryFrom.clear()
        pendingLocalVolumeHistoryVersion.clear()
        pendingLocalPanHistoryFrom.clear()
        pendingLocalPanHistoryVersion.clear()
        pendingTrackPanFrom.clear()
        pendingLocalMixHistory.clear()
      })
    sharedVolumes.set(new Map())
    sharedPans.set(new Map())
    writeOutcomes.dispose()
    routing.clearPending()
    sharedMix.set(new Map())
    mixWriteAts.set(new Map())
  }))

  createEffect(
    () => retainedTrackIds(),
    (trackIds) => {
      sharedVolumes.update((current) => pruneMapToKeys(current, trackIds))
      sharedPans.update((current) => pruneMapToKeys(current, trackIds))
      routing.prune(trackIds)
      sharedMix.update((current) => pruneMapToKeys(current, trackIds))
      deleteMissingKeys(pendingLocalVolumeHistoryFrom, trackIds)
      deleteMissingKeys(pendingLocalVolumeHistoryVersion, trackIds)
      deleteMissingKeys(pendingLocalPanHistoryFrom, trackIds)
      deleteMissingKeys(pendingLocalPanHistoryVersion, trackIds)
      deleteMissingKeys(pendingTrackPanFrom, trackIds)
      deleteMissingKeys(pendingLocalMixHistory, trackIds)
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
    sharedRouting: routing.pending,
    sharedMix: sharedMix.signal,
  })

  onCleanup(() => {
    writeOutcomes.dispose()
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
    cancelTrackRoutingWrite: routing.cancelWrite,
    cancelTrackMixWrite: (trackId) => writeQueue.clearScheduledWrite(mixTimers, trackId),
    applyTrackVolume,
    applyTrackPan,
    applyTrackMixState,
    applyConfirmedTrackMixState,
    applyTrackRouting: routing.applyTrackRouting,
    applyTrackSend: routing.applyTrackSend,
    setTrackVolume,
    setTrackPan,
    handleToggleTrackMute,
    handleToggleTrackSolo,
    previewTrackSendAmount: routing.previewTrackSendAmount,
    cancelTrackSendAmount: routing.cancelTrackSendAmount,
    updateTrackSendAmount: routing.updateTrackSendAmount,
    updateTrackOutputTargetId: routing.updateTrackOutputTargetId,
  }
}
