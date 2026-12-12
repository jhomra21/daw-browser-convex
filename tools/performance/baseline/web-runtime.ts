import "../30-track/run-runtime"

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

Object.defineProperty(window, "__baselineAudio", {
  configurable: true,
  value: () => created.map((context) => ({
    state: context.state,
    sampleRate: context.sampleRate,
    baseLatency: context.baseLatency,
    currentTime: context.currentTime,
    playout: "playoutStats" in context && typeof context.playoutStats === "object" && context.playoutStats !== null && "toJSON" in context.playoutStats && typeof context.playoutStats.toJSON === "function"
      ? context.playoutStats.toJSON()
      : null,
  })),
})
