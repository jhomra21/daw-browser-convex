import "../30-track/run-runtime"
import { z } from "zod"

// Records every AudioContext the app creates so the measurement script can read playout stats after playback.
const NativeAudioContext = window.AudioContext
const created: AudioContext[] = []

class RecordingAudioContext extends NativeAudioContext {
  constructor(options?: AudioContextOptions) {
    super(options)
    created.push(this)
  }
}

Object.defineProperty(window, "AudioContext", { configurable: true, value: RecordingAudioContext })

// The custom schema returns the original playoutStats object, so toJSON keeps its receiver.
const playoutStats = z.custom<{ toJSON(): object }>((value) => value instanceof Object && "toJSON" in value && value.toJSON instanceof Function)
const playoutGate = z.object({ playoutStats })

Object.defineProperty(window, "__baselineAudio", {
  configurable: true,
  value: () => created.map((context) => {
    const playout = playoutGate.safeParse(context)

    return {
      state: context.state,
      sampleRate: context.sampleRate,
      baseLatency: context.baseLatency,
      currentTime: context.currentTime,
      playout: playout.success ? playout.data.playoutStats.toJSON() : null,
    }
  }),
})
