import { portableExpressionValueValid, type PortableExpressionKind } from "@daw-browser/audio-engine/portable-frame-scheduling"
import type { AudioCoreGraphSnapshot } from "@daw-browser/audio-core-contract"
import type { PortableWasmInstrumentEvent } from "@daw-browser/audio-engine/portable-wasm-protocol"
import { resolveGraphProcessor } from "@daw-browser/audio-engine/mixer/resolve-graph-processor"
import type { LivePlaybackTransport } from "~/lib/live-playback-snapshot"
import { mixerTargetOfLiveInstance, type LiveProcessorControl, type LiveProcessorControlRequest, type LiveProcessorControlResult } from "~/lib/live-processor-control"
/* oxlint-disable eslint/no-restricted-imports -- the live-parameter rules stay in the desktop mapper until the batch that owns the certification-pinned playback files moves it */
import { isLiveParameterChange, nativeBuiltInLiveStateCovered } from "~/lib/desktop/native-built-in-parameter-mapper"
import { isLiveEventOnlyInstrumentChange, movedInstrumentParameters } from "@daw-browser/audio-engine/instrument-live-state"
/* oxlint-enable eslint/no-restricted-imports */
import { normalizeTrackInstrumentParams, parseJsonValue, type TrackInstrumentParams } from "@daw-browser/shared"
import type { PortableSession } from "~/lib/portable-paged-sources"
import { liveNoteId } from "~/lib/live-note-id"
import type { PortableLiveNoteHandle, PortableLiveNoteState, PortableControllerContext } from "~/lib/portable-playback-state"
import type { PlaybackStart } from "~/lib/portable-playback-start"

// The shortest a note that waited for its session sounds: both events cross to the audio thread after their frames are
// computed, and a note-off already gone on arrival would play in the note-on's block and leave no sound.
const MIN_LATE_LIVE_NOTE_SEC = 0.05

// The core instance and parameter targets a live parameter request names: a processor, or a node's mixer (its fader).
const resolveLiveParameterTarget = (graph: AudioCoreGraphSnapshot, instanceId: string) => {
  const mixerTargetId = mixerTargetOfLiveInstance(instanceId)

  if (mixerTargetId !== undefined) {
    const mixerNodeId = mixerTargetId === "master" ? graph.masterNodeId : mixerTargetId
    const mixer = graph.nodes.find((node) => node.id === mixerNodeId)?.mixer

    return mixer && { instanceId: mixer.instanceId, parameterTargets: new Map((mixer.parameterTargets ?? []).map((entry) => [entry.id, entry.target])) }
  }

  const processor = resolveGraphProcessor(graph, instanceId)

  return processor && { instanceId: processor.processor.instanceId, parameterTargets: processor.parameterTargets }
}

export const createPlaybackLive = ({ input, playback }: PortableControllerContext, starting: PlaybackStart) => {
  const { ensurePrepared } = starting

const rememberInstrumentParameters = (targetId: string, instrument: TrackInstrumentParams) => {
    if (!playback.activeSnapshot) return
    const trackFx = playback.activeSnapshot.mixer.fx.trackFx ?? {}
    playback.activeSnapshot = { ...playback.activeSnapshot, mixer: { ...playback.activeSnapshot.mixer,
      fx: { ...playback.activeSnapshot.mixer.fx, trackFx: { ...trackFx, [targetId]: { ...trackFx[targetId], instrument } } } } }
  }

const queueLiveProcessorControl = async (
    request: LiveProcessorControlRequest,
  ): Promise<LiveProcessorControlResult> => {
    // A start in flight may have compiled before this edit: it reaches the session that start commits.
    if (!playback.active && playback.pendingStart) await playback.pendingStart.catch(() => undefined)

    // An adoption publish decides which revision the worklet plays; a send waits for its answer.
    if (playback.adoptionPublish) await playback.adoptionPublish

    if (!playback.active || playback.activeRevision === undefined || playback.activeGraph === undefined) {
      return { accepted: false, reason: "unprepared" }
    }

    if (request.revision !== undefined && request.revision !== playback.activeRevision
      || request.epoch !== undefined && request.epoch !== playback.epoch) {
      return { accepted: false, reason: "stale" }
    }

    const snapshot = playback.activeSnapshot

    const instrumentEntry = Object.entries(snapshot?.mixer.fx.trackFx ?? {})
      .find(([, fx]) => fx.instrument?.instanceId === request.instanceId)

    if (snapshot && instrumentEntry) {
      const session = playback.active
      const node = playback.activeGraph.nodes.find((entry) => entry.id === instrumentEntry[0])

      if (!node?.instrument || node.instrument.kind === "drum-rack" || !session.queueInstrumentEvents) return { accepted: false, reason: "unsupported" }
      // The live events carry every parameter the core has a setter for; every other change to the instrument reaches the session
      // through the published configuration of the next adoption, so it stays out of the prepared snapshot until then.
      const prepared = instrumentEntry[1].instrument
      const edited = request.edit && normalizeTrackInstrumentParams(parseJsonValue(request.edit.content.params) ?? null)

      if (request.edit && !(prepared && edited
        && isLiveParameterChange({ targetId: node.id, effect: "instrument", from: prepared, to: edited }, snapshot.bpm))) {
        return { accepted: false, reason: "unsupported" }
      }

      // The request carries the instrument's whole state; only what the edit moved is sent, so a knob left alone keeps the
      // value an automation lane holds for it and the worklet's live replay cache holds one entry per move.
      const moved = prepared && edited ? movedInstrumentParameters(prepared, edited) : undefined
      const values = moved ? request.values.filter((value) => moved.has(value.parameterId)) : request.values

      if (values.length === 0) {
        const sequence = ++playback.nextLiveProcessorSequence

        return { accepted: true, sequence, appliedSequence: sequence }
      }

      const targets = new Map(node.instrument.parameterTargets.map((entry) => [entry.id, entry.target]))

      const events = values.map((value) => {
        const target = targets.get(value.parameterId)

        return target === undefined || !Number.isFinite(value.value) ? undefined : {
          nodeId: node.id, type: "parameter", noteId: 1, sequence: ++playback.nextLiveProcessorSequence,
          frame: 0, channel: 0, note: target, value: value.value,
        } satisfies PortableWasmInstrumentEvent
      })

      if (events.some((event) => event === undefined)) return { accepted: false, reason: "unsupported" }
      const revision = playback.activeRevision
      const deliveryEpoch = playback.epoch
      const sequence = playback.nextLiveProcessorSequence
      const settled = Promise.withResolvers<void>()
      playback.liveInstrumentSends.add(settled.promise)

      try {
        const acceptedEvents = events.flatMap(event => event === undefined ? [] : [event])
        await session.queueInstrumentEvents(deliveryEpoch, acceptedEvents, { revision, sequence })

        if (playback.active !== session || playback.activeRevision !== revision || playback.epoch !== deliveryEpoch) return { accepted: false, reason: "stale" }

        // The session now plays the edit; the prepared snapshot follows, so the release announce finds nothing to rebuild.
        if (edited && prepared && isLiveEventOnlyInstrumentChange(prepared, edited)) rememberInstrumentParameters(node.id, edited)

        return { accepted: true, sequence, appliedSequence: sequence }
      } catch (error) {
        return { accepted: false, reason: "bridge-error", error: String(error) }
      } finally {
        playback.liveInstrumentSends.delete(settled.promise)
        settled.resolve()
      }
    }

    if (!playback.active.queueProcessorEvents) return { accepted: false, reason: "unsupported" }
    const processor = mixerTargetOfLiveInstance(request.instanceId) === undefined ? resolveGraphProcessor(playback.activeGraph, request.instanceId) : undefined
    const live = resolveLiveParameterTarget(playback.activeGraph, request.instanceId)

    if (!live) return { accepted: false, reason: "unsupported" }

    if (request.edit) {
      if (!processor) return { accepted: false, reason: "unsupported" }
      const targetId = processor.node.id === playback.activeGraph.masterNodeId ? "master" : processor.node.id

      const installed = (targetId === "master" ? playback.activeSnapshot?.mixer.fx.masterFxInstances
        : playback.activeSnapshot?.mixer.fx.trackFx?.[targetId]?.instances)?.find(instance => instance.id === request.instanceId)

      const timing = request.edit.content.timing
      const values = Object.fromEntries(request.values.map(value => [value.parameterId, value.value]))

      if (!installed || !timing || request.edit.target.nodeId !== targetId
        || request.edit.target.kindId !== processor.processor.kindId
        || !nativeBuiltInLiveStateCovered({ enabled: !processor.processor.bypassed, input: installed }, timing, values)) {
        return { accepted: false, reason: "unsupported" }
      }
    }

    const events = request.values.map((value) => {
      const target = live.parameterTargets.get(value.parameterId)

      return target === undefined || !Number.isFinite(value.value)
        ? undefined
        : {
            processorInstanceId: live.instanceId,
            parameterTarget: target,
            frameOffset: 0,
            value: value.value,
          }
    })

    if (events.some((event) => event === undefined)) return { accepted: false, reason: "unsupported" }
    const sequence = Math.max(playback.nextLiveProcessorSequence + 1, request.sequence ?? 0)
    playback.nextLiveProcessorSequence = sequence

    try {
      await playback.active.queueProcessorEvents(
        playback.activeRevision,
        playback.epoch,
        sequence,
        events.flatMap((event) => event === undefined ? [] : [event]),
      )

      return { accepted: true, sequence, appliedSequence: sequence }
    } catch (error) {
      return { accepted: false, reason: "bridge-error", error: error instanceof Error ? error.message : String(error) }
    }
  }

const liveProcessorControl: LiveProcessorControl = {
    preview: queueLiveProcessorControl,
    flush: queueLiveProcessorControl,
    reenableAutomation: async (instanceId, parameterIds, revision, transportEpoch) => {
      if (playback.adoptionPublish) await playback.adoptionPublish

      if (revision !== playback.activeRevision || transportEpoch !== playback.epoch) return { accepted: false, reason: "stale" }

      if (!playback.active || !playback.active.reenableProcessorAutomation) return { accepted: false, reason: "unsupported" }
      const live = playback.activeGraph === undefined ? undefined : resolveLiveParameterTarget(playback.activeGraph, instanceId)

      if (!live || parameterIds.some((parameterId) => !live.parameterTargets.has(parameterId))) {
        return { accepted: false, reason: "unsupported" }
      }

      const targets = parameterIds.map((parameterId) => live.parameterTargets.get(parameterId))
        .filter((target): target is number => target !== undefined)

      const sequence = ++playback.nextLiveProcessorSequence

      try {
        await playback.active.reenableProcessorAutomation(revision, transportEpoch, live.instanceId, targets)

        return { accepted: true, sequence, appliedSequence: sequence }
      } catch (error) {
        return { accepted: false, reason: "bridge-error", error: error instanceof Error ? error.message : String(error) }
      }
    },
  }

const reenableProcessorAutomation = async (
    instanceId: string,
    parameterIds: readonly string[],
  ): Promise<LiveProcessorControlResult> => {
    if (playback.adoptionPublish) await playback.adoptionPublish

    if (playback.activeRevision === undefined || playback.activeGraph === undefined) {
      return { accepted: false, reason: "unprepared" }
    }

    return liveProcessorControl.reenableAutomation(instanceId, parameterIds, playback.activeRevision, playback.epoch)
  }

const isInstrument = (trackId: string) => playback.activeGraph?.nodes.some((node) => node.id === trackId && node.kind === "instrument") === true

// A locate in flight has posted its epoch to the host before `epoch` follows; events wait for it.
  const settledSeeks = async () => {
    let tail: Promise<unknown>

    do {
      tail = playback.seekTail
      await tail
    } while (tail !== playback.seekTail)
  }

const enqueueLiveNote = (work: () => Promise<void>) => {
    playback.liveNoteTail = playback.liveNoteTail.then(async () => {
      try {
        await work()
      } catch (error) {
        input.reportFault?.(error instanceof Error ? error.message : "A live note could not be played.")
      }
    })
  }

// The host holds an instrument event until the render block that contains its frame, and plays one already gone at the
  // start of the next block. `when` (seconds on the context clock) becomes the context frame the host counts blocks on;
  // a note with no time is immediate, which is frame 0.
  const liveFrame = (when: number | undefined) => {
    const context = input.getAudioContext()

    return when === undefined || !context ? 0 : Math.max(Math.round(when * context.sampleRate), 0)
  }

const postLiveNoteEvent = (session: PortableSession, handle: PortableLiveNoteHandle, type: "note-on" | "note-off" | "note-cancel", value: number, when: number | undefined) =>
    session.queueInstrumentEvents?.(playback.epoch, [{
      nodeId: handle.trackId, noteId: handle.noteId, sequence: playback.nextLiveNoteSequence++,
      frame: liveFrame(when), type, channel: 0, note: handle.pitch, value,
    }])

// Moves the instrument, or one live note, at `when`. An expression for a note waits behind that note's own note-on in the live
  // tail and is dropped once the note is released or a locate has ended it.
  const sendLiveExpression = (expression: { trackId: string; kind: PortableExpressionKind; value: number; note?: PortableLiveNoteHandle; when?: number }) => {
    if (!portableExpressionValueValid(expression.kind, expression.value)) return

    enqueueLiveNote(async () => {
      await settledSeeks()
      const session = playback.active
      const sent = expression.note ? playback.liveNotes.get(expression.note)?.sent : undefined

      if (!session || !isInstrument(expression.trackId) || (expression.note && (sent?.session !== session || sent.epoch !== playback.epoch))) return
      await session.queueInstrumentEvents?.(playback.epoch, [{
        nodeId: expression.trackId, noteId: expression.note?.noteId ?? 0, sequence: playback.nextLiveNoteSequence++,
        frame: liveFrame(expression.when), type: expression.kind, channel: 0, note: 0, value: expression.value,
      }])
    })
  }

// Readies the paused session ahead of the first note; a session or a start in flight already is that.
  const prepareLiveNotes = (transport: LivePlaybackTransport) => {
    if (playback.active || playback.pendingStart) return
    void (async () => {
      try {
        await ensurePrepared(transport)
      } catch (error) {
        input.reportFault?.(error instanceof Error ? error.message : "The paused session could not be prepared.")
      }
    })()
  }

// `transport` prepares the paused session when none exists; with a session or a start in flight it is not used.
  // `when` is the note's audio time in seconds on the context clock.
  const startLiveNote = (note: { trackId: string; pitch: number; velocity: number; when?: number; transport?: LivePlaybackTransport }): PortableLiveNoteHandle | undefined => {
    if (!Number.isInteger(note.pitch) || note.pitch < 0 || note.pitch > 127 || !(note.velocity >= 0 && note.velocity <= 1)) return undefined

    if (!playback.active && !playback.pendingStart && !note.transport) return undefined

    if (playback.activeGraph && !isInstrument(note.trackId)) return undefined
    const handle: PortableLiveNoteHandle = { backend: "portable", trackId: note.trackId, pitch: note.pitch, noteId: liveNoteId(playback.nextLiveNoteId++) }
    const state: PortableLiveNoteState = { cancelled: false, released: false, requestedAt: note.when ?? input.getAudioContext()?.currentTime }
    playback.liveNotes.set(handle, state)

    enqueueLiveNote(async () => {
      const waitsForSession = !playback.active

      if (waitsForSession) await (playback.pendingStart ?? (note.transport ? ensurePrepared(note.transport) : undefined))
      await settledSeeks()
      const session = playback.active

      if (state.cancelled || !session || !isInstrument(note.trackId)) {
        playback.liveNotes.delete(handle)

        return
      }

      const sentEpoch = playback.epoch
      const currentTime = input.getAudioContext()?.currentTime

      if (waitsForSession && state.requestedAt !== undefined && currentTime !== undefined) state.startedAt = Math.max(state.requestedAt, currentTime)
      await postLiveNoteEvent(session, handle, "note-on", note.velocity, state.startedAt ?? note.when)
      state.sent = { session, epoch: sentEpoch }
    })

    return handle
  }

// `force` drops a note whose note-on has not been sent yet instead of sending it and releasing it at once. A "note-cancel" also
  // drops one the host holds for its frame, and is the note-off of one the host already rendered.
  const endLiveNote = (handle: PortableLiveNoteHandle, type: "note-off" | "note-cancel", force: boolean, when?: number) => {
    const state = playback.liveNotes.get(handle)

    if (!state || state.released) return
    state.released = true

    if (force) state.cancelled = true
    const releasedAt = when ?? input.getAudioContext()?.currentTime

    if (!state.sent && state.requestedAt !== undefined && releasedAt !== undefined) state.playedSec = Math.max(releasedAt - state.requestedAt, MIN_LATE_LIVE_NOTE_SEC)

    enqueueLiveNote(async () => {
      playback.liveNotes.delete(handle)
      await settledSeeks()
      const sent = state.sent

      if (sent && playback.active === sent.session && playback.epoch === sent.epoch) {
        const offAt = state.startedAt !== undefined && state.playedSec !== undefined ? state.startedAt + state.playedSec : when

        await postLiveNoteEvent(sent.session, handle, type, 0, type === "note-cancel" ? undefined : offAt)
      }
    })
  }

const releaseLiveNote = (handle: PortableLiveNoteHandle, force = false, when?: number) => endLiveNote(handle, "note-off", force, when)
const cancelLiveNote = (handle: PortableLiveNoteHandle) => endLiveNote(handle, "note-cancel", true)

  return { prepareLiveNotes, startLiveNote, releaseLiveNote, cancelLiveNote, sendLiveExpression, rememberInstrumentParameters, liveProcessorControl, reenableProcessorAutomation }
}
