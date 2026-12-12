import "../30-track/run-runtime"

// Counts decoded audio buffers, node constructors and create* calls so attribution runs can see what the engine allocates.
type BufferRecord = { ref: WeakRef<AudioBuffer>; bytes: number; channels: number; length: number; rate: number; origin: string }
const buffers: BufferRecord[] = []
const calls: Record<string, number> = {}
const count = (name: string) => { calls[name] = (calls[name] ?? 0) + 1 }

const track = (buffer: AudioBuffer, origin: string) => {
  buffers.push({ ref: new WeakRef(buffer), bytes: buffer.length * buffer.numberOfChannels * 4, channels: buffer.numberOfChannels, length: buffer.length, rate: buffer.sampleRate, origin })

  return buffer
}

const baseProto = BaseAudioContext.prototype
const nativeDecode = baseProto.decodeAudioData
baseProto.decodeAudioData = function (this: BaseAudioContext, data: ArrayBuffer, success?: DecodeSuccessCallback | null, failure?: DecodeErrorCallback | null) {
  count("decodeAudioData")

  return nativeDecode.call(this, data, success ? (buffer) => success(track(buffer, "decodeAudioData")) : success, failure).then((buffer) => track(buffer, "decodeAudioData"))
}

const nativeCreateBuffer = baseProto.createBuffer
baseProto.createBuffer = function (this: BaseAudioContext, ...args: Parameters<BaseAudioContext["createBuffer"]>) {
  count("createBuffer")

  return track(nativeCreateBuffer.apply(this, args), "createBuffer")
}

for (const name of Object.getOwnPropertyNames(baseProto)) {
  if (!name.startsWith("create") || name === "createBuffer") continue
  const native = (baseProto as any)[name]
  if (typeof native !== "function") continue
  ;(baseProto as any)[name] = function (...args: unknown[]) { count(name); return native.apply(this, args) }
}

for (const name of Object.getOwnPropertyNames(window)) {
  const ctor = (window as any)[name]
  if (!/Node$/.test(name) || typeof ctor !== "function" || !(ctor.prototype instanceof AudioNode)) continue
  // Native factories (createGain) build the unwrapped class, so instanceof must keep delegating to it.
  const wrapped = class extends ctor { static [Symbol.hasInstance](value: unknown) { return value instanceof ctor }; constructor(...args: unknown[]) { super(...args); count("new " + name) } }
  Object.defineProperty(wrapped, "name", { value: name })
  Object.defineProperty(window, name, { configurable: true, writable: true, value: wrapped })
}

const NativeAudioBuffer = window.AudioBuffer
Object.defineProperty(window, "AudioBuffer", { configurable: true, writable: true, value: class extends NativeAudioBuffer { static [Symbol.hasInstance](value: unknown) { return value instanceof NativeAudioBuffer }; constructor(options: AudioBufferOptions) { super(options); track(this, "new AudioBuffer") } } })

const contexts: AudioContext[] = []
const NativeAudioContext = window.AudioContext
Object.defineProperty(window, "AudioContext", { configurable: true, writable: true, value: class extends NativeAudioContext { static [Symbol.hasInstance](value: unknown) { return value instanceof NativeAudioContext }; constructor(options?: AudioContextOptions) { super(options); contexts.push(this) } } })

Object.defineProperty(window, "__profileAudio", {
  configurable: true,
  value: () => {
    const live = buffers.filter((record) => record.ref.deref() !== undefined)
    const sum = (list: BufferRecord[]) => list.reduce((total, record) => total + record.bytes, 0)
    const canvases = [...document.querySelectorAll("canvas")].map((canvas) => ({ w: canvas.width, h: canvas.height }))

    return {
      calls,
      contexts: contexts.map((context) => ({ state: context.state, sampleRate: context.sampleRate, currentTime: context.currentTime })),
      buffersCreated: buffers.length, bufferBytesCreated: sum(buffers),
      buffersLive: live.length, bufferBytesLive: sum(live),
      liveByOrigin: Object.fromEntries(["decodeAudioData", "createBuffer", "new AudioBuffer"].map((origin) => [origin, { count: live.filter((record) => record.origin === origin).length, bytes: sum(live.filter((record) => record.origin === origin)) }])),
      liveSizes: live.map((record) => record.bytes).sort((a, b) => b - a).slice(0, 40),
      canvasCount: canvases.length, canvasPixelBytes: canvases.reduce((total, canvas) => total + canvas.w * canvas.h * 4, 0),
      domNodes: document.getElementsByTagName("*").length,
    }
  },
})
