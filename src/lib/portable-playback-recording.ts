import {
  portableWasmPagedPageFrames,
  portableWasmPagedSlotCount,
  portableWasmProtocolVersion,
} from "@daw-browser/audio-engine/portable-wasm-protocol"
import { RECORDER_BLOCK_FRAMES, RECORDER_MAX_QUEUED_BLOCKS } from "@daw-browser/audio-engine/recording-protocol"
import type { LivePlaybackTransport } from "~/lib/live-playback-snapshot"
import { createPortableRecordingWriter } from "~/lib/recording/portable-recording-writer"
import { preparedSession } from "~/lib/portable-playback-assets"
import { requiredPagedPagePlan, pagedCapacityError } from "~/lib/portable-paged-sources"
import type { PortableSession } from "~/lib/portable-paged-sources"
import { type PortableRecordingDiagnostics, type PortableRecordingSession, deferred, portablePagedPreparationCapacity, type PortableControllerContext, safeProjectGeneration } from "~/lib/portable-playback-state"
import type { SessionLifecycle } from "~/lib/portable-playback-session"

const portableRecordingControlTimeoutMs = 2_000

const boundedControl = <T>(promise: Promise<T>, message: string) => new Promise<T>((resolve, reject) => {
  // Control acknowledgements are bounded so a lost worklet cannot leave input
  // monitoring or MediaStream resources active indefinitely.
  const deadline = setTimeout(() => reject(new Error(message)), portableRecordingControlTimeoutMs)
  promise.then((value) => {
    clearTimeout(deadline)
    resolve(value)
  }, (cause: unknown) => {
    clearTimeout(deadline)
    reject(cause)
  })
})

export const createPlaybackRecording = ({ input, playback }: PortableControllerContext, lifecycle: SessionLifecycle) => {
  const { releaseExpiredPreparations, compileSnapshot, failRecording, clearRecording } = lifecycle

const ensureRecordingRefreshCapacity = async (playbackSession: PortableSession) => {
    if (playback.activePreparations.length === 0) return
    const context = input.getAudioContext()
    const baselineSchedule = playback.activeFrameSchedule
    const baselineScheduleRange = playback.activeScheduleRange

    if (!context || !baselineSchedule || !baselineScheduleRange || playback.activeRevision === undefined || !playback.activeGraph) {
      throw new Error("Portable recording requires an active schedule.")
    }

    await releaseExpiredPreparations(playbackSession, playback.positionFrame)
    const projectGeneration = input.getProjectGeneration?.() ?? 0

    const transport: LivePlaybackTransport = {
      ...(playback.activeTransport ?? {
        state: "playing",
        playheadSec: playback.positionFrame / context.sampleRate,
        loopEnabled: false,
        loopStartSec: 0,
        loopEndSec: 0,
      }),
      state: "playing",
      playheadSec: playback.positionFrame / context.sampleRate,
    }

    const compilation = await compileSnapshot(transport)

    if (
      !compilation.supported
      || compilation.snapshot.transport.loopEnabled
      || compilation.snapshot.revision !== playback.activeRevision
    ) {
      throw new Error("Portable recording is unavailable because playback requires a schedule rebuild.")
    }

    const pageFrames = portableWasmPagedPageFrames
    const extensionStartFrame = baselineScheduleRange.endFrame

    const minimum = preparedSession(
      compilation.snapshot,
      context.sampleRate,
      playback.epoch,
      safeProjectGeneration(projectGeneration),
      (extensionStartFrame - playback.positionFrame + pageFrames) / context.sampleRate,
      playback.activeSourceSequence + 1,
      playback.activePreparedStretchAssets,
      extensionStartFrame / context.sampleRate,
      playback.activeOrdinaryDescriptors,
    )

    if (!minimum.supported) {
      throw new Error("Portable recording is unavailable because its minimum continuation horizon is unsupported.")
    }

    const continuationSources = minimum.sources.filter((source) => source.startFrame >= extensionStartFrame)

    const plan = requiredPagedPagePlan(
      continuationSources,
      playback.activePreparedStretchAssets,
      playback.activeOrdinaryDescriptors,
    )

    if (!plan) throw new Error("Portable recording is unavailable because a continuation source range is invalid.")

    const capacityError = pagedCapacityError({
      pageCount: new Set([
        ...playback.activePreparations.flatMap((preparation) => preparation.pageKeys),
        ...plan.pageKeys,
      ]).size,
      pageCapacity: playbackSession.pagedCapabilities?.slotCount ?? portableWasmPagedSlotCount,
      preparationCount: plan.preparationCount,
      preparationCapacity: playbackSession.pagedCapabilities?.preparationCount ?? portablePagedPreparationCapacity,
      baselinePreparationCount: playback.activePreparations.length,
    })

    if (capacityError) {
      throw new Error(`Portable recording is unavailable: ${capacityError.message}`)
    }
  }

const startRecording = async (recordingInput: {
    appSessionId: string
    stream: MediaStream
    layout: "mono" | "stereo"
    inputChannel: number
    gain: number
    polarity: 1 | -1
    monitoring: boolean
    punchStartFrame: number
    punchEndFrame?: number
    onDiagnostics?: (diagnostics: PortableRecordingDiagnostics) => void
    onFailure?: (error: Error) => void
  }) => {
    const playbackSession = playback.active
    const context = input.getAudioContext()

    if (!playbackSession || !playback.playing || !context || playback.recording) throw new Error("Portable playback is not active for recording.")
    const track = recordingInput.stream.getAudioTracks()[0]

    if (!track || track.readyState === "ended") throw new Error("Portable recording input is unavailable.")
    const channelCount = recordingInput.layout === "stereo" ? 2 : 1

    const inputChannels = channelCount === 2
      ? [recordingInput.inputChannel, recordingInput.inputChannel + 1]
      : [recordingInput.inputChannel]

    const availableChannels = Math.min(track.getSettings().channelCount ?? 1, 2)

    if (inputChannels.some((channel) => channel < 0 || channel >= availableChannels)) {
      throw new Error("Selected portable recording input channels are unavailable.")
    }

    await ensureRecordingRefreshCapacity(playbackSession)
    const numericSessionId = playback.nextRecordingSessionId
    playback.nextRecordingSessionId += 1
    let latestDiagnostics: PortableRecordingDiagnostics | undefined
    let writerQueuedFrames = 0
    let coreDrainPending = false
    let requestNextDrain = () => {}

    const writer = (input.createRecordingWriter ?? createPortableRecordingWriter)({
      generation: playback.epoch,
      sessionId: recordingInput.appSessionId,
      sampleRate: context.sampleRate,
      channelCount,
      onQueuedFrames: (queuedFrames) => {
        writerQueuedFrames = queuedFrames
        recordingInput.onDiagnostics?.({
          version: portableWasmProtocolVersion,
          type: "recording-capture-diagnostics",
          generation: playback.epoch,
          sessionId: numericSessionId,
          capturedFrames: latestDiagnostics?.capturedFrames ?? 0,
          droppedFrames: latestDiagnostics?.droppedFrames ?? 0,
          droppedBlocks: latestDiagnostics?.droppedBlocks ?? 0,
          availableBlocks: latestDiagnostics?.availableBlocks ?? 0,
          queuedBlocks: Math.ceil(queuedFrames / RECORDER_BLOCK_FRAMES),
          rms: latestDiagnostics?.rms ?? 0,
          peak: latestDiagnostics?.peak ?? 0,
          fatal: false,
          active: true,
        })
        requestNextDrain()
      },
    })

    const source = context.createMediaStreamSource(recordingInput.stream)
    const configured = deferred<number>()
    const finalized = deferred<void>()
    const cancelled = deferred<void>()

    const session: PortableRecordingSession = {
      numericSessionId,
      source,
      disconnectInput: () => undefined,
      unsubscribeStatus: () => undefined,
      unsubscribeTrack: () => undefined,
      writer,
      configured,
      finalized,
      cancelled,
      onFailure: recordingInput.onFailure,
      phase: "configuring",
      configurationPending: false,
      terminal: false,
    }

    requestNextDrain = () => {
      if (playback.recording === session && session.phase !== "cancelling" && coreDrainPending
        && writerQueuedFrames < RECORDER_BLOCK_FRAMES * RECORDER_MAX_QUEUED_BLOCKS) {
        coreDrainPending = false
        playbackSession.postRecordingControl({ version: portableWasmProtocolVersion, type: "recording-capture-drain" })
      }
    }

    session.unsubscribeStatus = playbackSession.onRecordingStatus((message) => {
      if (!("generation" in message) || !("sessionId" in message)
        || message.generation !== playback.epoch || message.sessionId !== numericSessionId) return

      if (message.type === "recording-capture-available") {
        coreDrainPending = true
        requestNextDrain()

        return
      }

      if (message.type === "recording-capture-block") {
        try {
          writer.write(message)
        } catch (error) {
          failRecording(session, error instanceof Error ? error : new Error("Portable recording writer failed."))
        }

        return
      }

      if (message.type === "recording-capture-diagnostics") {
        latestDiagnostics = message
        coreDrainPending = message.queuedBlocks > 0
        session.diagnostics = message
        recordingInput.onDiagnostics?.(message)

        if (message.fatal) failRecording(session, new Error("Portable recording capture overflowed."))
        else requestNextDrain()

        return
      }

      if (message.type !== "recording-capture-applied") return

      if (message.action === "configured") configured.resolve(message.frame)
      else if (message.action === "finalized") finalized.resolve()
      else cancelled.resolve()
    })
    const onEnded = () => failRecording(session, new Error("Portable recording device ended."))
    track.addEventListener("ended", onEnded, { once: true })
    session.unsubscribeTrack = () => track.removeEventListener("ended", onEnded)
    playback.recording = session

    try {
      await writer.ready
      session.disconnectInput = playbackSession.connectInput(source)
      session.configurationPending = true
      playbackSession.postRecordingControl({
        version: portableWasmProtocolVersion,
        type: "recording-capture-configure",
        generation: playback.epoch,
        sessionId: numericSessionId,
        channelCount,
        inputChannels,
        gain: recordingInput.gain,
        polarity: recordingInput.polarity,
        monitoring: recordingInput.monitoring,
        punchStartFrame: recordingInput.punchStartFrame,
        punchEndFrame: recordingInput.punchEndFrame ?? null,
      })
      const startFrame = await boundedControl(configured.promise, "Portable recording configuration timed out.")
      session.configurationPending = false
      session.phase = "recording"

      return { sampleRate: context.sampleRate, channelCount, startFrame }
    } catch (error) {
      session.configurationPending = false
      failRecording(session, error instanceof Error ? error : new Error("Portable recording could not start."))
      throw error
    }
  }

const stopRecording = async () => {
    const session = playback.recording
    const playbackSession = playback.active

    if (!session || !playbackSession || session.terminal) throw new Error("Portable recording is not active.")
    session.terminal = true
    session.phase = "finalizing"
    playbackSession.postRecordingControl({
      version: portableWasmProtocolVersion,
      type: "recording-capture-finalize",
      stopFrame: null,
    })

    try {
      await boundedControl(session.finalized.promise, "Portable recording finalization timed out.")
      const capturedFrames = session.diagnostics?.capturedFrames ?? 0
      const result = await session.writer.finalize(capturedFrames)
      clearRecording(session)

      return result
    } catch (error) {
      session.terminal = false
      failRecording(session, error instanceof Error ? error : new Error("Portable recording finalization failed."))
      throw error
    }
  }

const cancelRecording = async () => {
    const session = playback.recording
    const playbackSession = playback.active

    if (!session || !playbackSession || session.terminal) return
    session.terminal = true
    session.phase = "cancelling"
    playbackSession.postRecordingControl({ version: portableWasmProtocolVersion, type: "recording-capture-cancel" })

    try {
      await boundedControl(session.cancelled.promise, "Portable recording cancellation timed out.")
    } finally {
      void session.writer.abort().catch(() => undefined)
      session.writer.terminate()
      clearRecording(session)
    }
  }

  return { startRecording, stopRecording, cancelRecording }
}
