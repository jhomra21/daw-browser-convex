import { createPreparedStretchArtifactRepository } from "@daw-browser/audio-engine/prepared-stretch-store"
import { arrangementFrame, createPlaybackState, type PortableBrowserPlaybackControllerInput } from "~/lib/portable-playback-state"
import { createSessionLifecycle } from "~/lib/portable-playback-session"
import { createPlaybackSeek } from "~/lib/portable-playback-seek"
import { createPlaybackStart } from "~/lib/portable-playback-start"
import { createPlaybackSchedule } from "~/lib/portable-playback-schedule"
import { createPlaybackRecording } from "~/lib/portable-playback-recording"
import { createPlaybackLive } from "~/lib/portable-playback-live"
import { createPlaybackDeviceTap } from "~/lib/portable-playback-device-tap"
import { createPlaybackMeters } from "~/lib/portable-playback-meters"

export type { PortableAdoptionResult, PortableLiveNoteHandle, PortableRecordingDiagnostics } from "~/lib/portable-playback-state"

/**
 * Activates the browser portable renderer only after its immutable payload,
 * worklet, graph, assets, source schedule, and running transport are all
 * acknowledged. A fault after activation disconnects the portable node.
 */
export const createPortableBrowserPlaybackController = (input: PortableBrowserPlaybackControllerInput) => {
  const playback = createPlaybackState()
  const stretchRepository = input.createPreparedStretchRepository?.() ?? createPreparedStretchArtifactRepository()
  const deviceTap = createPlaybackDeviceTap(playback)
  const meters = createPlaybackMeters(() => playback.activeGraph)
  const shared = { input, playback, stretchRepository, deviceTap, meters }
  const lifecycle = createSessionLifecycle(shared)
  const seeking = createPlaybackSeek(shared, lifecycle)
  const starting = createPlaybackStart(shared, lifecycle, seeking)
  const { dispose, destroy } = lifecycle
  const { seek } = seeking
  const { start, pause, ensurePrepared, rebuildPrepared } = starting
  const { refreshSchedule, adoptSchedule } = createPlaybackSchedule(shared, lifecycle)
  const { startRecording, stopRecording, cancelRecording } = createPlaybackRecording(shared, lifecycle)

  const {
    prepareLiveNotes, startLiveNote, releaseLiveNote, cancelLiveNote, sendLiveExpression,
    rememberInstrumentParameters, liveProcessorControl, reenableProcessorAutomation,
  } = createPlaybackLive(shared, starting)

  return {
    start,
    pause,
    prepareLiveNotes,
    startLiveNote,
    releaseLiveNote,
    cancelLiveNote,
    sendLiveExpression,
    dispose,
    destroy,
    startRecording,
    stopRecording,
    cancelRecording,
    subscribeDeviceChainLevels: deviceTap.subscribeChain,
    subscribeInstrumentActivity: deviceTap.subscribeActivity,
    subscribeTrackLevels: meters.subscribeTracks,
    subscribeMasterLevels: meters.subscribeMaster,
    isActive: () => playback.playing,
    isPrepared: () => playback.active !== undefined,
    preparedInstrumentIdentity: (targetId: string) => {
      if (!playback.active || !playback.activeGraph) return undefined
      const instrument = playback.activeSnapshot?.mixer.fx.trackFx?.[targetId]?.instrument

      return instrument ? { kind: instrument.kind, instanceId: instrument.instanceId } : null
    },
    preparedInstrument: (targetId: string) => playback.activeSnapshot?.mixer.fx.trackFx?.[targetId]?.instrument,
    rememberInstrumentParameters,
    isPreparing: () => playback.pendingStart !== undefined,
    liveProcessorControl,
    reenableProcessorAutomation,
    isRecording: () => playback.recording !== undefined,
    ensurePrepared,
    rebuildPrepared,
    refreshSchedule,
    adoptSchedule,
    seek,
    currentPositionSec: () => {
      const context = input.getAudioContext()

      return context
        ? arrangementFrame(playback) / context.sampleRate
        : undefined
    },
  }
}
