const publicRoot = new URL('../../../public/', import.meta.url)

export type WorkletMessage = {
  type: string
  version?: number
  code?: string
  generation?: number
  sessionId?: string
  frameCount?: number
  channelCount?: number
  capturedFrames?: number
  droppedFrames?: number
  droppedBlocks?: number
  buffer?: ArrayBuffer
  rms?: number
  peak?: number
  reason?: string
}

export type WorkletProcessorOptions = {
  processorKind?: string
  fftSize?: number
  overlap?: number
}

export type EvaluatedProcessor = {
  port: {
    onmessage: ((event: { data: unknown }) => void) | null
    messages: WorkletMessage[]
  }
  process: (inputs: Float32Array[][], outputs?: Float32Array[][], parameters?: Record<string, Float32Array>) => boolean
}

export type ProcessorConstructor = {
  new (options?: { processorOptions: WorkletProcessorOptions }): EvaluatedProcessor
  parameterDescriptors?: ReadonlyArray<{ name: string; defaultValue: number }>
}

// Runs a checked-in worklet script against a stand-in for the AudioWorkletGlobalScope (48 kHz) and returns what it registered.
export const evaluateAsset = async (modulePath: string) => {
  const source = await Bun.file(new URL(modulePath, publicRoot)).text()
  const registered = new Map<string, ProcessorConstructor>()

  class FakeAudioWorkletProcessor {
    port = {
      onmessage: null,
      messages: Array<WorkletMessage>(),
      postMessage: (message: WorkletMessage) => {
        this.port.messages.push(message)
      },
    }
  }

  const evaluate = new Function(
    'AudioWorkletProcessor',
    'registerProcessor',
    'sampleRate',
    'currentFrame',
    `${source}\nreturn { curveDb: typeof curveDb === 'function' ? curveDb : undefined }`,
  )

  const exports = evaluate(
    FakeAudioWorkletProcessor,
    (name: string, processor: ProcessorConstructor) => registered.set(name, processor),
    48_000,
    0,
  )

  return { registered, exports }
}
