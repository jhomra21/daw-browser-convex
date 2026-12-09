import { createEffect, createSignal, onCleanup, type Accessor } from 'solid-js'

import type { convexApi, convexClient } from '~/lib/convex'
import { loadLocalHistory, saveLocalHistory } from '~/lib/local-history'
import { isLocalId } from '@daw-browser/shared'
import type { PlaybackAcceptanceObserver } from '~/lib/desktop/acceptance-observer'
import { registerPendingLocalProjectWriteFlusher } from '~/lib/local-project-pending-writes'
import {
  buildOptimisticGrantScopeKey,
  readOptimisticGrantScope,
  type OptimisticGrantScope,
} from '~/lib/optimistic-grant-scope'
import { loadHistory, saveHistory, type LocalMixPatch } from '~/lib/timeline-storage'
import { createUndoManager, type UndoManager } from '~/lib/undo/manager'
import type { HistoryEntry, PersistedHistory } from '~/lib/undo/types'
import { execRedo, execUndo } from '~/lib/undo/exec'
import { undoFailureReason } from '~/lib/undo/failure-reason'
import { RECORDING_TARGET_LOCKED_BADGE, type RecordingTargetLock } from '~/lib/track-recording-target'
import { createProjectControlClient } from '~/lib/project-control-client'
import {
  applyTrackMixStateInHistoryModel,
  applyTrackPanInHistoryModel,
  applyTrackPatchInHistoryModel,
  applySendInHistoryModel,
  applyTrackRoutingInHistoryModel,
  applyTrackVolumeInHistoryModel,
  cloneHistoryTracks,
  commitClipAudioWarpInHistoryModel,
  commitClipFadesInHistoryModel,
  commitClipMidiInHistoryModel,
  commitClipMovesInHistoryModel,
  commitClipTimingInHistoryModel,
  insertClipIntoHistoryModel,
  insertTrackIntoHistoryModel,
  removeClipsFromHistoryModel,
  removeTrackFromHistoryModel,
} from '~/lib/undo/history-model'
import type { Track } from '@daw-browser/timeline-core/types'
import {
  attachClipDeletionRecoveriesToHistory,
  flushPendingSharedOutboxHistoryUpdates,
  registerSharedOutboxHistoryHandler,
} from '~/lib/shared-outbox-history'

export type TimelineHistoryActions = Parameters<typeof execUndo>[1]['actions']

type UseTimelineHistoryOptions = {
  acceptance?: PlaybackAcceptanceObserver
  projectId: Accessor<string>
  userId: Accessor<string>
  // The project tempo: stamps a cloud entry no writer stamped, and is what replay converts a stamped entry to.
  bpm?: Accessor<number>
  getTracks: () => Track[]
  convexClient: typeof convexClient
  convexApi: typeof convexApi
  replayInstanceEffectParams?: Parameters<typeof execUndo>[1]['replayInstanceEffectParams']
  reserveInstanceEffectEdit?: Parameters<typeof execUndo>[1]['reserveInstanceEffectEdit']
  releaseInstanceEffectEdit?: Parameters<typeof execUndo>[1]['releaseInstanceEffectEdit']
  ensureClipBuffer?: (clipId: string, sampleUrl?: string) => Promise<void>
  grantTrackWrite: (trackId: Track['id'] | null | undefined, scope?: OptimisticGrantScope | null) => void
  grantClipWrite: (clipId: string | null | undefined, scope?: OptimisticGrantScope | null) => void
  persistLocalMix: (projectId: string, trackId: Track['id'], patch: LocalMixPatch) => void
  getActions: () => TimelineHistoryActions
  recordingTargetLock?: RecordingTargetLock
  notify?: (title: string, message: string) => void
  // A short, non-blocking message for a replay that finished but left something as is.
  notice?: (message: string) => void
  // The replay of each direction; the product uses exec.ts.
  replay?: { undo: typeof execUndo; redo: typeof execRedo }
  // Undo and redo of a mapping edit change the project's mappings; the Mapping Browser reads them again.
  onMidiMappingsChanged?: () => void
  // Undo and redo of a VST3 insert or delete change the plug-ins the native graph plays.
  onExternalDevicesChanged?: () => void
}

export type TrackEdit = <T>(edit: Promise<T>) => Promise<T>

type UseTimelineHistoryReturn = {
  pushHistory: (entry: HistoryEntry, mergeKey?: string, mergeWindowMs?: number) => void
  // Registers an edit whose history entry is pushed once it has saved: Undo and Redo wait for it, however it ends.
  trackEdit: TrackEdit
  handleUndo: () => Promise<void>
  handleRedo: () => Promise<void>
  canUndo: Accessor<boolean>
  canRedo: Accessor<boolean>
}

type HistoryScopeContext = {
  manager: UndoManager
  tracks: Track[]
  pendingRun: Promise<void>
  pendingLocalHistorySave: Promise<void>
  unregisterLocalHistoryFlusher?: () => void
  hydratedFromLocalDb?: boolean
  pendingLocalHistoryState?: PersistedHistory
}

const mergeLocalHistoryState = (
  persisted: PersistedHistory,
  pending: PersistedHistory,
): PersistedHistory => {
  const seen = new Set(persisted.undo.map((entry) => JSON.stringify(entry)))

  const pendingUndo = pending.undo.filter((entry) => {
    const key = JSON.stringify(entry)

    if (seen.has(key)) return false
    seen.add(key)

    return true
  })

  return {
    undo: [...persisted.undo, ...pendingUndo].slice(-50),
    redo: pending.redo,
  }
}

export function useTimelineHistory(
  options: UseTimelineHistoryOptions,
): UseTimelineHistoryReturn {
  const scopeContexts = new Map<string, HistoryScopeContext>()
  const [historyCanUndo, setHistoryCanUndo] = createSignal(false)
  const [canRedo, setCanRedo] = createSignal(false)
  const [pendingEditCount, setPendingEditCount] = createSignal(0)

  const publishAvailability = (manager?: UndoManager) => {
    setHistoryCanUndo(manager?.canUndo() ?? false)
    setCanRedo(manager?.canRedo() ?? false)
  }

  const readCurrentScope = () => readOptimisticGrantScope({
    projectId: options.projectId(),
    userId: isLocalId('project', options.projectId()) ? 'local' : options.userId(),
  })

  const readCurrentScopeKey = () => {
    const scope = readCurrentScope()

    return scope ? buildOptimisticGrantScopeKey(scope) : null
  }

  const saveLocalHistoryInOrder = (context: HistoryScopeContext, projectId: string, state: PersistedHistory) => {
    context.pendingLocalHistorySave = context.pendingLocalHistorySave
      .catch(() => undefined)
      .then(() => saveLocalHistory(projectId, state))
    void context.pendingLocalHistorySave.catch(() => undefined)
  }

  const getScopeContext = (scope: OptimisticGrantScope) => {
    const scopeKey = buildOptimisticGrantScopeKey(scope)
    const existing = scopeContexts.get(scopeKey)

    if (existing) return existing

    const localProject = isLocalId('project', scope.projectId)
    let hydrating = false

    const manager = createUndoManager({
      onChange: (state) => {
        if (scopeKey === readCurrentScopeKey()) publishAvailability(manager)

        if (hydrating) return

        if (localProject) {
          const context = scopeContexts.get(scopeKey)

          if (context && !context.hydratedFromLocalDb) {
            context.pendingLocalHistoryState = state

            return
          }

          if (!context) {
            void saveLocalHistory(scope.projectId, state)

            return
          }

          saveLocalHistoryInOrder(context, scope.projectId, state)

          return
        }

        saveHistory(scope, state)
      },
    })

    if (!localProject) {
      try {
        hydrating = true
        manager.hydrate(loadHistory(scope))
      } catch {}
    }

    hydrating = false

    const context: HistoryScopeContext = {
      manager,
      tracks: [],
      pendingRun: Promise.resolve(),
      pendingLocalHistorySave: Promise.resolve(),
    }

    scopeContexts.set(scopeKey, context)

    if (localProject) {
      context.unregisterLocalHistoryFlusher = registerPendingLocalProjectWriteFlusher(
        'history',
        scope.projectId,
        () => context.pendingLocalHistorySave,
      )
      void loadLocalHistory(scope.projectId)
        .then((state) => {
          if (context.hydratedFromLocalDb) return
          const pendingState = context.pendingLocalHistoryState
          hydrating = true

          if (state && pendingState) {
            const merged = mergeLocalHistoryState(state, pendingState)
            manager.hydrate(merged)
            saveLocalHistoryInOrder(context, scope.projectId, merged)
          } else if (state) {
            manager.hydrate(state)
          } else if (pendingState) {
            manager.hydrate(pendingState)
            saveLocalHistoryInOrder(context, scope.projectId, pendingState)
          }

          context.pendingLocalHistoryState = undefined
          hydrating = false
          context.hydratedFromLocalDb = true
        })
        .catch(() => {
          const pendingState = context.pendingLocalHistoryState

          if (pendingState) saveLocalHistoryInOrder(context, scope.projectId, pendingState)
          context.pendingLocalHistoryState = undefined
          context.hydratedFromLocalDb = true
        })
    }

    return context
  }

  const runVisibleAction = (
    scopeKey: string,
    callback: () => void,
  ) => {
    if (readCurrentScopeKey() !== scopeKey) return
    callback()
  }

  const pushHistory = (entry: HistoryEntry, mergeKey?: string, mergeWindowMs?: number) => {
    const scope = readCurrentScope()

    if (!scope || scope.projectId !== entry.projectId) return
    // A writer that sent a basis stamps its entry with it; the tempo now is only the fallback for the rest. A local project needs no stamp.
    const basisTempoBpm = isLocalId('project', scope.projectId) ? undefined : entry.basisTempoBpm ?? options.bpm?.()
    getScopeContext(scope).manager.push(basisTempoBpm === entry.basisTempoBpm ? entry : { ...entry, basisTempoBpm }, mergeKey, mergeWindowMs)
    flushPendingSharedOutboxHistoryUpdates()
  }

  const pendingEdits = new Set<Promise<unknown>>()

  const trackEdit: TrackEdit = (edit) => {
    pendingEdits.add(edit)
    setPendingEditCount((count) => count + 1)
    void edit.finally(() => {
      pendingEdits.delete(edit)
      setPendingEditCount((count) => count - 1)
    }).catch(() => undefined)

    return edit
  }

  const settlePendingEdits = async () => {
    while (pendingEdits.size > 0) await Promise.allSettled(pendingEdits)
  }

  const unregisterSharedOutboxHistory = registerSharedOutboxHistoryHandler((update) => {
    if (update.kind === 'entry') {
      if (update.entry.projectId !== options.projectId()) return false
      pushHistory(update.entry)

      return true
    }

    if (update.projectId !== options.projectId()) return false
    const scope = readCurrentScope()

    if (!scope || scope.projectId !== update.projectId || scope.userId !== update.userId) return false

    return getScopeContext(scope).manager.mutate((history) => (
      attachClipDeletionRecoveriesToHistory(
        history,
        update.operationId,
        update.recoveryIdsBySourceClipId,
      )
    ))
  })

  onCleanup(unregisterSharedOutboxHistory)

  const runHistoryAction = (
    mode: 'undo' | 'redo',
    executor: typeof execUndo | typeof execRedo,
  ) => {
    const scope = readCurrentScope()

    if (!scope) return Promise.resolve()
    const context = getScopeContext(scope)
    const scopeKey = buildOptimisticGrantScopeKey(scope)
    options.acceptance?.ui(mode === 'undo' ? 'ui-undo' : 'ui-redo', () => scopeKey)

    const run = async () => {
      await settlePendingEdits()
      const manager = context.manager

      if (mode === 'undo' && !manager.canUndo()) return

      if (mode === 'redo' && !manager.canRedo()) return

      const entry = mode === 'undo' ? manager.reserveUndo() : manager.reserveRedo()

      if (!entry) return

      try {
        const refusal = options.recordingTargetLock?.refuseHistory(entry, mode)

        if (refusal) {
          if (mode === 'undo') manager.restoreUndo(entry)
          else manager.restoreRedo(entry)
          options.notify?.(RECORDING_TARGET_LOCKED_BADGE, refusal)

          return
        }

        const initializeDeleteOperationId = (candidate: HistoryEntry): boolean => {
          if (candidate.type === 'section-edit') {
            return candidate.data.entries.reduce(
              (changed, child) => initializeDeleteOperationId(child) || changed,
              false,
            )
          }

          if (candidate.type === 'control-range-delete') {
            if (mode === 'undo' && !candidate.data.restoreOperationId) {
              candidate.data.restoreOperationId = crypto.randomUUID()

              return true
            }

            if (mode === 'redo' && !candidate.data.deleteOperationId) {
              candidate.data.deleteOperationId = crypto.randomUUID()

              return true
            }

            return false
          }

          if (isLocalId('project', scope.projectId)) return false

          if (mode === 'undo' && candidate.type === 'clip-create' && !candidate.data.clip.deleteOperationId) {
            candidate.data.clip.deleteOperationId = crypto.randomUUID()

            return true
          }

          if (mode === 'redo' && candidate.type === 'clip-delete' && !candidate.data.deleteOperationId) {
            candidate.data.deleteOperationId = crypto.randomUUID()

            return true
          }

          return false
        }

        manager.mutate(() => initializeDeleteOperationId(entry))

        const sourceActions = options.getActions()
        const workingTracks = cloneHistoryTracks(context.tracks)

        const actions: TimelineHistoryActions = {
          insertLocalTrack: (track, index) => {
            insertTrackIntoHistoryModel(workingTracks, track, index)
            runVisibleAction(scopeKey, () => sourceActions.insertLocalTrack(track, index))
          },
          removeLocalTrack: (trackId) => {
            removeTrackFromHistoryModel(workingTracks, trackId)
            runVisibleAction(scopeKey, () => sourceActions.removeLocalTrack(trackId))
          },
          insertLocalClip: (trackId, clip) => {
            insertClipIntoHistoryModel(workingTracks, trackId, clip)
            runVisibleAction(scopeKey, () => sourceActions.insertLocalClip(trackId, clip))
          },
          replaceLocalClip: (trackId, clip) => {
            insertClipIntoHistoryModel(workingTracks, trackId, clip)
            runVisibleAction(scopeKey, () => sourceActions.replaceLocalClip(trackId, clip))
          },
          removeLocalClips: (clipIds) => {
            removeClipsFromHistoryModel(workingTracks, clipIds)
            runVisibleAction(scopeKey, () => sourceActions.removeLocalClips(clipIds))
          },
          commitClipMoves: (moves) => {
            commitClipMovesInHistoryModel(workingTracks, moves)
            runVisibleAction(scopeKey, () => sourceActions.commitClipMoves(moves))
          },
          commitClipTiming: (clipId, patch) => {
            commitClipTimingInHistoryModel(workingTracks, clipId, patch)
            runVisibleAction(scopeKey, () => sourceActions.commitClipTiming(clipId, patch))
          },
          commitClipAudioWarp: (clipId, audioWarp) => {
            commitClipAudioWarpInHistoryModel(workingTracks, clipId, audioWarp)
            runVisibleAction(scopeKey, () => sourceActions.commitClipAudioWarp(clipId, audioWarp))
          },
          commitClipFades: (clipId, fades) => {
            commitClipFadesInHistoryModel(workingTracks, clipId, fades)
            runVisibleAction(scopeKey, () => sourceActions.commitClipFades(clipId, fades))
          },
          commitClipMidi: (clipId, midi) => {
            commitClipMidiInHistoryModel(workingTracks, clipId, midi)
            runVisibleAction(scopeKey, () => sourceActions.commitClipMidi(clipId, midi))
          },
          rescheduleChangedClips: (clipIds) => {
            runVisibleAction(scopeKey, () => sourceActions.rescheduleChangedClips(clipIds))
          },
          pauseTimelineFollow: () => {
            runVisibleAction(scopeKey, () => sourceActions.pauseTimelineFollow?.())
          },
          refreshLocalTimeline: () => (
            readCurrentScopeKey() === scopeKey
              ? sourceActions.refreshLocalTimeline?.() ?? Promise.resolve()
              : Promise.resolve()
          ),
          cancelTrackVolumeWrite: (trackId) => {
            runVisibleAction(scopeKey, () => sourceActions.cancelTrackVolumeWrite(trackId))
          },
          cancelTrackPanWrite: (trackId) => {
            runVisibleAction(scopeKey, () => sourceActions.cancelTrackPanWrite?.(trackId))
          },
          cancelTrackRoutingWrite: (trackId, sendTargetId) => {
            runVisibleAction(scopeKey, () => sourceActions.cancelTrackRoutingWrite(trackId, sendTargetId))
          },
          cancelTrackMixWrite: (trackId) => {
            runVisibleAction(scopeKey, () => sourceActions.cancelTrackMixWrite(trackId))
          },
          applyTrackVolume: (trackId, volume, scopeValue) => {
            applyTrackVolumeInHistoryModel(workingTracks, trackId, volume)
            runVisibleAction(scopeKey, () => sourceActions.applyTrackVolume(trackId, volume, scopeValue))
          },
          applyTrackPan: (trackId, pan, scopeValue) => {
            applyTrackPanInHistoryModel(workingTracks, trackId, pan)
            runVisibleAction(scopeKey, () => sourceActions.applyTrackPan?.(trackId, pan, scopeValue))
          },
          applyTrackMixState: (trackId, patch, scopeValue) => {
            applyTrackMixStateInHistoryModel(workingTracks, trackId, patch)
            runVisibleAction(scopeKey, () => sourceActions.applyTrackMixState(trackId, patch, scopeValue))
          },
          applyTrackRouting: (trackId, routing) => {
            applyTrackRoutingInHistoryModel(workingTracks, trackId, routing)
            runVisibleAction(scopeKey, () => sourceActions.applyTrackRouting(trackId, routing))
          },
          applyTrackSend: (trackId, send) => {
            applySendInHistoryModel(workingTracks, trackId, send)
            runVisibleAction(scopeKey, () => sourceActions.applyTrackSend?.(trackId, send))
          },
          applyTrackPatch: (trackId, patch) => {
            applyTrackPatchInHistoryModel(workingTracks, trackId, patch)
            runVisibleAction(scopeKey, () => sourceActions.applyTrackPatch(trackId, patch))
          },
          applyAutomationEnvelope: (envelope, targetKey) => {
            runVisibleAction(scopeKey, () => sourceActions.applyAutomationEnvelope(envelope, targetKey))
          },
          applyProjectTempo: (change) => (
            readCurrentScopeKey() === scopeKey ? sourceActions.applyProjectTempo?.(change) : undefined
          ),
        }

        const outcome = await executor(entry, {
          convexClient: options.convexClient,
          convexApi: options.convexApi,
          getTracks: () => workingTracks,
          getHistoryEntries: () => {
            const currentSnapshot = manager.snapshot()

            return [...currentSnapshot.undo, ...currentSnapshot.redo]
          },
          projectId: scope.projectId,
          userId: scope.userId,
          persistLocalMix: options.persistLocalMix,
          getBpm: options.bpm,
          isCurrentScope: () => readCurrentScopeKey() === scopeKey,
          replayInstanceEffectParams: options.replayInstanceEffectParams,
          reserveInstanceEffectEdit: options.reserveInstanceEffectEdit,
          releaseInstanceEffectEdit: options.releaseInstanceEffectEdit,
          ensureClipBuffer: options.ensureClipBuffer,
          grantTrackWrite: options.grantTrackWrite,
          grantClipWrite: options.grantClipWrite,
          persistHistory: () => { manager.mutate(() => true) },
          refuseStep: (child) => options.recordingTargetLock?.refuseHistory(child, mode),
          controlClient: createProjectControlClient({
            projectId: scope.projectId,
            userId: scope.userId,
            convexClient: options.convexClient,
            convexApi: options.convexApi,
          }),
          actions,
        })

        context.tracks = workingTracks

        if (entry.type === 'midi-mapping-change') options.onMidiMappingsChanged?.()

        if (entry.type === 'external-device-change') options.onExternalDevicesChanged?.()

        if (!outcome.applied) {
          manager.dropReserved(entry)
          options.notice?.(`Nothing of yours left to ${mode}: someone else changed everything in this step.`)

          return
        }

        if (mode === 'undo') manager.completeUndo(entry)
        else manager.completeRedo(entry)

        if (outcome.skipped.length > 0) {
          options.notice?.(`${mode === 'undo' ? 'Undone' : 'Redone'}. Left as is because someone else changed it: ${outcome.skipped.join(', ')}.`)
        }
      } catch (error) {
        if (mode === 'undo') manager.restoreUndo(entry)
        else manager.restoreRedo(entry)
        console.error(`[Timeline] ${mode} failed`, error)
        options.notify?.(mode === 'undo' ? 'Undo failed' : 'Redo failed', undoFailureReason(error, mode))
      }
    }

    const nextRun = context.pendingRun
      .catch(() => {})
      .then(run)

    context.pendingRun = nextRun

    return nextRun
  }

  const handleUndo = () => runHistoryAction('undo', options.replay?.undo ?? execUndo)

  const handleRedo = () => runHistoryAction('redo', options.replay?.redo ?? execRedo)

  createEffect(
    () => {
      const scope = readCurrentScope()
      const tracks = options.getTracks()

      return { scope, tracks }
    },
    ({ scope, tracks }) => {
      if (!scope) {
        publishAvailability()

        return
      }

      const context = getScopeContext(scope)
      context.tracks = cloneHistoryTracks(tracks)
      publishAvailability(context.manager)
    },
  )

  onCleanup(() => {
    for (const context of scopeContexts.values()) {
      context.unregisterLocalHistoryFlusher?.()
    }
  })

  return {
    pushHistory,
    trackEdit,
    handleUndo,
    handleRedo,
    canUndo: () => historyCanUndo() || pendingEditCount() > 0,
    canRedo,
  }
}
