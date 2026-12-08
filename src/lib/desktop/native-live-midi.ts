import { serializeNativeInstrumentEvents } from "@daw-browser/audio-engine/native-host-wire"
import type { NativeInstrumentEvent } from "@daw-browser/audio-engine/native-host-wire"
import type { AudioCoreGraphSnapshot } from "@daw-browser/audio-core-contract"
import { portableExpressionValueValid, type PortableExpressionKind } from "@daw-browser/audio-engine/portable-frame-scheduling"
import { liveNoteId } from "~/lib/live-note-id"
import type { LivePlaybackSnapshot } from "~/lib/live-playback-snapshot"
import type { DesktopBridge } from "~/types/desktop-bridge"

export type NativeLiveMidiNoteHandle = {
  backend: "native"
  trackId: string
  pitch: number
  noteId: number
}

type LiveNoteReadiness = {
  promise: Promise<void>
  released: boolean
  releaseSongSec: number | undefined
  force: boolean
  releaseType: "live-note-off" | "live-note-cancel"
  noteOnQueued: boolean
  releaseQueued: boolean
}

type NativeLiveMidiHost = {
  bridge: { session: Pick<NonNullable<DesktopBridge["audioHost"]>["session"], "queueInstrumentEvents"> } | undefined
  // The controller's facts as they stand now.
  state: () => {
    hostLost: boolean
    livePreviewActive: boolean
    sampleRate: number
    transportEpoch: number
    preparedTracks: LivePlaybackSnapshot["tracks"] | undefined
    preparedNodes: AudioCoreGraphSnapshot["nodes"] | undefined
  }
  observeControl: <T>(operation: Promise<T>) => Promise<T>
  ensureLivePreview: (playheadSec: number) => Promise<string>
  // The transport frame of a song position, while the running transport's frames are the song's own.
  transportFrameAt: (songSec: number) => number | undefined
}

const maxHostFrame = 0xffff_ffff

// Live MIDI notes played into the native session, and the one ordered queue their events and the transport's release
// events travel through.
export const createNativeLiveMidi = (host: NativeLiveMidiHost) => {
  let nextLiveNoteId = 1
  let nextLiveEventSequence = 1_000_000
  let liveInstrumentQueueGeneration = 0
  let liveInstrumentEventTail = Promise.resolve()
  const liveNoteReadiness = new Map<number, LiveNoteReadiness>()
  const releasedLiveNoteHandles = new WeakSet<NativeLiveMidiNoteHandle>()
  let liveMidiTailOwned = false
  const resetListeners = new Set<() => void>()

  const hostFrame = (songSec: number | undefined) => {
    const frame = songSec === undefined ? undefined : host.transportFrameAt(songSec)

    return frame !== undefined && Number.isSafeInteger(frame) && frame > 0 && frame <= maxHostFrame ? frame : 0
  }

  const queueLiveInstrumentEvent = (event: NativeInstrumentEvent) => {
    const bridge = host.bridge

    const live = () => {
      const now = host.state()

      return !now.hostLost && now.livePreviewActive && now.sampleRate !== 0
    }

    if (!bridge || !live()) return Promise.resolve(false)
    const generation = liveInstrumentQueueGeneration
    const bytes = serializeNativeInstrumentEvents(host.state().transportEpoch, [event])

    const queued = liveInstrumentEventTail.then(async () => {
      if (generation !== liveInstrumentQueueGeneration || !live()) return false

      try {
        const reply = await host.observeControl(bridge.session.queueInstrumentEvents(bytes))

        // One lost live event is dropped: the session keeps playing and the next event is sent.
        if (!reply.ok && generation === liveInstrumentQueueGeneration) console.error("[native-live-midi] the host refused a live event", reply.error)

        return reply.ok
      } catch (error: unknown) {
        if (generation === liveInstrumentQueueGeneration && host.state().livePreviewActive) console.error("[native-live-midi] a live event could not be sent", error)

        return false
      }
    }).catch(() => undefined)

    liveInstrumentEventTail = queued.then(() => undefined)

    return queued
  }

  const endNote = (handle: NativeLiveMidiNoteHandle, type: LiveNoteReadiness["releaseType"], force: boolean, songSec?: number) => {
    if (handle.backend !== "native" || !host.bridge) return

    if (releasedLiveNoteHandles.has(handle)) return
    releasedLiveNoteHandles.add(handle)
    const readiness = liveNoteReadiness.get(handle.noteId)

    if (readiness) {
      readiness.released = true
      readiness.releaseSongSec = songSec
      readiness.force = force
      readiness.releaseType = type
      void readiness.promise

      return
    }

    if (!host.state().livePreviewActive) return
    void queueLiveInstrumentEvent({
      nodeId: handle.trackId,
      noteId: handle.noteId,
      sequence: nextLiveEventSequence++,
      frameOffset: hostFrame(songSec),
      type,
      channel: 0,
      note: handle.pitch,
      value: 0,
    })
  }

  return {
    queueEvent: queueLiveInstrumentEvent,
    nextEventSequence: () => nextLiveEventSequence++,
    lastEventSequence: () => nextLiveEventSequence - 1,
    // Events queued before now are dropped when their turn comes.
    supersedeEvents: () => { liveInstrumentQueueGeneration += 1 },
    // As above, and later events no longer wait for the dropped ones.
    restartQueue: () => {
      liveInstrumentQueueGeneration += 1
      liveInstrumentEventTail = Promise.resolve()
    },
    // The session ended: its notes are gone with it.
    reset: () => {
      for (const listener of resetListeners) listener()
      liveNoteReadiness.clear()
      liveMidiTailOwned = false
    },
    hasTails: () => liveMidiTailOwned,
    subscribeReset: (listener: () => void) => {
      resetListeners.add(listener)

      return () => resetListeners.delete(listener)
    },
    // `songSec` places the note on a song position: the host holds a live event until its transport frame, in
    // the block that frame falls in. Without it, or with the transport stopped, the event plays at once.
    startNote: (note: {
      trackId: string
      pitch: number
      velocity: number
      playheadSec?: number
      songSec?: number
    }): NativeLiveMidiNoteHandle | undefined => {
      if (!host.bridge || host.state().hostLost || !Number.isInteger(note.pitch) || note.pitch < 0 || note.pitch > 127
        || !Number.isFinite(note.velocity) || note.velocity < 0 || note.velocity > 1) return undefined
      const { preparedTracks, preparedNodes } = host.state()

      if (preparedTracks && !preparedTracks.some((track) => track.id === note.trackId)) {
        return undefined
      }

      if (preparedNodes && !preparedNodes.some((node) => (
        node.id === note.trackId && node.kind === "instrument"
      ))) {
        return undefined
      }

      const noteId = liveNoteId(nextLiveNoteId++)
      const wasReady = host.state().livePreviewActive

      const queueNoteOn = () => queueLiveInstrumentEvent({
          nodeId: note.trackId,
          noteId,
          sequence: nextLiveEventSequence++,
          frameOffset: hostFrame(note.songSec),
          type: "live-note-on",
          channel: 0,
          note: note.pitch,
          value: note.velocity,
        })

      const readiness: LiveNoteReadiness = {
        promise: Promise.resolve(),
        released: false,
        force: false,
        releaseType: "live-note-off",
        noteOnQueued: false,
        releaseQueued: false,
        releaseSongSec: undefined,
      }

      const queueRelease = () => {
        if (!readiness.noteOnQueued || readiness.releaseQueued) return
        readiness.releaseQueued = true
        void queueLiveInstrumentEvent({
          nodeId: note.trackId,
          noteId,
          sequence: nextLiveEventSequence++,
          frameOffset: hostFrame(readiness.releaseSongSec),
          type: readiness.releaseType,
          channel: 0,
          note: note.pitch,
          value: 0,
        }).finally(() => {
          liveNoteReadiness.delete(noteId)
        })
      }

      const queueAfterPreparation = async (result: string) => {
        const { preparedTracks: tracks, preparedNodes: nodes } = host.state()
        const instrument = nodes?.find((node) => node.id === note.trackId)?.instrument

        if (
          result !== "started"
          || readiness.force
          || (!wasReady && instrument?.kind !== "synth")
          || !tracks?.some((track) => track.id === note.trackId)
          || !nodes?.some((node) => (
            node.id === note.trackId && node.kind === "instrument"
          ))
        ) {
          liveNoteReadiness.delete(noteId)

          return
        }

        readiness.noteOnQueued = (await queueNoteOn()) === true

        if (readiness.noteOnQueued) liveMidiTailOwned = true

        if (readiness.released && readiness.noteOnQueued) queueRelease()
        else liveNoteReadiness.delete(noteId)
      }

      readiness.promise = (host.state().livePreviewActive
        ? queueAfterPreparation("started")
        : host.ensureLivePreview(note.playheadSec ?? 0).then(queueAfterPreparation)
      ).catch(() => {
        liveNoteReadiness.delete(noteId)
      })
      liveNoteReadiness.set(noteId, readiness)

      return { backend: "native", trackId: note.trackId, pitch: note.pitch, noteId }
    },
    // Moves the instrument, or one live note (`note`), like a hardware wheel or pressure. A note still waiting for the host
    // gets it after its note-on; a note the host no longer sounds ignores it.
    sendExpression: (expression: {
      trackId: string
      kind: PortableExpressionKind
      value: number
      note?: NativeLiveMidiNoteHandle
      songSec?: number
    }) => {
      if (!host.bridge || !portableExpressionValueValid(expression.kind, expression.value)) return
      const pending = expression.note ? liveNoteReadiness.get(expression.note.noteId)?.promise : undefined

      const send = () => queueLiveInstrumentEvent({
        nodeId: expression.trackId,
        noteId: expression.note?.noteId ?? 0,
        sequence: nextLiveEventSequence++,
        frameOffset: hostFrame(expression.songSec),
        type: expression.kind,
        channel: 0,
        note: 0,
        value: expression.value,
      })

      if (pending) void pending.then(send)
      else void send()
    },
    releaseNote: (handle: NativeLiveMidiNoteHandle, force = false, songSec?: number) => endNote(handle, "live-note-off", force, songSec),
    // The note-off of a note the host rendered; one it still holds for its frame, or has not been sent, never sounds.
    cancelNote: (handle: NativeLiveMidiNoteHandle) => endNote(handle, "live-note-cancel", true),
  }
}
