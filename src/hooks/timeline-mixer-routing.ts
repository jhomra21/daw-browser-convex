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
  type ServerTrackState,
  type UseTimelineMixerControllerOptions,
} from './timeline-mixer-controller-types'
import { deleteMissingKeys, readTrackRoutingSnapshot } from './timeline-mixer-controller-state'
import { changedRouting, markOwnRouting, type OwnRouting, settlePendingRouting } from './timeline-mixer-pending-sends'
import { createWriteLedger, writeLedgerKey } from './timeline-mixer-write-ledger'
import type { ObserveWrite } from './timeline-mixer-write-outcome'

type SendGesture = { targetId: Track['id']; start?: TrackSend }

const withSend = (routing: LocalTrackRouting, targetId: Track['id'], send?: TrackSend): LocalTrackRouting => ({
  ...routing,
  sends: [...routing.sends.filter((entry) => entry.targetId !== targetId), ...(send ? [send] : [])],
})

const sendTimerKey = (trackId: Track['id'], targetId: Track['id']) => `${trackId}\u0000${targetId}`

const outputKey = (trackId: Track['id']) => writeLedgerKey(trackId, 'output')
const sendKey = (trackId: Track['id'], targetId: Track['id']) => writeLedgerKey(trackId, `send:${targetId}`)

const ownKeys = (trackId: Track['id'], own: OwnRouting) => [
  ...(own.output ? [outputKey(trackId)] : []),
  ...[...own.sends].map((targetId) => sendKey(trackId, targetId)),
]

type RoutingDeps = {
  options: UseTimelineMixerControllerOptions
  getTrack: (trackId: Track['id']) => Track | undefined
  trackIndex: () => { trackById: Map<Track['id'], Track> }
  isLocalProject: () => boolean
  writeQueue: ReturnType<typeof createTimelineMixerWriteQueue<Track['id']>>
  scheduleProjectTrackWrite: (
    timers: Map<Track['id'], ScheduledTrackWrite>,
    trackId: Track['id'],
    write: (trackWrites: ReturnType<typeof createTimelineTrackWriteAdapter>, observe: ObserveWrite) => Promise<void | JsonValue>,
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
  // The send as it was when a gesture started: previews overwrite the pending routing, so the commit and a cancel read
  // it here (a send dragged to 0 leaves the routing, and its tap with it).
  const pendingSendGesture = new Map<Track['id'], SendGesture>()
  const pendingOwnRouting = new Map<Track['id'], OwnRouting>()
  const ledger = createWriteLedger()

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
    const changed = changedRouting(shown, normalized)

    for (const key of ownKeys(trackId, changed)) ledger.touch(key)
    pendingOwnRouting.set(trackId, markOwnRouting(pendingOwnRouting.get(trackId), changed))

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

    const own = pendingOwnRouting.get(trackId)
    const write = ledger.issue(perSend ? [sendKey(trackId, send.targetId)] : own ? ownKeys(trackId, own) : [])

    // A refused write leaves nothing to wait for: the server's value shows again at once.
    const refused = () => {
      const owned = new Set(write.owned())
      const released = own && { output: owned.has(outputKey(trackId)), sends: new Set([...own.sends].filter((targetId) => owned.has(sendKey(trackId, targetId)))) }

      if (released) sharedRouting.update((current) => reconcile(current, [trackId], () => released))
    }

    scheduleProjectTrackWrite(timers, timerKey, (trackWrites, observe) =>
      (perSend ? trackWrites.setSendAmount(trackId, send.targetId, send.amount, send.tap) : trackWrites.setRouting(trackId, routing)).then((result) => {
        observe(result, { applied: write.accepted, refused })

        return result
      }).catch((error) => {
        refused()
        throw error
      }),
      afterWrite,
    )
  }

  const setTrackRouting = (trackId: Track['id'], next: LocalTrackRouting, send?: SendChange) => {
    const projectId = options.projectId()
    const track = getTrack(trackId)

    if (!track || !options.canWriteTrack(trackId)) return

    const gesture = pendingSendGesture.get(trackId)
    const current = getTrackRoutingSnapshot(trackId)
    // A gesture's history covers its own send only, so a collaborator's change to the others is not part of it.
    const previous = gesture ? withSend(current, gesture.targetId, gesture.start) : current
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

    // A send ends the output run: its entry is pushed now, so a later output edit starts from the routing with the send.
    if (localProject && send && pendingLocalRoutingHistoryFrom.has(trackId)) routingTimers.get(trackId)?.afterWrite?.()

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
    let pushed = false

    const afterWrite = localProject ? () => {
      if (pushed) return
      pushed = true
      replaced?.()
      pushHistory()
    } : undefined

    persistTrackRouting(trackId, normalized, afterWrite, send)

    if (!localProject) pushHistory()
  }

  const routingWithSendAmount = (trackId: Track['id'], targetId: Track['id'], amount: number): LocalTrackRouting => {
    const gesture = pendingSendGesture.get(trackId)
    const current = getTrackRoutingSnapshot(trackId)
    const tap = (gesture?.targetId === targetId ? gesture.start : current.sends.find((send) => send.targetId === targetId))?.tap

    return withSend(current, targetId, { targetId, amount, tap })
  }

  // An undo shows its one send over the routing as it is now, keeping a collaborator's change to the others.
  const applyTrackSend = (trackId: Track['id'], send: SendChange) => {
    stagePendingRouting(trackId, withSend(getTrackRoutingSnapshot(trackId), send.targetId, send))
  }

  const previewTrackSendAmount = (trackId: Track['id'], targetId: Track['id'], amount: number) => {
    if (!getTrack(trackId) || !options.canWriteTrack(trackId)) return

    if (pendingSendGesture.get(trackId)?.targetId !== targetId) {
      pendingSendGesture.set(trackId, {
        targetId,
        start: getTrackRoutingSnapshot(trackId).sends.find((send) => send.targetId === targetId),
      })
    }

    stagePendingRouting(trackId, routingWithSendAmount(trackId, targetId, amount))
  }

  const cancelTrackSendAmount = (trackId: Track['id']) => {
    const gesture = pendingSendGesture.get(trackId)
    pendingSendGesture.delete(trackId)

    if (!gesture) return
    stagePendingRouting(trackId, withSend(getTrackRoutingSnapshot(trackId), gesture.targetId, gesture.start))
  }

  // The cloud patches this one send, so a collaborator's change to another send of the track is kept. It sends no tap:
  // the server keeps the one the send has, and a collaborator's newer tap stays.
  const updateTrackSendAmount = (trackId: Track['id'], targetId: Track['id'], amount: number) => {
    setTrackRouting(trackId, routingWithSendAmount(trackId, targetId, amount), { targetId, amount })
  }

  const updateTrackOutputTargetId = (trackId: Track['id'], outputTargetId?: Track['id']) => {
    const current = getTrackRoutingSnapshot(trackId)
    setTrackRouting(trackId, { ...current, outputTargetId })
  }

  // Drops what the server now holds, or what a finished write leaves to it, from the pending routing of these tracks.
  const reconcile = (
    current: Map<Track['id'], LocalTrackRouting>,
    trackIds: Iterable<Track['id']>,
    finishedOf: (trackId: Track['id'], own: OwnRouting) => OwnRouting,
  ) => {
    const serverState = options.serverTrackState()

    if (!serverState) return current
    const routingTracks = options.tracks()
    const index = trackIndex()
    let next: Map<Track['id'], LocalTrackRouting> | null = null

    for (const trackId of trackIds) {
      const routing = current.get(trackId)

      const serverValue = serverState.serverRouting.get(trackId)

      if (!routing || !serverValue) continue
      const normalized = normalizeTrackRouting(index.trackById.get(trackId), routing, routingTracks)
      const own = pendingOwnRouting.get(trackId)
      const settled = own && settlePendingRouting(normalized, serverValue, own, finishedOf(trackId, own))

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
  }

  // A finished write settles at the first server snapshot after it; a track list change re-reads the same snapshot.
  let reconciledSnapshot: ServerTrackState | null = null

  createEffect(() => ({ serverState: options.serverTrackState(), routingTracks: options.tracks(), index: trackIndex() }), ({ serverState }) => {
    if (!serverState) return
    const isNewSnapshot = serverState !== reconciledSnapshot
    reconciledSnapshot = serverState

    sharedRouting.update((current) => reconcile(current, current.keys(), (trackId, own) => ({
      output: isNewSnapshot && own.output && ledger.consume(outputKey(trackId)),
      sends: new Set([...own.sends].filter((targetId) => isNewSnapshot && ledger.consume(sendKey(trackId, targetId)))),
    })))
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
      ledger.reset()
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
