import { expect, test } from 'bun:test'
import path from 'node:path'
import { z } from 'zod'
import {
  encodePortableGraphParityFixture,
  isPlanarImpulseFixtureInput,
  portableGraphParityFixtures,
  REVERB_KNOWN_GAP_IDS,
  type PortableGraphParityFixture,
  type PortableLegacyDynamicsFixture,
  type PortableLegacyDelayFixture,
  type PortableLegacyModulationFixture,
  type PortableLegacySaturatorFixture,
  type PortableLegacySpectralFixture,
  type PortableDynamicsKind,
  type PortableModulationKind,
} from './graph-parity-fixtures'
import type { ReverbProcessorState } from '../../../packages/audio-core-contract/src/index'
import { portableWasmCapabilityMatrix } from '../../../packages/audio-engine/src/backends/portable-wasm-capabilities'
import type { JsonValue } from '../../../packages/shared/src/json-value'
import {
  computePortableWasmSourceHash,
  portableWasmBuildInputDirectories,
  portableWasmBuildInputExtensions,
  portableWasmBuildInputPaths,
} from '../scripts/portable-wasm-source-hash'

const repositoryRoot = path.resolve(import.meta.dirname, '../../..')
const artifactUrl = new URL('../../build/audio-core-wasm/audio-core/daw-audio-core-wasm.wasm', import.meta.url)
const fixtureArtifactUrl = new URL('../../build/audio-core-wasm/audio-core/daw-audio-core-wasm-harness.wasm', import.meta.url)
const manifestUrl = new URL('../../build/audio-core-wasm/audio-core/daw-audio-core.manifest.json', import.meta.url)
const publicArtifactUrl = new URL('../../../public/audio-core/daw-audio-core.wasm', import.meta.url)
const publicManifestUrl = new URL('../../../public/audio-core/daw-audio-core.manifest.json', import.meta.url)
const nativeFixtureRunnerUrl = new URL('../../build/audio-core-debug/audio-core/daw-audio-core-graph-fixture', import.meta.url)
const wasmFixtureRunnerUrl = new URL('../../build/audio-core-wasm/audio-core/daw-audio-core-wasm-harness.wasm', import.meta.url)
const legacyModulationWorkletUrl = new URL('../../../public/audio-worklets/daw-modulation-processor-v1.js', import.meta.url)
const legacySaturatorWorkletUrl = new URL('../../../public/audio-worklets/daw-saturator-processor-v1.js', import.meta.url)
const legacyDelayWorkletUrl = new URL('../../../public/audio-worklets/daw-delay-processor-v1.js', import.meta.url)
const legacyReverbWorkletUrl = new URL('../../../public/audio-worklets/daw-reverb-processor-v1.js', import.meta.url)
const legacySpectralWorkletUrl = new URL('../../../public/audio-worklets/daw-spectral-processor-v1.js', import.meta.url)

test('the Wasm source hash and CMake stamp scan the same source inputs', async () => {
  const cmakeLists = await Bun.file(path.join(repositoryRoot, 'native/audio-core/CMakeLists.txt')).text()
  const sourcePaths = portableWasmBuildInputPaths(repositoryRoot)

  for (const directory of portableWasmBuildInputDirectories) {
    const cmakeDirectory = directory.replace('native/audio-core/', '')

    for (const extension of portableWasmBuildInputExtensions) {
      expect(cmakeLists).toContain(`\${CMAKE_CURRENT_SOURCE_DIR}/${cmakeDirectory}/*${extension}`)
    }
  }

  expect(sourcePaths).toContain('native/audio-core/src/dsp/svf.h')
  expect(sourcePaths).toContain('native/audio-core/generated/processor_kind_generated.h')
  expect(sourcePaths).toContain('native/audio-core/include/daw/audio_core_native.h')
})

const assertFixtureSourceHash = async (artifactUrl: URL, sourceHash: string, rebuildCommand: string) => {
  const stampUrl = new URL(`${artifactUrl.href}.source-hash.txt`)
  const artifactName = path.basename(artifactUrl.pathname)
  const stamp = Bun.file(stampUrl)

  if (!(await stamp.exists())) {
    throw new Error(
      `${artifactName} has no source hash stamp. Rebuild it with: ${rebuildCommand}`,
    )
  }

  const artifactSourceHash = (await stamp.text()).trim()

  if (artifactSourceHash !== sourceHash) {
    throw new Error(
      `${artifactName} was built from different audio-core sources. Rebuild it with: ${rebuildCommand}`,
    )
  }
}

const legacyDynamicsWorkletUrls = {
  gate: new URL('../../../public/audio-worklets/daw-gate-processor-v1.js', import.meta.url),
  compressor: new URL('../../../public/audio-worklets/daw-compressor-processor-v1.js', import.meta.url),
  limiter: new URL('../../../public/audio-worklets/daw-limiter-processor-v1.js', import.meta.url),
} satisfies Record<PortableDynamicsKind, URL>

const wasmArtifactManifestSchema = z.object({
  artifactKind: z.string(),
  abiVersion: z.number(),
  pagedAbi: z.number(),
  buildType: z.string(),
  lto: z.boolean(),
  fixedMemory: z.boolean(),
  memoryBytes: z.number(),
  sizeBytes: z.number(),
  maximumBytes: z.number(),
  sha256: z.string(),
  sourceHash: z.string(),
  wasmUrl: z.string(),
}).passthrough()

type WasmFunctionExport = (...arguments_: (number | bigint)[]) => number

const isWasmFunctionExport = (
  value: WebAssembly.ExportValue | undefined,
): value is WasmFunctionExport => typeof value === 'function'

type LegacyModulationPort = {
  onmessage: ((event: { data: JsonValue }) => void) | null
  postMessage: (message: JsonValue) => void
  close: () => void
}

type LegacyModulationProcessor = {
  port: LegacyModulationPort
  process: (inputs: Float32Array[][], outputs: Float32Array[][], parameters?: Record<string, Float32Array>) => boolean
}

type LegacyModulationProcessorConstructor = new (
  options: { processorOptions: { processorKind: PortableModulationKind } },
) => LegacyModulationProcessor

type LegacyReverbProcessor = {
  port: LegacyModulationPort
  process: (inputs: Float32Array[][], outputs: Float32Array[][], parameters?: Record<string, Float32Array>) => boolean
}

type LegacyReverbProcessorConstructor = new (
  options?: { processorOptions?: JsonValue },
) => LegacyReverbProcessor

// The native parameter target of every automatable Reverb control, which the worklet reads as the AudioParam of the same name.
const reverbParameterTargets = [
  ['wet', 10], ['preDelayMs', 11], ['lowCutHz', 12], ['highCutHz', 13], ['stereoWidth', 14], ['decaySec', 132], ['reflections', 133],
  ['reflectionModAmountMs', 134], ['reflectionModRateHz', 135], ['reflectionShape', 136], ['diffuse', 137], ['size', 138], ['diffusion', 139],
  ['lowShelfHz', 141], ['highShelfHz', 142], ['chorusAmountMs', 173], ['chorusRateHz', 174], ['lowShelfDb', 175], ['highShelfDb', 176],
] as const

const renderLegacyReverbFixture = async (
  fixture: PortableGraphParityFixture,
  reverb: { state: ReverbProcessorState },
  reset = false,
) => {
  const source = await Bun.file(legacyReverbWorkletUrl).text()
  const registered = new Map<string, LegacyReverbProcessorConstructor>()

  class FakeAudioWorkletProcessor {
    port: LegacyModulationPort = {
      onmessage: null,
      postMessage: () => {},
      close: () => {},
    }
  }

  new Function('AudioWorkletProcessor', 'registerProcessor', 'sampleRate', source)(
    FakeAudioWorkletProcessor,
    (name: string, processor: LegacyReverbProcessorConstructor) => registered.set(name, processor),
    fixture.sampleRateHz,
  )
  const Processor = registered.get('daw-reverb-processor')

  if (!Processor) throw new Error('Reverb worklet did not register.')
  const processor = new Processor()
  processor.port.onmessage?.({ data: { type: 'configure', version: 1, revision: 1, state: reverb.state } })

  if (reset) processor.port.onmessage?.({ data: { type: 'reset', version: 1 } })

  const output = [
    new Float32Array(fixture.frames),
    new Float32Array(fixture.frames),
  ]

  const mono = new DataView(
    fixture.graph.buffer,
    fixture.graph.byteOffset,
    fixture.graph.byteLength,
  ).getUint32(24 + 12, true) === 1

  const input = mono
    ? [fixture.input.subarray(0, fixture.frames)]
    : [
        fixture.input.subarray(0, fixture.frames),
        fixture.input.subarray(fixture.frames, fixture.frames * 2),
      ]

  const blockPartitions = fixture.blockPartitions ?? [fixture.frames]

  const parameterBlock = (target: number, fallback: number, offset: number, frames: number) => {
    const values = envelopeValues(fixture, target)

    if (!values) return new Float32Array(frames).fill(fallback)

    return values.length === 1
      ? new Float32Array(values)
      : Float32Array.from(values.slice(offset, offset + frames))
  }

  let offset = 0

  for (const blockFrames of blockPartitions) {
    const blockInput = mono
      ? [input[0].subarray(offset, offset + blockFrames)]
      : [
          input[0].subarray(offset, offset + blockFrames),
          input[1].subarray(offset, offset + blockFrames),
        ]

    const blockOutput = [
      output[0].subarray(offset, offset + blockFrames),
      output[1].subarray(offset, offset + blockFrames),
    ]

    // The graph fixture ABI defaults an unbound wet target to 0.5.
    processor.process([blockInput], [blockOutput], Object.fromEntries(
      reverbParameterTargets.map(([field, target]) => [`reverb.${field}`, parameterBlock(target, field === 'wet' ? 0.5 : reverb.state[field], offset, blockFrames)]),
    ))
    offset += blockFrames
  }

  return output
}

const renderLegacyModulationFixture = async (
  fixture: PortableGraphParityFixture,
  modulation: PortableLegacyModulationFixture,
  reset = false,
) => {
  const source = await Bun.file(legacyModulationWorkletUrl).text()
  const registered = new Map<string, LegacyModulationProcessorConstructor>()

  class FakeAudioWorkletProcessor {
    port: LegacyModulationPort = {
      onmessage: null,
      postMessage: () => {},
      close: () => {},
    }
  }

  new Function('AudioWorkletProcessor', 'registerProcessor', 'sampleRate', source)(
    FakeAudioWorkletProcessor,
    (name: string, processor: LegacyModulationProcessorConstructor) => registered.set(name, processor),
    fixture.sampleRateHz,
  )
  const Constructor = registered.get('daw-modulation-processor')

  if (!Constructor) throw new Error('The legacy modulation processor did not register.')
  const processor = new Constructor({ processorOptions: { processorKind: modulation.kind } })
  processor.port.onmessage?.({
    data: {
      type: 'configure',
      version: 1,
      revision: 1,
      processorKind: modulation.kind,
      state: modulation.state,
    },
  })
  const output = Array.from({ length: fixture.channelCount }, () => new Float32Array(fixture.frames))
  const partitions = fixture.blockPartitions ?? [fixture.frames]

  if (reset) {
    let dirtyOffset = 0

    for (const frames of partitions) {
      const input = Array.from({ length: fixture.channelCount }, (_, channel) =>
        fixture.input.subarray(channel * fixture.frames + dirtyOffset, channel * fixture.frames + dirtyOffset + frames))

      processor.process([input], [output.map(() => new Float32Array(frames))], {})
      dirtyOffset += frames
    }

    processor.port.onmessage?.({ data: { type: 'reset', version: 1 } })
  }

  let frameOffset = 0

  for (const frames of partitions) {
    const input = Array.from({ length: fixture.channelCount }, (_, channel) =>
      fixture.input.subarray(channel * fixture.frames + frameOffset, channel * fixture.frames + frameOffset + frames))

    const blockOutput = output.map((plane) => plane.subarray(frameOffset, frameOffset + frames))
    processor.process([input], [blockOutput], {})
    frameOffset += frames
  }

  return output
}

const maximumDifference = (
  left: readonly Float32Array[],
  right: readonly Float32Array[],
  startFrame = 0,
) => left.reduce((maximum, plane, channel) => plane.reduce((channelMaximum, sample, frame) =>
  frame < startFrame ? channelMaximum : Math.max(channelMaximum, Math.abs(sample - (right[channel]?.[frame] ?? 0))), maximum), 0)

type LegacyDynamicsProcessor = {
  port: LegacyModulationPort
  process: (inputs: Float32Array[][], outputs: Float32Array[][], parameters?: Record<string, Float32Array>) => boolean
}

type LegacyDynamicsProcessorConstructor = new () => LegacyDynamicsProcessor

const legacyDynamicsParameters = (dynamics: PortableLegacyDynamicsFixture) => {
  if (dynamics.kind === 'gate') {
    const state = dynamics.state

    return {
      'gate.thresholdDb': Float32Array.of(state.thresholdDb),
      'gate.ratio': Float32Array.of(state.ratio),
      'gate.attackMs': Float32Array.of(state.attackMs),
      'gate.holdMs': Float32Array.of(state.holdMs),
      'gate.releaseMs': Float32Array.of(state.releaseMs),
      'gate.hysteresisDb': Float32Array.of(state.hysteresisDb),
      'gate.rangeDb': Float32Array.of(state.rangeDb),
      'gate.link': Float32Array.of(state.link),
      'gate.sidechain.frequencyHz': Float32Array.of(state.sidechain.frequencyHz),
      'gate.sidechain.q': Float32Array.of(state.sidechain.q),
      'gate.sidechain.gainDb': Float32Array.of(state.sidechain.gainDb),
      'gate.sidechain.mix': Float32Array.of(state.sidechain.mix),
    }
  }

  if (dynamics.kind === 'limiter') {
    const state = dynamics.state

    return {
      'limiter.gainDb': Float32Array.of(state.gainDb),
      'limiter.ceiling': Float32Array.of(state.ceilingDbtp),
      'limiter.release': Float32Array.of(state.releaseMs),
      'limiter.link': Float32Array.of(state.link),
    }
  }

  return {}
}

const renderLegacyDynamicsFixture = async (
  fixture: PortableGraphParityFixture,
  dynamics: PortableLegacyDynamicsFixture,
  reset = false,
) => {
  const source = await Bun.file(legacyDynamicsWorkletUrls[dynamics.kind]).text()
  const registered = new Map<string, LegacyDynamicsProcessorConstructor>()

  class FakeAudioWorkletProcessor {
    port: LegacyModulationPort = {
      onmessage: null,
      postMessage: () => {},
      close: () => {},
    }
  }

  new Function('AudioWorkletProcessor', 'registerProcessor', 'sampleRate', source)(
    FakeAudioWorkletProcessor,
    (name: string, processor: LegacyDynamicsProcessorConstructor) => registered.set(name, processor),
    fixture.sampleRateHz,
  )

  const processorName = dynamics.kind === 'gate'
    ? 'daw-gate-processor'
    : dynamics.kind === 'compressor'
      ? 'daw-compressor-processor'
      : 'daw-limiter-processor'

  const Constructor = registered.get(processorName)

  if (!Constructor) throw new Error(`The legacy ${dynamics.kind} processor did not register.`)
  const processor = new Constructor()
  processor.port.onmessage?.({
    data: dynamics.kind === 'compressor'
      ? { type: 'params', params: dynamics.state }
      : { type: 'configure', version: 1, revision: 1, state: dynamics.state },
  })
  const output = Array.from({ length: fixture.channelCount }, () => new Float32Array(fixture.frames))
  const partitions = fixture.blockPartitions ?? [fixture.frames]

  const render = (target: readonly Float32Array[]) => {
    let frameOffset = 0

    for (const frames of partitions) {
      const inputs = Array.from({ length: fixture.inputBusCount }, (_, bus) =>
        Array.from({ length: fixture.channelCount }, (_, channel) => {
          const plane = bus * fixture.channelCount + channel

          return fixture.input.subarray(
            plane * fixture.frames + frameOffset,
            plane * fixture.frames + frameOffset + frames,
          )
        }))

      const blockOutput = target.map((plane) => plane.subarray(frameOffset, frameOffset + frames))
      processor.process(inputs, [blockOutput], legacyDynamicsParameters(dynamics))
      frameOffset += frames
    }
  }

  if (reset && dynamics.kind !== 'compressor') {
    render(output.map(() => new Float32Array(fixture.frames)))
    processor.port.onmessage?.({ data: { type: 'reset', version: 1 } })
  }

  render(output)

  return output
}

type LegacySpectralProcessor = {
  port: LegacyModulationPort
  process: (inputs: Float32Array[][], outputs: Float32Array[][], parameters: Record<string, Float32Array>) => boolean
}

type LegacySpectralProcessorConstructor = new (
  options: { processorOptions: { fftSize: number; overlap: number } },
) => LegacySpectralProcessor

const legacySpectralParameters = (spectral: PortableLegacySpectralFixture) => {
  const state = spectral.state

  return {
    'spectral.freeze': Float32Array.of(state.freeze),
    'spectral.gateThresholdDb': Float32Array.of(state.gateThresholdDb),
    'spectral.gateAttackMs': Float32Array.of(state.gateAttackMs),
    'spectral.gateReleaseMs': Float32Array.of(state.gateReleaseMs),
    'spectral.morph': Float32Array.of(state.morph),
    'spectral.binShift': Float32Array.of(state.binShift),
    'spectral.blur': Float32Array.of(state.blur),
    'spectral.harmonicPercussiveBalance': Float32Array.of(state.harmonicPercussiveBalance),
    'spectral.noiseReduction': Float32Array.of(state.noiseReduction),
    'spectral.noiseFloorDb': Float32Array.of(state.noiseFloorDb),
    'spectral.profileLearn': spectral.learnValues ?? Float32Array.of(state.profileLearn),
    'spectral.mix': spectral.mixValues ?? Float32Array.of(state.mix),
  }
}

const renderLegacySpectralFixture = async (
  fixture: PortableGraphParityFixture,
  spectral: PortableLegacySpectralFixture,
  attemptStateRestore = false,
) => {
  const source = await Bun.file(legacySpectralWorkletUrl).text()
  const registered = new Map<string, LegacySpectralProcessorConstructor>()

  class FakeAudioWorkletProcessor {
    port: LegacyModulationPort = {
      onmessage: null,
      postMessage: () => {},
      close: () => {},
    }
  }

  new Function('AudioWorkletProcessor', 'registerProcessor', 'sampleRate', source)(
    FakeAudioWorkletProcessor,
    (name: string, processor: LegacySpectralProcessorConstructor) => registered.set(name, processor),
    fixture.sampleRateHz,
  )
  const Constructor = registered.get('daw-spectral-processor')

  if (!Constructor) throw new Error('The legacy spectral processor did not register.')

  const processor = new Constructor({
    processorOptions: { fftSize: spectral.state.fftSize, overlap: spectral.state.overlap },
  })

  processor.port.onmessage?.({
    data: {
      type: 'configure',
      version: 1,
      state: spectral.state,
    },
  })
  const output = Array.from({ length: fixture.channelCount }, () => new Float32Array(fixture.frames))
  const partitions = fixture.blockPartitions ?? [fixture.frames]

  const render = (sourceInput: Float32Array, target: readonly Float32Array[]) => {
    let frameOffset = 0

    for (const frames of partitions) {
      for (const edit of spectral.enabledEdits ?? []) {
        if (edit.frame === frameOffset) {
          processor.port.onmessage?.({ data: { type: 'configure', version: 1, state: { ...spectral.state, enabled: edit.enabled } } })
        }
      }

      const inputs = Array.from({ length: fixture.inputBusCount }, (_, bus) =>
        Array.from({ length: fixture.channelCount }, (_, channel) => {
          const plane = bus * fixture.channelCount + channel

          return sourceInput.subarray(
            plane * fixture.frames + frameOffset,
            plane * fixture.frames + frameOffset + frames,
          )
        }))

      const blockOutput = target.map((plane) => plane.subarray(frameOffset, frameOffset + frames))
      processor.process(inputs, [blockOutput], legacySpectralParameters(spectral))
      frameOffset += frames
    }
  }

  if (attemptStateRestore) {
    const dirtyInput = fixture.stateRestoreDirtyInput

    if (!dirtyInput) throw new Error(`${fixture.name} does not define state-restore dirty input.`)
    render(dirtyInput, output.map(() => new Float32Array(fixture.frames)))
    processor.port.onmessage?.({ data: { type: 'reset', version: 1 } })
  }

  render(fixture.input, output)

  return output
}

const envelopeValues = (
  fixture: PortableGraphParityFixture,
  target: number,
) => {
  const parameters = fixture.parameters

  if (!parameters) return undefined
  const view = new DataView(parameters.buffer, parameters.byteOffset, parameters.byteLength)
  const envelopeCount = view.getUint32(0, true)
  let offset = 4

  for (let envelope = 0; envelope < envelopeCount; envelope += 1) {
    const frameCount = view.getUint32(offset + 8, true)
    const parameterTarget = view.getUint32(offset + 16, true)

    if (parameterTarget === target) {
      return Array.from({ length: frameCount }, (_, frame) => view.getFloat32(offset + 20 + frame * 4, true))
    }

    offset += 20 + frameCount * 4
  }

  return undefined
}

// The native parameter target of every automatable Delay control, which the worklet reads as the AudioParam of the same name.
const delayParameterTargets = [
  ['timeMs', 5, 'timeLeftMs'], ['feedback', 6, 'feedback'], ['dryWet', 7, 'dryWet'], ['filterHz', 8, 'filterHz'], ['filterWidth', 9, 'filterWidth'],
  ['timeRightMs', 200, 'timeRightMs'], ['offsetLeftPercent', 201, 'offsetLeftPercent'], ['offsetRightPercent', 202, 'offsetRightPercent'],
] as const

/** Renders the fixture through the shipped Delay worklet, the browser's fallback for the same kernel. */
const renderLegacyDelayFixture = async (
  fixture: PortableGraphParityFixture,
  delay: PortableLegacyDelayFixture,
  reset = false,
) => {
  const source = await Bun.file(legacyDelayWorkletUrl).text()
  const registered = new Map<string, LegacyReverbProcessorConstructor>()

  class FakeAudioWorkletProcessor {
    port: LegacyModulationPort = {
      onmessage: null,
      postMessage: () => {},
      close: () => {},
    }
  }

  new Function('AudioWorkletProcessor', 'registerProcessor', 'sampleRate', source)(
    FakeAudioWorkletProcessor,
    (name: string, processor: LegacyReverbProcessorConstructor) => registered.set(name, processor),
    fixture.sampleRateHz,
  )
  const Processor = registered.get('daw-delay-processor')

  if (!Processor) throw new Error('Delay worklet did not register.')
  const processor = new Processor()
  let revision = 1
  const state = { ...delay.state }
  processor.port.onmessage?.({ data: { type: 'configure', version: 1, revision, state } })

  if (reset) processor.port.onmessage?.({ data: { type: 'reset', version: 1 } })
  const output = Array.from({ length: fixture.channelCount }, () => new Float32Array(fixture.frames))
  const blockPartitions = fixture.blockPartitions ?? [fixture.frames]
  let offset = 0

  for (const blockFrames of blockPartitions) {
    for (const edit of delay.enabledEdits ?? []) {
      if (edit.frame !== offset) continue
      revision += 1
      state.enabled = edit.enabled
      processor.port.onmessage?.({ data: { type: 'configure', version: 1, revision, state } })
    }

    const block = (plane: Float32Array) => plane.subarray(offset, offset + blockFrames)

    const parameters = Object.fromEntries(delayParameterTargets.map(([name, target, field]) => {
      const values = envelopeValues(fixture, target)

      return [`delay.${name}`, values === undefined
        ? new Float32Array(blockFrames).fill(state[field])
        : values.length === 1 ? Float32Array.from(values) : Float32Array.from(values.slice(offset, offset + blockFrames))]
    }))

    processor.process(
      [Array.from({ length: fixture.channelCount }, (_, channel) => block(fixture.input.subarray(channel * fixture.frames, (channel + 1) * fixture.frames)))],
      [output.map(block)],
      parameters,
    )
    offset += blockFrames
  }

  return output
}

// The native parameter target of every automatable Saturator control, which the worklet reads as the AudioParam of the same name.
const saturatorParameterTargets = [
  ['driveDb', 69], ['colorFrequencyHz', 70], ['outputDb', 72], ['dryWet', 73], ['colorHighDb', 203], ['colorLowDb', 204],
  ['colorWidth', 205], ['bassThresholdDb', 206], ['warpDepth', 207], ['warpPeriod', 208],
] as const

/** Renders the fixture through the shipped Saturator worklet, the browser's fallback for the same kernel. */
const renderLegacySaturatorFixture = async (
  fixture: PortableGraphParityFixture,
  saturator: PortableLegacySaturatorFixture,
  reset = false,
) => {
  const source = await Bun.file(legacySaturatorWorkletUrl).text()
  const registered = new Map<string, LegacyReverbProcessorConstructor>()

  class FakeAudioWorkletProcessor {
    port: LegacyModulationPort = {
      onmessage: null,
      postMessage: () => {},
      close: () => {},
    }
  }

  new Function('AudioWorkletProcessor', 'registerProcessor', 'sampleRate', source)(
    FakeAudioWorkletProcessor,
    (name: string, processor: LegacyReverbProcessorConstructor) => registered.set(name, processor),
    fixture.sampleRateHz,
  )
  const Processor = registered.get('daw-saturator-processor')

  if (!Processor) throw new Error('Saturator worklet did not register.')
  const processor = new Processor()
  const state = { ...saturator.state }
  processor.port.onmessage?.({ data: { type: 'configure', version: 1, revision: 1, state } })

  if (reset) processor.port.onmessage?.({ data: { type: 'reset', version: 1 } })
  const output = Array.from({ length: fixture.channelCount }, () => new Float32Array(fixture.frames))
  const blockPartitions = fixture.blockPartitions ?? [fixture.frames]
  let offset = 0

  for (const blockFrames of blockPartitions) {
    const block = (plane: Float32Array) => plane.subarray(offset, offset + blockFrames)

    const parameters = Object.fromEntries(saturatorParameterTargets.map(([name, target]) => {
      const values = envelopeValues(fixture, target)

      return [`saturator.${name}`, values === undefined
        ? new Float32Array(blockFrames).fill(state[name])
        : values.length === 1 ? Float32Array.from(values) : Float32Array.from(values.slice(offset, offset + blockFrames))]
    }))

    processor.process(
      [Array.from({ length: fixture.channelCount }, (_, channel) => block(fixture.input.subarray(channel * fixture.frames, (channel + 1) * fixture.frames)))],
      [output.map(block)],
      parameters,
    )
    offset += blockFrames
  }

  return output
}

test('the production Wasm artifact omits native and fixture-only exports', async () => {
  const bytes = await Bun.file(artifactUrl).arrayBuffer()
  const instance = await WebAssembly.instantiate(bytes)
  const exports = Object.keys(instance.instance.exports)

  for (const absent of [
    'RegisterNativeGraphHook',
    'daw_audio_core_register_native_graph_hook',
    'daw_audio_core_wasm_harness_abi_version',
    'daw_audio_core_wasm_harness_struct_layout',
    'daw_audio_core_wasm_fixture_protocol_version',
    'daw_audio_core_graph_fixture_protocol_version',
    'daw_audio_core_run_utility_fixture',
    'daw_audio_core_run_graph_fixture',
  ]) {
    expect(exports).not.toContain(absent)
  }
})

// The browser host (`configureInstrument` in daw-portable-audio-core-host-v2.js) writes these structs at literal byte offsets,
// so a field added to one of them in the core moves what it writes unless the host moves with it. These are the sizes and
// offsets that host writes, in the order the harness reports them.
test('the structs the browser host writes at literal offsets have the wasm32 layout it assumes', async () => {
  const instance = await WebAssembly.instantiate(await Bun.file(fixtureArtifactUrl).arrayBuffer())
  const layout = instance.instance.exports.daw_audio_core_wasm_harness_struct_layout

  if (!isWasmFunctionExport(layout)) throw new Error('The struct layout export is unavailable.')
  const reported = Array.from({ length: 47 }, (_, index) => layout(index))
  expect(layout(47)).toBe(-1)
  expect(reported).toEqual([
    // synth: size, oscillators, oscillator stride, noise_enabled, filter_enabled, amp_attack_ms, lfo_enabled, output_gain, output_pan
    272, 8, 24, 56, 64, 104, 120, 148, 152,
    // sampler: size, zone_count, filter_enabled, filter_cutoff_hz, lfo_rate_hz, retrigger, interpolation
    92, 4, 24, 32, 64, 84, 88,
    // sample zone: size, key_low, tune_cents, round_robin_group, choke_group, envelope_mode, attack_ms, velocity_floor, reverse, ahd
    104, 8, 28, 40, 72, 76, 80, 92, 96, 100,
    // granular: size, asset, seed, max_grains, shape, freeze, grain_size_ms, stereo_spread
    120, 8, 16, 20, 24, 28, 32, 56,
    // synth LFO and matrix: lfo_sync, velocity_floor, mod_source, mod_destination, mod_amount
    208, 220, 224, 236, 248,
    // synth expression: pitch_bend_range, note_pitch_bend, transpose_semitones
    260, 264, 268,
    // granular, added with the note envelope and Key: root_note, velocity_to_volume
    60, 88,
    // granular, added with the jitter and the scan: jitter, scan_loop
    92, 108,
    // granular, added with the band-limit toggle: hi_quality
    112,
  ])
})

test('the fixed-memory Wasm artifact matches the Utility fixture vector', async () => {
  const bytes = await Bun.file(artifactUrl).arrayBuffer()
  const manifest = wasmArtifactManifestSchema.parse(await Bun.file(manifestUrl).json())

  const hash = Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
    (byte) => byte.toString(16).padStart(2, '0'),
  ).join('')

  const instance = await WebAssembly.instantiate(bytes)
  const exports = instance.instance.exports

  expect(manifest).toMatchObject({
    version: 4,
    artifactKind: 'production',
    abiVersion: 5,
    pagedAbi: 1,
    buildType: 'Release',
    lto: true,
    fixedMemory: true,
    memoryBytes: 268_435_456,
    sizeBytes: bytes.byteLength,
    sha256: hash,
    sourceHash: await computePortableWasmSourceHash(repositoryRoot),
    wasmUrl: '/audio-core/daw-audio-core.wasm',
  })
  expect(bytes.byteLength).toBeLessThanOrEqual(manifest.maximumBytes)
  expect(new Uint8Array(await Bun.file(publicArtifactUrl).arrayBuffer())).toEqual(new Uint8Array(bytes))
  expect(await Bun.file(publicManifestUrl).json()).toEqual(manifest)
  expect(exports.memory).toBeInstanceOf(WebAssembly.Memory)

  if (!(exports.memory instanceof WebAssembly.Memory)
    || !isWasmFunctionExport(exports.malloc)
    || !isWasmFunctionExport(exports.free)
    || !isWasmFunctionExport(exports.daw_audio_core_get_abi_version)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_utility_initialize)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_utility_process)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_graph_initialize)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_graph_initialize_planar)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_graph_prepare)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_graph_publish)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_graph_process)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_graph_process_planar)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_graph_schedule_sample_source)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_graph_create_paged_asset)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_graph_write_paged_asset_page)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_graph_prepare_paged_asset)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_graph_schedule_prepared_sample_source)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_graph_release_paged_preparation)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_graph_trim_paged_asset)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_graph_paged_sub_abi_version)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_graph_paged_page_frames)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_graph_paged_slot_count)) {
    throw new Error('The Wasm artifact does not expose the stable portable C ABI.')
  }

  expect(exports.memory.buffer.byteLength).toBe(manifest.memoryBytes)
  expect(() => exports.memory.grow(1)).toThrow()
  expect(exports.daw_audio_core_get_abi_version()).toBe(manifest.abiVersion)
  expect(exports.daw_audio_core_wasm_utility_initialize(48_000, 1)).toBe(0)

  const headroomExports = (await WebAssembly.instantiate(bytes)).instance.exports

  if (!isWasmFunctionExport(headroomExports.daw_audio_core_wasm_graph_initialize_planar)
    || !isWasmFunctionExport(headroomExports.malloc)
    || !isWasmFunctionExport(headroomExports.free)) {
    throw new Error('The Wasm artifact does not expose the headroom regression ABI.')
  }

  expect(headroomExports.daw_audio_core_wasm_graph_initialize_planar(48_000, 128, 2, 8, 64)).toBe(0)
  const postInitializeAsset = headroomExports.malloc(16_000_000)

  if (postInitializeAsset === 0) {
    throw new Error('The fixed-memory Wasm artifact could not allocate ordinary PCM asset headroom after graph initialization.')
  }

  headroomExports.free(postInitializeAsset)

  const inputBytes = Float32Array.BYTES_PER_ELEMENT * 4
  const stateBytes = 64
  const allocation = exports.malloc(inputBytes + stateBytes)

  if (allocation === 0) throw new Error('The Wasm artifact could not allocate its fixture buffers.')

  try {
    const memory = new DataView(exports.memory.buffer)
    const leftInput = allocation
    const rightInput = leftInput + Float32Array.BYTES_PER_ELEMENT
    const leftOutput = rightInput + Float32Array.BYTES_PER_ELEMENT
    const rightOutput = leftOutput + Float32Array.BYTES_PER_ELEMENT
    const state = rightOutput + Float32Array.BYTES_PER_ELEMENT
    // malloc hands back whatever the earlier headroom allocation left; the words of the state this test does not set must be zero.
    new Uint8Array(exports.memory.buffer, state, stateBytes).fill(0)
    memory.setFloat32(leftInput, 0.25, true)
    memory.setFloat32(rightInput, -0.5, true)
    memory.setUint32(state, 1, true)
    memory.setFloat32(state + 4, 0, true)
    memory.setUint32(state + 8, 1, true)
    memory.setUint32(state + 12, 1, true)
    memory.setUint32(state + 16, 0, true)
    memory.setFloat32(state + 20, 0, true)
    memory.setFloat32(state + 24, 1, true)
    memory.setUint32(state + 28, 0, true)
    memory.setUint32(state + 32, 0, true)
    memory.setUint32(state + 36, 1, true)
    memory.setFloat32(state + 56, 120, true)

    expect(exports.daw_audio_core_wasm_utility_process(1, leftInput, rightInput, leftOutput, rightOutput, state)).toBe(0)
    expect(memory.getFloat32(leftOutput, true)).toBeCloseTo(-0.25, 6)
    expect(memory.getFloat32(rightOutput, true)).toBeCloseTo(0.5, 6)
  } finally {
    exports.free(allocation)
  }
})

test('the Wasm recording capture bridge keeps bounded block output and diagnostics', async () => {
  const bytes = await Bun.file(artifactUrl).arrayBuffer()
  const instance = await WebAssembly.instantiate(bytes)
  const exports = instance.instance.exports

  if (!(exports.memory instanceof WebAssembly.Memory)
    || !isWasmFunctionExport(exports.malloc)
    || !isWasmFunctionExport(exports.free)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_recording_capture_initialize)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_recording_capture_process)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_recording_capture_dequeue)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_recording_capture_finalize)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_recording_capture_get_diagnostics)) {
    throw new Error('The recording capture Wasm bridge exports are unavailable.')
  }

  const allocation = exports.malloc(56 + 8 + 3 * Float32Array.BYTES_PER_ELEMENT + 56 + 60)

  if (allocation === 0) throw new Error('Could not allocate recording capture fixture.')

  try {
    const config = allocation
    const pointers = config + 56
    const input = pointers + 8
    const block = input + 3 * Float32Array.BYTES_PER_ELEMENT
    const diagnostics = block + 56
    const view = new DataView(exports.memory.buffer)
    view.setUint32(config, 5, true)
    view.setUint32(config + 4, 3, true)
    view.setBigUint64(config + 8, 11n, true)
    view.setUint32(config + 16, 1, true)
    view.setUint32(config + 20, 0, true)
    view.setFloat32(config + 28, 2, true)
    view.setInt32(config + 32, -1, true)
    view.setBigInt64(config + 40, 1n, true)
    view.setBigInt64(config + 48, 3n, true)
    view.setUint32(pointers, input, true)
    view.setFloat32(input, 0.25, true)
    view.setFloat32(input + 4, 0.5, true)
    view.setFloat32(input + 8, 0.75, true)
    expect(exports.daw_audio_core_wasm_recording_capture_initialize(config)).toBe(0)
    expect(exports.daw_audio_core_wasm_recording_capture_process(pointers, 1, 3, 0n)).toBe(0)
    expect(exports.daw_audio_core_wasm_recording_capture_finalize(3n)).toBe(0)
    expect(exports.daw_audio_core_wasm_recording_capture_dequeue(pointers, block)).toBe(0)
    expect(view.getUint32(block + 28, true)).toBe(2)
    expect(view.getFloat32(block + 44, true)).toBeCloseTo(Math.sqrt((1 ** 2 + 1.5 ** 2) / 2), 5)
    expect(view.getFloat32(block + 48, true)).toBeCloseTo(1.5, 5)
    expect(view.getFloat32(input, true)).toBeCloseTo(-1, 6)
    expect(view.getFloat32(input + 4, true)).toBeCloseTo(-1.5, 6)
    expect(exports.daw_audio_core_wasm_recording_capture_get_diagnostics(diagnostics)).toBe(0)
    expect(view.getBigUint64(diagnostics + 16, true)).toBe(2n)
    expect(view.getUint32(diagnostics + 56, true)).toBe(0)
  } finally {
    exports.free(allocation)
  }
})

test('the Wasm graph bridge matches the portable processor envelope contract', async () => {
  const bytes = await Bun.file(artifactUrl).arrayBuffer()
  const instance = await WebAssembly.instantiate(bytes)
  const exports = instance.instance.exports

  if (!(exports.memory instanceof WebAssembly.Memory)
    || !isWasmFunctionExport(exports.malloc)
    || !isWasmFunctionExport(exports.free)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_graph_initialize)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_graph_prepare)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_graph_publish)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_graph_process)) throw new Error('The graph bridge exports are unavailable.')
  expect(exports.daw_audio_core_wasm_graph_initialize(48_000, 4, 1)).toBe(0)
  const graph = new Uint8Array(24 + 2 * 28 + 48 + 48 + 64)
  const view = new DataView(graph.buffer)
  view.setUint32(0, 1, true)
  view.setUint32(4, 1, true)
  view.setUint32(8, 2, true)
  view.setUint32(12, 1, true)
  view.setUint32(16, 1, true)
  view.setBigUint64(24, 1n, true)
  view.setUint32(32, 1, true)
  view.setUint32(36, 2, true)
  view.setUint32(40, 2, true)
  view.setBigUint64(52, 2n, true)
  view.setUint32(60, 6, true)
  view.setUint32(64, 2, true)
  view.setUint32(68, 2, true)
  const edge = 80
  view.setBigUint64(edge, 3n, true)
  view.setBigUint64(edge + 8, 1n, true)
  view.setBigUint64(edge + 16, 2n, true)
  view.setFloat32(edge + 32, 1, true)
  view.setUint32(edge + 36, 3, true)
  const processor = edge + 48
  view.setBigUint64(processor, 2n, true)
  view.setUint32(processor + 8, 1, true)
  view.setUint32(processor + 12, 2, true)
  view.setUint32(processor + 16, 64, true)
  view.setUint32(processor + 20, 7, true)
  view.setUint32(processor + 28, 2, true)
  view.setUint32(processor + 32, 2, true)
  view.setUint32(processor + 36, 0, true)
  view.setUint32(processor + 48, 1, true)
  view.setFloat32(processor + 52, 0, true)
  view.setUint32(processor + 56, 0, true)
  view.setUint32(processor + 60, 0, true)
  view.setUint32(processor + 64, 0, true)
  view.setFloat32(processor + 68, 0, true)
  view.setFloat32(processor + 72, 1, true)
  view.setFloat32(processor + 104, 120, true)
  const allocation = exports.malloc(graph.byteLength + Float32Array.BYTES_PER_ELEMENT * 8)

  if (allocation === 0) throw new Error('The Wasm graph bridge could not allocate fixture buffers.')

  try {
    new Uint8Array(exports.memory.buffer, allocation, graph.byteLength).set(graph)
    expect(exports.daw_audio_core_wasm_graph_prepare(allocation, graph.byteLength - 1)).toBe(1)
    expect(exports.daw_audio_core_wasm_graph_prepare(allocation, graph.byteLength)).toBe(0)
    expect(exports.daw_audio_core_wasm_graph_publish(1)).toBe(0)
    const leftInput = allocation + graph.byteLength
    const rightInput = leftInput + 4
    const leftOutput = rightInput + 4
    const rightOutput = leftOutput + 4
    const memory = new DataView(exports.memory.buffer)
    memory.setFloat32(leftInput, 0.25, true)
    memory.setFloat32(rightInput, -0.5, true)
    expect(exports.daw_audio_core_wasm_graph_process(1, leftInput, rightInput, leftOutput, rightOutput, 1, 0, 0, 0, 0)).toBe(0)
    expect(memory.getFloat32(leftOutput, true)).toBeCloseTo(0.25, 6)
    expect(memory.getFloat32(rightOutput, true)).toBeCloseTo(-0.5, 6)
  } finally {
    exports.free(allocation)
  }
})

test('the planar graph bridge validates bounded buses and forwards epoch-scoped synth events', async () => {
  const bytes = await Bun.file(artifactUrl).arrayBuffer()
  const instance = await WebAssembly.instantiate(bytes)
  const exports = instance.instance.exports

  if (!(exports.memory instanceof WebAssembly.Memory)
    || !isWasmFunctionExport(exports.malloc)
    || !isWasmFunctionExport(exports.free)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_graph_initialize_planar)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_graph_prepare)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_graph_publish)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_graph_set_transport)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_graph_process_planar)) throw new Error('The planar graph bridge exports are unavailable.')
  expect(exports.daw_audio_core_wasm_graph_initialize_planar(48_000, 4, 2, 2, 1)).toBe(0)

  const graph = new Uint8Array(24 + 2 * 172 + 48)
  const graphView = new DataView(graph.buffer)
  graphView.setUint32(0, 2, true)
  graphView.setUint32(4, 1, true)
  graphView.setUint32(8, 2, true)
  graphView.setUint32(12, 1, true)

  const writeNode = (offset: number, id: bigint, kind: number, bus: number, instrument: boolean) => {
    graphView.setBigUint64(offset, id, true)
    graphView.setUint32(offset + 8, kind, true)
    graphView.setUint32(offset + 12, 2, true)
    graphView.setUint32(offset + 16, 2, true)
    graphView.setUint32(offset + 20, bus, true)
    graphView.setUint32(offset + 28, instrument ? 1 : 0, true)
    graphView.setUint32(offset + 32, instrument ? 1 : 0, true)
    graphView.setUint32(offset + 36, instrument ? 2 : 0, true)
    graphView.setUint32(offset + 40, instrument ? 1 : 0, true)
    graphView.setUint32(offset + 44, 1, true)
  }

  writeNode(24, 1n, 2, 0, true)
  writeNode(196, 2n, 6, 0, false)
  const edge = 368
  graphView.setBigUint64(edge, 3n, true)
  graphView.setBigUint64(edge + 8, 1n, true)
  graphView.setBigUint64(edge + 16, 2n, true)
  graphView.setFloat32(edge + 32, 1, true)
  graphView.setUint32(edge + 36, 3, true)

  const allocation = exports.malloc(graph.byteLength + 8 * 4 + 4 * Float32Array.BYTES_PER_ELEMENT + 4 + 48)

  if (allocation === 0) throw new Error('The planar graph bridge could not allocate fixture buffers.')

  try {
    new Uint8Array(exports.memory.buffer, allocation, graph.byteLength).set(graph)
    expect(exports.daw_audio_core_wasm_graph_prepare(allocation, graph.byteLength)).toBe(0)
    expect(exports.daw_audio_core_wasm_graph_publish(1)).toBe(0)
    expect(exports.daw_audio_core_wasm_graph_set_transport(1, 1, 0n, 0)).toBe(0)
    const pointers = allocation + graph.byteLength
    const planes = pointers + 8 * 4
    const view = new DataView(exports.memory.buffer)

    for (let index = 0; index < 4; index += 1) view.setUint32(pointers + index * 4, planes + index * 4, true)
    view.setUint32(pointers + 4 * 4, planes + 2 * 4, true)
    view.setUint32(pointers + 5 * 4, planes + 3 * 4, true)
    const events = planes + 4 * 4
    view.setUint32(events, 1, true)
    view.setBigUint64(events + 4, 1n, true)
    view.setBigUint64(events + 12, 1n, true)
    view.setBigUint64(events + 20, 1n, true)
    view.setUint32(events + 28, 1, true)
    view.setUint32(events + 32, 0, true)
    view.setUint32(events + 36, 1, true)
    view.setUint32(events + 40, 0, true)
    view.setUint32(events + 44, 60, true)
    view.setFloat32(events + 48, 1, true)
    expect(exports.daw_audio_core_wasm_graph_process_planar(1, 2, 2, pointers, pointers + 4 * 4, 1, 0, 0, 0, 0, events, 52)).toBe(0)
    expect(exports.daw_audio_core_wasm_graph_process_planar(1, 3, 2, pointers, pointers + 4 * 4, 1, 0, 0, 0, 0, 0, 0)).toBe(3)
    view.setUint32(events + 28, 0, true)
    expect(exports.daw_audio_core_wasm_graph_process_planar(1, 2, 2, pointers, pointers + 4 * 4, 1, 0, 0, 0, 0, events, 52)).toBe(1)
  } finally {
    exports.free(allocation)
  }
})

test('the planar graph bridge preserves eager channels above the paged ABI limit', async () => {
  const bytes = await Bun.file(artifactUrl).arrayBuffer()
  const instance = await WebAssembly.instantiate(bytes)
  const exports = instance.instance.exports

  if (!(exports.memory instanceof WebAssembly.Memory)
    || !isWasmFunctionExport(exports.malloc)
    || !isWasmFunctionExport(exports.free)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_graph_initialize_planar)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_graph_prepare)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_graph_publish)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_graph_register_pcm_asset)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_graph_release_asset)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_graph_create_paged_asset)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_graph_schedule_sample_source)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_graph_set_transport)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_graph_process_planar)) {
    throw new Error('The planar eager-asset graph bridge exports are unavailable.')
  }

  expect(exports.daw_audio_core_wasm_graph_initialize_planar(48_000, 1, 1, 3, 2)).toBe(0)

  const graph = new Uint8Array(24 + 2 * 28 + 48)
  const graphView = new DataView(graph.buffer)
  graphView.setUint32(0, 1, true)
  graphView.setUint32(4, 1, true)
  graphView.setUint32(8, 2, true)
  graphView.setUint32(12, 1, true)
  graphView.setBigUint64(24, 1n, true)
  graphView.setUint32(32, 1, true)
  graphView.setUint32(36, 2, true)
  graphView.setUint32(40, 2, true)
  graphView.setBigUint64(52, 2n, true)
  graphView.setUint32(60, 6, true)
  graphView.setUint32(64, 2, true)
  graphView.setUint32(68, 2, true)
  graphView.setBigUint64(80, 3n, true)
  graphView.setBigUint64(88, 1n, true)
  graphView.setBigUint64(96, 2n, true)
  graphView.setFloat32(112, 1, true)
  graphView.setUint32(116, 3, true)

  const allocation = exports.malloc(graph.byteLength + 3 * 4 + 3 * 4 + 8 + 3 * 4 + 3 * 4)

  if (allocation === 0) throw new Error('Could not allocate planar eager-asset buffers.')

  try {
    const graphOffset = allocation
    const asset0Offset = graphOffset + graph.byteLength
    const asset1Offset = asset0Offset + 4
    const asset2Offset = asset1Offset + 4
    const assetPointersOffset = asset2Offset + 4
    const assetHandleOffset = assetPointersOffset + 3 * 4
    const outputPointersOffset = assetHandleOffset + 8
    const output0Offset = outputPointersOffset + 3 * 4
    const output1Offset = output0Offset + 4
    const output2Offset = output1Offset + 4
    const view = new DataView(exports.memory.buffer)
    new Uint8Array(exports.memory.buffer, graphOffset, graph.byteLength).set(graph)
    view.setFloat32(asset0Offset, 0.25, true)
    view.setFloat32(asset1Offset, -0.5, true)
    view.setFloat32(asset2Offset, 3, true)
    view.setUint32(assetPointersOffset, asset0Offset, true)
    view.setUint32(assetPointersOffset + 4, asset1Offset, true)
    view.setUint32(assetPointersOffset + 8, asset2Offset, true)
    view.setUint32(outputPointersOffset, output0Offset, true)
    view.setUint32(outputPointersOffset + 4, output1Offset, true)
    view.setUint32(outputPointersOffset + 8, output2Offset, true)

    expect(exports.daw_audio_core_wasm_graph_prepare(graphOffset, graph.byteLength)).toBe(0)
    expect(exports.daw_audio_core_wasm_graph_publish(1)).toBe(0)
    expect(exports.daw_audio_core_wasm_graph_register_pcm_asset(
      1, 48_000, 3, assetPointersOffset, assetHandleOffset,
    )).toBe(0)
    const asset = view.getBigUint64(assetHandleOffset, true)
    expect(exports.daw_audio_core_wasm_graph_create_paged_asset(
      1n, 48_000, 3, assetHandleOffset,
    )).toBe(1)
    expect(exports.daw_audio_core_wasm_graph_set_transport(1, 1, 0n, 0)).toBe(0)
    expect(exports.daw_audio_core_wasm_graph_schedule_sample_source(
      1, 1n, 1n, asset, 0n, 1n, 0n, 1n, 1, 0n, 0n, 1n, 1n, 0,
      0, 0.5, 0, 0.5,
    )).toBe(0)
    expect(exports.daw_audio_core_wasm_graph_process_planar(
      1, 0, 3, 0, outputPointersOffset, 1, 0, 0, 0, 0, 0, 0,
    )).toBe(0)
    expect(view.getFloat32(output0Offset, true)).toBeCloseTo(0.25, 6)
    expect(view.getFloat32(output1Offset, true)).toBeCloseTo(-0.5, 6)
    expect(view.getFloat32(output2Offset, true)).toBeCloseTo(-0.5, 6)
    expect(exports.daw_audio_core_wasm_graph_set_transport(2, 0, 0n, 0)).toBe(0)
    expect(exports.daw_audio_core_wasm_graph_release_asset(asset)).toBe(0)
  } finally {
    exports.free(allocation)
  }
})

test('the production Wasm graph bridge renders curved fades and silence after a same-epoch pause', async () => {
  const bytes = await Bun.file(artifactUrl).arrayBuffer()
  const instance = await WebAssembly.instantiate(bytes)
  const exports = instance.instance.exports

  if (!(exports.memory instanceof WebAssembly.Memory)
    || !isWasmFunctionExport(exports.malloc)
    || !isWasmFunctionExport(exports.free)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_graph_initialize_planar)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_graph_prepare)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_graph_publish)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_graph_register_pcm_asset)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_graph_schedule_sample_source)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_graph_set_transport)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_graph_process_planar)) {
    throw new Error('The sample-source graph bridge exports are unavailable.')
  }

  expect(exports.daw_audio_core_wasm_graph_initialize_planar(48_000, 4, 1, 2, 1)).toBe(0)

  const graph = new Uint8Array(24 + 2 * 172 + 48)
  const graphView = new DataView(graph.buffer)
  graphView.setUint32(0, 2, true)
  graphView.setUint32(4, 1, true)
  graphView.setUint32(8, 2, true)
  graphView.setUint32(12, 1, true)
  graphView.setBigUint64(24, 1n, true)
  graphView.setUint32(32, 1, true)
  graphView.setUint32(36, 2, true)
  graphView.setUint32(40, 2, true)
  graphView.setBigUint64(196, 2n, true)
  graphView.setUint32(204, 6, true)
  graphView.setUint32(208, 2, true)
  graphView.setUint32(212, 2, true)
  graphView.setBigUint64(368, 3n, true)
  graphView.setBigUint64(376, 1n, true)
  graphView.setBigUint64(384, 2n, true)
  graphView.setFloat32(400, 1, true)
  graphView.setUint32(404, 3, true)

  const assetFrames = 8
  const processFrames = 4

  const allocation = exports.malloc(
    graph.byteLength
    + assetFrames * 2 * Float32Array.BYTES_PER_ELEMENT
    + 3 * BigUint64Array.BYTES_PER_ELEMENT
    + processFrames * 2 * Float32Array.BYTES_PER_ELEMENT,
  )

  if (allocation === 0) throw new Error('Could not allocate pause regression buffers.')

  try {
    const graphOffset = allocation
    const leftAssetOffset = graphOffset + graph.byteLength
    const rightAssetOffset = leftAssetOffset + assetFrames * Float32Array.BYTES_PER_ELEMENT
    const assetPointersOffset = rightAssetOffset + assetFrames * Float32Array.BYTES_PER_ELEMENT
    const assetHandleOffset = assetPointersOffset + BigUint64Array.BYTES_PER_ELEMENT
    const outputPointersOffset = assetHandleOffset + BigUint64Array.BYTES_PER_ELEMENT
    const leftOutputOffset = outputPointersOffset + BigUint64Array.BYTES_PER_ELEMENT
    const rightOutputOffset = leftOutputOffset + processFrames * Float32Array.BYTES_PER_ELEMENT
    const view = new DataView(exports.memory.buffer)
    new Uint8Array(exports.memory.buffer, graphOffset, graph.byteLength).set(graph)
    new Float32Array(exports.memory.buffer, leftAssetOffset, assetFrames).fill(0.25)
    new Float32Array(exports.memory.buffer, rightAssetOffset, assetFrames).fill(-0.125)
    view.setUint32(assetPointersOffset, leftAssetOffset, true)
    view.setUint32(assetPointersOffset + Uint32Array.BYTES_PER_ELEMENT, rightAssetOffset, true)
    view.setUint32(outputPointersOffset, leftOutputOffset, true)
    view.setUint32(outputPointersOffset + Uint32Array.BYTES_PER_ELEMENT, rightOutputOffset, true)

    expect(exports.daw_audio_core_wasm_graph_prepare(graphOffset, graph.byteLength)).toBe(0)
    expect(exports.daw_audio_core_wasm_graph_publish(1)).toBe(0)
    expect(exports.daw_audio_core_wasm_graph_register_pcm_asset(
      assetFrames, 48_000, 2, assetPointersOffset, assetHandleOffset,
    )).toBe(0)
    const asset = view.getBigUint64(assetHandleOffset, true)
    expect(exports.daw_audio_core_wasm_graph_set_transport(1, 0, 0n, 0)).toBe(0)
    expect(exports.daw_audio_core_wasm_graph_schedule_sample_source(
      1, 1n, 1n, asset, 0n, 100n, 0n, BigInt(assetFrames), 1,
      0n, 4n, 100n, 100n, 0,
      1, 0.25, 0, 0.5,
    )).toBe(0)
    expect(exports.daw_audio_core_wasm_graph_set_transport(1, 1, 0n, 0)).toBe(0)
    expect(exports.daw_audio_core_wasm_graph_process_planar(
      processFrames, 0, 2, 0, outputPointersOffset, 1, 0, 0, 0, 0, 0, 0,
    )).toBe(0)
    const expectedFade = [0, 0.5980762, 0.8541020, 0.9686270]
    expect(Array.from(new Float32Array(exports.memory.buffer, leftOutputOffset, processFrames))).toEqual(
      expectedFade.map((gain) => expect.closeTo(gain * 0.25, 5)),
    )
    expect(Array.from(new Float32Array(exports.memory.buffer, rightOutputOffset, processFrames))).toEqual(
      expectedFade.map((gain) => expect.closeTo(gain * -0.125, 5)),
    )

    expect(exports.daw_audio_core_wasm_graph_set_transport(1, 0, 2n, 0)).toBe(0)
    new Float32Array(exports.memory.buffer, leftOutputOffset, processFrames).fill(1)
    new Float32Array(exports.memory.buffer, rightOutputOffset, processFrames).fill(-1)
    expect(exports.daw_audio_core_wasm_graph_process_planar(
      processFrames, 0, 2, 0, outputPointersOffset, 1, 0, 0, 0, 0, 0, 0,
    )).toBe(0)
    expect(Array.from(new Float32Array(exports.memory.buffer, leftOutputOffset, processFrames))).toEqual(
      Array.from(new Float32Array(processFrames)),
    )
    expect(Array.from(new Float32Array(exports.memory.buffer, rightOutputOffset, processFrames))).toEqual(
      Array.from(new Float32Array(processFrames)),
    )
  } finally {
    exports.free(allocation)
  }
})

test('the Wasm graph bridge renders asset-backed sampler voices', async () => {
  const bytes = await Bun.file(artifactUrl).arrayBuffer()
  const instance = await WebAssembly.instantiate(bytes)
  const exports = instance.instance.exports

  if (!(exports.memory instanceof WebAssembly.Memory)
    || !isWasmFunctionExport(exports.malloc)
    || !isWasmFunctionExport(exports.free)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_graph_register_pcm_asset)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_graph_configure_sampler)
    || !isWasmFunctionExport(exports.daw_audio_core_wasm_graph_process_planar)) {
    throw new Error('The sampler graph bridge exports are unavailable.')
  }

  expect(exports.daw_audio_core_wasm_graph_initialize_planar(48_000, 4, 1, 2, 1)).toBe(0)
  const graph = new Uint8Array(24 + 2 * 172 + 48)
  const graphView = new DataView(graph.buffer)
  graphView.setUint32(0, 2, true)
  graphView.setUint32(4, 1, true)
  graphView.setUint32(8, 2, true)
  graphView.setUint32(12, 1, true)
  graphView.setBigUint64(24, 1n, true)
  graphView.setUint32(32, 2, true)
  graphView.setUint32(36, 2, true)
  graphView.setUint32(40, 2, true)
  graphView.setUint32(52, 2, true)
  graphView.setUint32(56, 1, true)
  graphView.setUint32(60, 2, true)
  graphView.setUint32(64, 0, true)
  graphView.setBigUint64(196, 2n, true)
  graphView.setUint32(204, 6, true)
  graphView.setUint32(208, 2, true)
  graphView.setUint32(212, 2, true)
  graphView.setBigUint64(368, 3n, true)
  graphView.setBigUint64(376, 1n, true)
  graphView.setBigUint64(384, 2n, true)
  graphView.setFloat32(400, 1, true)
  graphView.setUint32(404, 3, true)
  const allocation = exports.malloc(graph.byteLength + 4 * 4 + 4 + 8 + 96 + 104 + 8 * 4 + 52)

  if (allocation === 0) throw new Error('Could not allocate sampler bridge fixture.')

  try {
    const graphOffset = allocation
    const sampleOffset = graphOffset + graph.byteLength
    const planesOffset = sampleOffset + 4 * 4
    const assetOffset = planesOffset + 4
    const stateOffset = assetOffset + 8
    const zoneOffset = stateOffset + 96
    const pointersOffset = zoneOffset + 104
    const eventsOffset = pointersOffset + 8 * 4
    new Uint8Array(exports.memory.buffer, graphOffset, graph.byteLength).set(graph)
    const view = new DataView(exports.memory.buffer)

    for (let index = 0; index < 4; index += 1) view.setFloat32(sampleOffset + index * 4, 0.25 * (index + 1), true)
    view.setUint32(planesOffset, sampleOffset, true)
    expect(exports.daw_audio_core_wasm_graph_prepare(graphOffset, graph.byteLength)).toBe(0)
    expect(exports.daw_audio_core_wasm_graph_publish(1)).toBe(0)
    expect(exports.daw_audio_core_wasm_graph_register_pcm_asset(4, 44_100, 1, planesOffset, assetOffset)).toBe(0)
    const asset = view.getBigUint64(assetOffset, true)
    view.setUint32(stateOffset, 1, true)
    view.setUint32(stateOffset + 4, 1, true)
    view.setFloat32(stateOffset + 8, 0, true)
    view.setFloat32(stateOffset + 12, 0, true)
    view.setFloat32(stateOffset + 16, 1, true)
    view.setFloat32(stateOffset + 20, 1, true)
    view.setUint32(stateOffset + 24, 0, true)
    view.setUint32(stateOffset + 28, 0, true)
    view.setFloat32(stateOffset + 32, 20_000, true)
    view.setFloat32(stateOffset + 36, 0.7, true)
    view.setUint32(stateOffset + 40, 1, true)
    view.setFloat32(stateOffset + 64, 0.01, true)
    view.setUint32(stateOffset + 88, 0, true)
    view.setBigUint64(zoneOffset, asset, true)
    view.setUint32(zoneOffset + 8, 36, true)
    view.setUint32(zoneOffset + 12, 36, true)
    view.setUint32(zoneOffset + 16, 1, true)
    view.setUint32(zoneOffset + 20, 127, true)
    view.setUint32(zoneOffset + 24, 36, true)
    view.setFloat32(zoneOffset + 32, 1, true)
    view.setFloat32(zoneOffset + 36, 0, true)
    view.setUint32(zoneOffset + 52, 0, true)
    view.setUint32(zoneOffset + 56, 4, true)
    expect(exports.daw_audio_core_wasm_graph_configure_sampler(1n, stateOffset, zoneOffset)).toBe(0)
    expect(exports.daw_audio_core_wasm_graph_set_transport(1, 1, 0n, 0)).toBe(0)
    view.setUint32(pointersOffset, pointersOffset + 8, true)
    view.setUint32(pointersOffset + 4, pointersOffset + 12, true)
    view.setUint32(eventsOffset, 1, true)
    view.setBigUint64(eventsOffset + 4, 1n, true)
    view.setBigUint64(eventsOffset + 12, 1n, true)
    view.setBigUint64(eventsOffset + 20, 1n, true)
    view.setUint32(eventsOffset + 28, 1, true)
    view.setUint32(eventsOffset + 36, 1, true)
    view.setUint32(eventsOffset + 44, 36, true)
    view.setFloat32(eventsOffset + 48, 1, true)
    expect(exports.daw_audio_core_wasm_graph_process_planar(1, 0, 2, 0, pointersOffset, 1, 0, 0, 0, 0, eventsOffset, 52)).toBe(0)
    expect(Math.abs(view.getFloat32(pointersOffset + 8, true))).toBeGreaterThan(0)
  } finally {
    exports.free(allocation)
  }
})

test('the Wasm graph bridge exports the fixed granular configuration ABI', async () => {
  const bytes = await Bun.file(artifactUrl).arrayBuffer()
  const instance = await WebAssembly.instantiate(bytes)
  const exports = instance.instance.exports
  expect(isWasmFunctionExport(exports.daw_audio_core_wasm_graph_configure_synth)).toBe(true)
  expect(isWasmFunctionExport(exports.daw_audio_core_wasm_graph_configure_granular)).toBe(true)
  expect(isWasmFunctionExport(exports.daw_audio_core_wasm_graph_configure_paged_assets)).toBe(false)
  expect(isWasmFunctionExport(exports.daw_audio_core_wasm_graph_paged_sub_abi_version)).toBe(true)
  expect(exports.daw_audio_core_wasm_graph_paged_sub_abi_version()).toBe(1)
  expect(exports.daw_audio_core_wasm_graph_paged_page_frames()).toBe(16_384)
  expect(exports.daw_audio_core_wasm_graph_paged_slot_count()).toBe(128)
})

test('the shared graph fixtures execute through the bounded Wasm runner', async () => {
  const sourceHash = await computePortableWasmSourceHash(repositoryRoot)
  await assertFixtureSourceHash(
    wasmFixtureRunnerUrl,
    sourceHash,
    'PATH=/opt/homebrew/bin:$PATH sh native/audio-core/scripts/build-wasm.sh',
  )
  await assertFixtureSourceHash(
    nativeFixtureRunnerUrl,
    sourceHash,
    'cd native && export VST3_SDK_PATH=/Users/juan/Documents/vst3sdk-3.8.0 && cmake --preset audio-core-debug && cmake --build --preset audio-core-debug -j 8',
  )

  const bytes = await Bun.file(fixtureArtifactUrl).arrayBuffer()
  const instance = await WebAssembly.instantiate(bytes)
  const exports = instance.instance.exports

  if (!(exports.memory instanceof WebAssembly.Memory)
    || !isWasmFunctionExport(exports.malloc)
    || !isWasmFunctionExport(exports.free)
    || !isWasmFunctionExport(exports.daw_audio_core_graph_fixture_protocol_version)
    || !isWasmFunctionExport(exports.daw_audio_core_run_graph_fixture)) {
    throw new Error('The shared graph fixture runner exports are unavailable.')
  }

  expect(exports.daw_audio_core_graph_fixture_protocol_version()).toBe(3)

  const characterizationPairs = new Map<string, readonly Float32Array[]>()

  for (const fixture of portableGraphParityFixtures) {
    const fixtureBytes = encodePortableGraphParityFixture(fixture)
    const pointerBytes = fixture.channelCount * Uint32Array.BYTES_PER_ELEMENT
    const outputBytes = fixture.channelCount * fixture.frames * Float32Array.BYTES_PER_ELEMENT
    const allocation = exports.malloc(fixtureBytes.byteLength + pointerBytes + outputBytes)

    if (allocation === 0) throw new Error(`Could not allocate ${fixture.name}.`)

    try {
      const fixtureOffset = allocation
      const pointersOffset = fixtureOffset + fixtureBytes.byteLength
      const outputOffset = pointersOffset + pointerBytes
      new Uint8Array(exports.memory.buffer, fixtureOffset, fixtureBytes.byteLength).set(fixtureBytes)
      const memory = new DataView(exports.memory.buffer)

      for (let channel = 0; channel < fixture.channelCount; channel += 1) {
        memory.setUint32(pointersOffset + channel * Uint32Array.BYTES_PER_ELEMENT,
          outputOffset + channel * fixture.frames * Float32Array.BYTES_PER_ELEMENT, true)
      }

      const result = exports.daw_audio_core_run_graph_fixture(fixtureOffset, fixtureBytes.byteLength, pointersOffset)

      if (fixture.expectedResult === 'reject') {
        expect(result).not.toBe(0)

        const native = Bun.spawnSync({
          cmd: [nativeFixtureRunnerUrl.pathname],
          stdin: fixtureBytes,
          stdout: 'pipe',
        })

        expect(native.exitCode).toBe(3)
        continue
      }

      if (result !== 0) throw new Error(`Graph fixture ${fixture.name} failed with result ${result}.`)

      if (fixture.expectedLatencyFrames !== undefined || fixture.expectedTailFrames !== undefined) {
        const graphView = new DataView(fixture.graph.buffer, fixture.graph.byteOffset, fixture.graph.byteLength)
        const nodeCount = graphView.getUint32(8, true)
        const edgeCount = graphView.getUint32(12, true)
        const processorOffset = 24 + nodeCount * 196 + edgeCount * 48
        const processorNodeId = graphView.getBigUint64(processorOffset, true)

        const processorNodeIndex = Array.from({ length: nodeCount }, (_, index) => index)
          .find((index) => graphView.getBigUint64(24 + index * 196, true) === processorNodeId)

        if (processorNodeIndex === undefined) throw new Error(`${fixture.name} processor node is unavailable.`)
        expect(graphView.getUint32(processorOffset + 40, true)).toBe(fixture.expectedLatencyFrames ?? 0)
        expect(graphView.getUint32(processorOffset + 44, true)).toBe(fixture.expectedTailFrames ?? 0)
        expect(graphView.getUint32(24 + processorNodeIndex * 196 + 24, true)).toBe(fixture.expectedLatencyFrames ?? 0)
      }

      const output = Array.from({ length: fixture.channelCount }, (_, channel) =>
        new Float32Array(exports.memory.buffer,
          outputOffset + channel * fixture.frames * Float32Array.BYTES_PER_ELEMENT, fixture.frames).slice())

      if (!fixture.assertOutput(output)) throw new Error(`Graph fixture ${fixture.name} produced an unexpected output: ${JSON.stringify(output.map((plane) => [...plane]))}`)

      if (fixture.characterizationPairKey) {
        const previous = characterizationPairs.get(fixture.characterizationPairKey)

        if (previous) {
          const difference = maximumDifference(previous, output)
          const minimum = fixture.characterizationPairDifferenceMinimum ?? 0

          if (difference < minimum) {
            throw new Error(`${fixture.name} characterization pair ${fixture.characterizationPairKey} difference ${difference} did not exceed ${minimum}.`)
          }

          const maximum = fixture.characterizationPairDifferenceMaximum

          if (maximum !== undefined && difference > maximum) {
            throw new Error(`${fixture.name} characterization pair ${fixture.characterizationPairKey} difference ${difference} exceeded ${maximum}.`)
          }
        } else {
          characterizationPairs.set(fixture.characterizationPairKey, output)
        }
      }

      if (fixture.assertReset) {
        expect(exports.daw_audio_core_run_graph_fixture(fixtureOffset, fixtureBytes.byteLength, pointersOffset)).toBe(0)

        for (let channel = 0; channel < fixture.channelCount; channel += 1) {
          const resetOutput = new Float32Array(
            exports.memory.buffer,
            outputOffset + channel * fixture.frames * Float32Array.BYTES_PER_ELEMENT,
            fixture.frames,
          )

          expect(resetOutput).toEqual(output[channel] ?? new Float32Array())
        }
      }

      const native = Bun.spawnSync({
        cmd: fixture.assertReset
          ? [nativeFixtureRunnerUrl.pathname, '--repeat']
          : [nativeFixtureRunnerUrl.pathname],
        stdin: fixtureBytes,
        stdout: 'pipe',
      })

      expect(native.exitCode).toBe(0)
      const nativeOutput = new Float32Array(native.stdout.buffer, native.stdout.byteOffset, native.stdout.byteLength / Float32Array.BYTES_PER_ELEMENT)
      expect(nativeOutput.length).toBe(fixture.channelCount * fixture.frames)
      let maximumNativeWasmDifference = 0

      for (let index = 0; index < nativeOutput.length; index += 1) {
        const wasmSample = output[Math.floor(index / fixture.frames)]?.[index % fixture.frames] ?? 0
        const nativeSample = nativeOutput[index] ?? 0

        if (fixture.nativeWasmTolerance !== undefined || fixture.processorKind === 'saturator' || fixture.processorKind === 'eq') {
          maximumNativeWasmDifference = Math.max(maximumNativeWasmDifference, Math.abs(wasmSample - nativeSample))
        } else {
          expect(wasmSample).toBeCloseTo(nativeSample, 6)
        }
      }

      const nativeWasmTolerance = fixture.nativeWasmTolerance ?? 5e-5

      if (maximumNativeWasmDifference > nativeWasmTolerance) {
        throw new Error(`${fixture.name} native/Wasm difference ${maximumNativeWasmDifference} exceeded ${nativeWasmTolerance}.`)
      }

      if (fixture.legacyModulation) {
        const legacyOutput = await renderLegacyModulationFixture(fixture, fixture.legacyModulation)
        const legacyDifference = maximumDifference(output, legacyOutput, fixture.legacyStartFrame)
        const legacyTolerance = fixture.legacyTolerance ?? 5e-4

        if (legacyDifference > legacyTolerance) {
          throw new Error(`${fixture.name} portable/legacy difference ${legacyDifference} exceeded ${legacyTolerance}.`)
        }

        if (fixture.assertReset) {
          expect(await renderLegacyModulationFixture(fixture, fixture.legacyModulation, true)).toEqual(legacyOutput)
        }
      }

      if (fixture.legacyDynamics) {
        const legacyOutput = await renderLegacyDynamicsFixture(fixture, fixture.legacyDynamics)
        const legacyDifference = maximumDifference(output, legacyOutput)

        if (fixture.legacyDifferenceMinimum !== undefined) {
          if (legacyDifference < fixture.legacyDifferenceMinimum) {
            throw new Error(`${fixture.name} portable/legacy difference ${legacyDifference} did not prove the expected mismatch ${fixture.legacyDifferenceMinimum}.`)
          }
        } else {
          const legacyTolerance = fixture.legacyTolerance ?? 5e-4

          if (legacyDifference > legacyTolerance) {
            throw new Error(`${fixture.name} portable/legacy difference ${legacyDifference} exceeded ${legacyTolerance}.`)
          }
        }

        if (fixture.assertReset && fixture.legacyDynamics.kind !== 'compressor') {
          expect(await renderLegacyDynamicsFixture(fixture, fixture.legacyDynamics, true)).toEqual(legacyOutput)
        }
      }

      if (fixture.legacyDelay) {
        const legacyOutput = await renderLegacyDelayFixture(fixture, fixture.legacyDelay)
        const legacyDifference = maximumDifference(output, legacyOutput, fixture.legacyStartFrame)
        const legacyTolerance = fixture.legacyTolerance ?? 1e-5

        if (legacyDifference > legacyTolerance) {
          throw new Error(`${fixture.name} portable/legacy difference ${legacyDifference} exceeded ${legacyTolerance}.`)
        }

        if (fixture.assertReset) {
          expect(await renderLegacyDelayFixture(fixture, fixture.legacyDelay, true)).toEqual(legacyOutput)
        }
      }

      if (fixture.legacySaturator) {
        const legacyOutput = await renderLegacySaturatorFixture(fixture, fixture.legacySaturator)
        const legacyDifference = maximumDifference(output, legacyOutput, fixture.legacyStartFrame)
        const legacyTolerance = fixture.legacyTolerance ?? 1e-5

        if (legacyDifference > legacyTolerance) {
          throw new Error(`${fixture.name} portable/legacy difference ${legacyDifference} exceeded ${legacyTolerance}.`)
        }

        if (fixture.assertReset) {
          expect(await renderLegacySaturatorFixture(fixture, fixture.legacySaturator, true)).toEqual(legacyOutput)
        }
      }

      if (fixture.legacyReverb) {
        const legacyOutput = await renderLegacyReverbFixture(fixture, fixture.legacyReverb)
        const legacyDifference = maximumDifference(output, legacyOutput)
        const legacyTolerance = fixture.legacyTolerance ?? 5e-4

        if (legacyDifference > legacyTolerance) {
          throw new Error(`${fixture.name} portable/browser-worklet difference ${legacyDifference} exceeded ${legacyTolerance}.`)
        }

        if (fixture.assertReset) {
          expect(await renderLegacyReverbFixture(fixture, fixture.legacyReverb, true)).toEqual(legacyOutput)
        }
      }

      if (fixture.legacySpectral) {
        const legacyOutput = await renderLegacySpectralFixture(fixture, fixture.legacySpectral)
        const legacyDifference = maximumDifference(output, legacyOutput, fixture.legacyStartFrame)
        const legacyTolerance = fixture.legacyTolerance ?? 5e-4

        if (legacyDifference > legacyTolerance) {
          throw new Error(`${fixture.name} portable/legacy difference ${legacyDifference} exceeded ${legacyTolerance}.`)
        }

        if (fixture.stateRestoreDirtyInput) {
          const stateRestoreOutput = await renderLegacySpectralFixture(fixture, fixture.legacySpectral, true)
          const stateRestoreDifference = maximumDifference(output, stateRestoreOutput)

          if (stateRestoreDifference > legacyTolerance) {
            throw new Error(`${fixture.name} portable/legacy state-restore difference ${stateRestoreDifference} exceeded ${legacyTolerance}.`)
          }
        }
      }

      if (fixture.blockPartitions) {
        // A graph edit lands before the block that starts at its frame, so the reference keeps one block per
        // stretch between edits; without edits it is a single block.
        const editBoundaries = [0, ...(fixture.graphEdits ?? []).map((edit) => edit.frame), fixture.frames]

        const referencePartitions = editBoundaries
          .slice(1)
          .flatMap((end, index) => {
            const length = end - (editBoundaries[index] ?? 0)

            return length > 0 ? [length] : []
          })

        const referenceBytes = encodePortableGraphParityFixture({
          ...fixture,
          maxFramesPerBlock: Math.max(...referencePartitions),
          blockPartitions: fixture.graphEdits ? referencePartitions : undefined,
        })

        new Uint8Array(exports.memory.buffer, fixtureOffset, referenceBytes.byteLength).set(referenceBytes)
        expect(exports.daw_audio_core_run_graph_fixture(fixtureOffset, referenceBytes.byteLength, pointersOffset)).toBe(0)

        for (let channel = 0; channel < fixture.channelCount; channel += 1) {
          const referenceOutput = new Float32Array(
            exports.memory.buffer,
            outputOffset + channel * fixture.frames * Float32Array.BYTES_PER_ELEMENT,
            fixture.frames,
          )

          expect(referenceOutput).toEqual(output[channel] ?? new Float32Array())
        }

        const nativeReference = Bun.spawnSync({
          cmd: [nativeFixtureRunnerUrl.pathname],
          stdin: referenceBytes,
          stdout: 'pipe',
        })

        expect(nativeReference.exitCode).toBe(0)
        expect(new Float32Array(
          nativeReference.stdout.buffer,
          nativeReference.stdout.byteOffset,
          nativeReference.stdout.byteLength / Float32Array.BYTES_PER_ELEMENT,
        )).toEqual(nativeOutput)
      }
    } finally {
      exports.free(allocation)
    }
  }
// Native fixtures initialize the complete stateful-spectral retention capacity.
// Keep the whole cross-backend campaign bounded without a 20 s machine-speed gate.
}, 120_000)

test('the shared graph fixture wire preserves portable tap, latency, and PDC declarations', () => {
  const fixture = portableGraphParityFixtures.find((candidate) => candidate.name === 'groups-returns-master-all-send-taps-sidechain-disabled-latency')

  if (!fixture) throw new Error('The topology fixture is unavailable.')
  const graph = fixture.graph
  const view = new DataView(graph.buffer, graph.byteOffset, graph.byteLength)
  const nodeBytes = 196
  const edgeOffset = 24 + 6 * nodeBytes

  expect(view.getUint32(24 + nodeBytes + 24, true)).toBe(2)
  expect(view.getUint32(edgeOffset + 36, true)).toBe(3)
  expect(view.getUint32(edgeOffset + 48 + 36, true)).toBe(1)
  expect(view.getUint32(edgeOffset + 96 + 36, true)).toBe(2)
  expect(view.getUint32(edgeOffset + 144 + 36, true)).toBe(3)
  expect(view.getUint32(edgeOffset + 48 * 6 + 44, true)).toBe(2)
  expect(view.getUint32(edgeOffset + 48 * 7 + 44, true)).toBe(2)
  expect(view.getUint32(edgeOffset + 48 * 8 + 44, true)).toBe(2)
})

test('the shared graph fixture runner rejects excess asset definitions on both targets', async () => {
  const fixture = portableGraphParityFixtures.find((candidate) => candidate.name === 'sampler-asset-loop-midi')

  if (!fixture) throw new Error('The sampler fixture is unavailable.')
  const fixtureBytes = encodePortableGraphParityFixture(fixture)

  const sectionOffset = 80 + fixture.graph.byteLength + fixture.input.byteLength
    + new DataView(fixtureBytes.buffer).getUint32(36, true)
    + new DataView(fixtureBytes.buffer).getUint32(40, true)
    + new DataView(fixtureBytes.buffer).getUint32(44, true)

  new DataView(fixtureBytes.buffer).setUint32(sectionOffset, 5, true)

  const bytes = await Bun.file(fixtureArtifactUrl).arrayBuffer()
  const instance = await WebAssembly.instantiate(bytes)
  const exports = instance.instance.exports

  if (!(exports.memory instanceof WebAssembly.Memory)
    || !isWasmFunctionExport(exports.malloc)
    || !isWasmFunctionExport(exports.free)
    || !isWasmFunctionExport(exports.daw_audio_core_run_graph_fixture)) {
    throw new Error('The shared graph fixture runner exports are unavailable.')
  }

  const allocation = exports.malloc(fixtureBytes.byteLength + fixture.channelCount * Uint32Array.BYTES_PER_ELEMENT
    + fixture.channelCount * fixture.frames * Float32Array.BYTES_PER_ELEMENT)

  if (allocation === 0) throw new Error('Could not allocate malformed fixture.')

  try {
    const pointersOffset = allocation + fixtureBytes.byteLength
    const outputOffset = pointersOffset + fixture.channelCount * Uint32Array.BYTES_PER_ELEMENT
    new Uint8Array(exports.memory.buffer, allocation, fixtureBytes.byteLength).set(fixtureBytes)
    const memory = new DataView(exports.memory.buffer)

    for (let channel = 0; channel < fixture.channelCount; channel += 1) {
      memory.setUint32(pointersOffset + channel * Uint32Array.BYTES_PER_ELEMENT,
        outputOffset + channel * fixture.frames * Float32Array.BYTES_PER_ELEMENT, true)
    }

    expect(exports.daw_audio_core_run_graph_fixture(allocation, fixtureBytes.byteLength, pointersOffset)).not.toBe(0)
  } finally {
    exports.free(allocation)
  }

  const native = Bun.spawnSync({
    cmd: [nativeFixtureRunnerUrl.pathname],
    stdin: fixtureBytes,
    stdout: 'pipe',
  })

  expect(native.exitCode).toBe(3)
})

test('the backend capability matrix is covered by executable graph fixtures', () => {
  const capabilities = new Set(portableGraphParityFixtures.map((fixture) => fixture.capability))

  const processorKinds = new Set(portableGraphParityFixtures.flatMap((fixture) =>
    fixture.processorKind && fixture.portableEligible !== false ? [fixture.processorKind] : []))

  expect(portableWasmCapabilityMatrix.chains && capabilities.has('chains')).toBe(true)
  expect(portableWasmCapabilityMatrix.fullBlockAutomation && capabilities.has('fullBlockAutomation')).toBe(true)
  expect(portableWasmCapabilityMatrix.processorEvents && capabilities.has('fullBlockAutomation')).toBe(true)
  expect(portableWasmCapabilityMatrix.sidechains && capabilities.has('sidechains')).toBe(true)
  expect(portableWasmCapabilityMatrix.synthMidi && capabilities.has('synthMidi')).toBe(true)
  expect(portableWasmCapabilityMatrix.mixerAutomation && capabilities.has('mixerAutomation')).toBe(true)
  expect(portableWasmCapabilityMatrix.variableBlocks && capabilities.has('variableBlocks')).toBe(true)
  expect(portableWasmCapabilityMatrix.nonfiniteInputSanitization && capabilities.has('nonfinite')).toBe(true)
  expect(portableWasmCapabilityMatrix.processorKinds.every((kind) => processorKinds.has(kind))).toBe(true)
  expect(portableGraphParityFixtures
    .filter((fixture) => fixture.processorKind === 'reverb')
    .every((fixture) => fixture.portableEligible !== false
      && fixture.portableUnsupportedReason === undefined)).toBe(true)
  const reverbFixtures = portableGraphParityFixtures.filter((fixture) => fixture.processorKind === 'reverb')
  expect(reverbFixtures.length).toBeGreaterThan(0)
  expect(reverbFixtures.every((fixture) =>
    fixture.knownGapIds?.every((gap) => REVERB_KNOWN_GAP_IDS.some((knownGap) => knownGap === gap)) ?? false)).toBe(true)
  expect([...portableWasmCapabilityMatrix.sampleRatesHz].sort()).toEqual([...new Set(
    portableGraphParityFixtures.filter((fixture) => fixture.capability === 'sampleRates').map((fixture) => fixture.sampleRateHz),
  )].sort())
  expect(portableWasmCapabilityMatrix.maxInputBuses).toBe(Math.max(...portableGraphParityFixtures.map((fixture) => fixture.inputBusCount)))
  expect(portableWasmCapabilityMatrix.maxChannels).toBe(Math.max(...portableGraphParityFixtures.map((fixture) => fixture.channelCount)))
  expect(portableWasmCapabilityMatrix.maxReverbProcessors).toBe(32)
})

test('the reverb impulse characterization inspects each planar channel', () => {
  const fixture = portableGraphParityFixtures.find((candidate) => candidate.name === 'reverb-impulse-partitions-reset')

  if (!fixture) throw new Error('The reverb impulse fixture is unavailable.')
  expect(isPlanarImpulseFixtureInput(fixture.input, fixture.channelCount)).toBe(true)
  expect(fixture.input.slice(2).every((sample) => sample === 0)).toBe(false)
})

test('the browser reverb worklet stays bounded under sustained input and emits a tail', async () => {
  const base = portableGraphParityFixtures.find((candidate) => candidate.name === 'reverb-sine-48000')
  const state = base?.legacyReverb?.state

  if (!base || !state) throw new Error('The reverb worklet characterization state is unavailable.')
  const frames = 3 * 48_000
  const sustainedFrames = 2 * 48_000
  const input = new Float32Array(frames * 2)

  for (let frame = 0; frame < sustainedFrames; frame += 1) {
    input[frame] = 0.25
    input[frames + frame] = -0.125
  }

  const fixture: PortableGraphParityFixture = {
    ...base,
    name: 'reverb-worklet-sustained-bounded-tail',
    frames,
    input,
    maxFramesPerBlock: 4_096,
    blockPartitions: [...Array.from({ length: 35 }, () => 4_096), 640],
    legacyReverb: { state: { ...state, decaySec: 2.2 } },
  }

  const output = await renderLegacyReverbFixture(fixture, fixture.legacyReverb)
  let peak = 0
  let energy = 0
  let tailPeak = 0

  for (const plane of output) {
    for (let frame = 0; frame < plane.length; frame += 1) {
      const sample = plane[frame] ?? 0
      expect(Number.isFinite(sample)).toBe(true)
      peak = Math.max(peak, Math.abs(sample))
      energy += sample * sample

      if (frame >= sustainedFrames) tailPeak = Math.max(tailPeak, Math.abs(sample))
    }
  }

  const rms = Math.sqrt(energy / (output.length * frames))
  expect(peak).toBeLessThan(2)
  expect(rms).toBeLessThan(0.75)
  expect(tailPeak).toBeGreaterThan(1e-5)
})
