import { createEffect } from 'solid-js'

import type { JsonValue } from '@daw-browser/shared'
import { normalizeTrackRouting } from '@daw-browser/timeline-core/track-routing'
import type { Track, TrackSend } from '@daw-browser/timeline-core/types'
import type { ScheduledTrackWrite, createTimelineMixerWriteQueue } from '~/lib/timeline-mixer-write-queue'
import type { createTimelineTrackWriteAdapter } from '~/lib/timeline-track-write-adapter'
import type { LocalMixPatch } from '~/lib/timeline-storage'
import { pruneMapToKeys } from '~/lib/timeline-mixer-pending'
import { buildTrackRoutingHistoryEntry } from '~/lib/undo/builders'
import { isTrackRoutingEqual, type SendChange } from '~/lib/track-routing-state'
import { RECORDING_TARGET_LOCKED_BADGE } from '~/lib/track-recording-target'
import {
  createTimelineMixerControllerMap as createControllerMap,
  type LocalTrackRouting,
  type UseTimelineMixerControllerOptions,
} from './timeline-mixer-controller-types'
import { deleteMissingKeys, readTrackRoutingSnapshot } from './timeline-mixer-controller-state'
import { markOwnRouting, type OwnRouting, settlePendingRouting } from './timeline-mixer-pending-sends'

type SendGesture = { from: LocalTrackRouting; targetId: Track['id']; tap: TrackSend['tap'] }

const sendTimerKey = (trackId: Track['id'], targetId: Track['id']) => `${trackId}\u0000${targetId}`

type RoutingDeps = {
  options: UseTimelineMixerControllerOptions
  getTrack: (trackId: Track['id']) => Track | undefined
  trackIndex: () => { trackById: Map<Track['id'], Track> }
  isLocalProject: () => boolean
  writeQueue: ReturnType<typeof createTimelineMixerWriteQueue<Track['id']>>
  scheduleProjectTrackWrite: (
    timers: Map<Track['id'], ScheduledTrackWrite>,
    trackId: Track['id'],
    write: (trackWrites: ReturnType<typeof createTimelineTrackWriteAdapter>) => Promise<void | JsonValue>,
    afterWrite?: () => void,
  ) => void
}

// A track's routing (output and sends) while its writes are pending: what the client shows over the server's, the
// timers that write it, and the undo bookkeeping of local saves. The controller reads these maps in the same call, so
// each is a plain variable the module owns; the signal only publishes the pending routing.
export function createTimelineMixerRouting({ options, getTrack, trackIndex, isLocalProject, writeQueue, scheduleProjectTrackWrite }: RoutingDeps) {
  const sharedRouting = createControllerMap<LocalTrackRouting>()
  const routingTimers = new Map<Track['id'], ScheduledTrackWrite>()
  const sendTimers = new Map<string, ScheduledTrackWrite>()
  const pendingLocalRoutingHistoryFrom = new Map<Track['id'], LocalTrackRouting>()
  const pendingLocalRoutingHistoryVersion = new Map<Track['id'], number>()
  // What a send gesture started from: previews overwrite the pending routing, so the commit reads the routing and the
  // send's tap here (a send dragged to 0 leaves the routing, and its tap with it).
  const pendingSendGesture = new Map<Track['id'], SendGesture>()
  const pendingOwnRouting = new Map<Track['id'], OwnRouting>()

  const getTrackRoutingSnapshot = (trackId: Track['id']): LocalTrackRouting => {
    return readTrackRoutingSnapshot({
      trackId,
      track: getTrack(trackId),
      local: options.localMix.byTrackId()[trackId],
      pending: sharedRouting.current(),
    })
  }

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

  return {
    pending: sharedRouting.signal,
    timers: [routingTimers, sendTimers],
    clearPending: () => sharedRouting.set(new Map()),
    clearHistory: () => {
      pendingLocalRoutingHistoryFrom.clear()
      pendingLocalRoutingHistoryVersion.clear()
      pendingSendGesture.clear()
      pendingOwnRouting.clear()
    },
    prune: (trackIds: Set<Track['id']>) => {
      sharedRouting.update((current) => pruneMapToKeys(current, trackIds))
      deleteMissingKeys(pendingLocalRoutingHistoryFrom, trackIds)
      deleteMissingKeys(pendingLocalRoutingHistoryVersion, trackIds)
      deleteMissingKeys(pendingSendGesture, trackIds)
      deleteMissingKeys(pendingOwnRouting, trackIds)
    },
    cancelWrite: (trackId: Track['id'], sendTargetId?: Track['id']) => {
      if (sendTargetId) return writeQueue.clearScheduledWrite(sendTimers, sendTimerKey(trackId, sendTargetId))
      writeQueue.clearScheduledWrite(routingTimers, trackId)
      clearSendTimers(trackId)
    },
    applyTrackRouting,
    applyTrackSend,
    previewTrackSendAmount,
    cancelTrackSendAmount,
    updateTrackSendAmount,
    updateTrackOutputTargetId,
  }
}
