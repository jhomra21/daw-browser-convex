// The v1 effect worklets still carry the armed track's input monitoring (live-mixer-runtime connectRecordingMonitor), so they get the same
// DSP checks as the core's harness (native/audio-core/tests/dsp_harness_*.cpp), with the same gates where the two compute alike.
import { describe, expect, test } from 'bun:test'
import { evaluateAsset, type EvaluatedProcessor, type ProcessorConstructor } from '../test-support/worklet-evaluate'
import { autoFilterWorklet, delayWorklet, limiterWorklet, modulationWorklet, saturatorWorklet } from './worklet-manifest'

const RATE = 48_000
const BLOCK = 128

type Parameters = Record<string, number | Float32Array>

const sine = (hz: number, amplitude: number, frames: number) =>
  Float32Array.from({ length: frames }, (_, n) => amplitude * Math.sin(2 * Math.PI * hz * n / RATE))

const create = async (modulePath: string, processorName: string, processorKind?: string) => {
  const evaluated = await evaluateAsset(modulePath)
  const Processor: ProcessorConstructor | undefined = evaluated.registered.get(processorName)

  if (!Processor) throw new Error(`${processorName} was not registered.`)
  const processor = new Processor(processorKind ? { processorOptions: { processorKind } } : undefined)

  return { processor, Processor }
}

type State = Record<string, boolean | number | string>

const configure = (processor: EvaluatedProcessor, revision: number, state: State) => {
  processor.port.onmessage?.({ data: { type: 'configure', version: 1, revision, state } })
}

// Runs the input through the processor in 128-frame blocks; a number parameter holds for the whole run, an array is read per frame.
const render = (
  { processor, Processor }: { processor: EvaluatedProcessor; Processor: ProcessorConstructor },
  input: Float32Array,
  parameters: Parameters,
  between?: (start: number) => void,
) => {
  const output = new Float32Array(input.length)
  const defaults = Object.fromEntries((Processor.parameterDescriptors ?? []).map(({ name, defaultValue }) => [name, defaultValue]))

  for (let start = 0; start < input.length; start += BLOCK) {
    between?.(start)
    const length = Math.min(BLOCK, input.length - start)
    const left = input.slice(start, start + length)
    const out = [new Float32Array(length), new Float32Array(length)]

    const blockParameters = Object.fromEntries(Object.entries({ ...defaults, ...parameters }).map(([name, value]) =>
      [name, value instanceof Float32Array ? value.subarray(start, start + length) : Float32Array.of(value)]))

    processor.process([[left, left]], [out], blockParameters)
    output.set(out[0], start)
  }

  return output
}

const fft = (real: Float64Array, imaginary: Float64Array) => {
  const size = real.length

  for (let index = 1, other = 0; index < size; index += 1) {
    let bit = size >> 1

    for (; other & bit; bit >>= 1) other ^= bit
    other ^= bit

    if (index < other) {
      ;[real[index], real[other]] = [real[other], real[index]]
      ;[imaginary[index], imaginary[other]] = [imaginary[other], imaginary[index]]
    }
  }

  for (let length = 2; length <= size; length <<= 1) {
    const angle = -2 * Math.PI / length

    for (let start = 0; start < size; start += length) {
      for (let k = 0; k < length / 2; k += 1) {
        const cosine = Math.cos(angle * k)
        const sinus = Math.sin(angle * k)
        const a = start + k
        const b = a + length / 2
        const tr = real[b] * cosine - imaginary[b] * sinus
        const ti = real[b] * sinus + imaginary[b] * cosine

        real[b] = real[a] - tr
        imaginary[b] = imaginary[a] - ti
        real[a] += tr
        imaginary[a] += ti
      }
    }
  }
}

const dB = (value: number) => 20 * Math.log10(Math.max(value, 1e-12))

const ALIAS_WARMUP = 8192
const ALIAS_FFT = 16384
const ALIAS_HZ = 15_000

// The largest bin of a 15 kHz tone's spectrum other than the tone (coherent: bin 5120): every harmonic past it is past Nyquist, so it is all alias.
const aliasDbfs = (output: Float32Array) => {
  const real = new Float64Array(ALIAS_FFT)
  const imaginary = new Float64Array(ALIAS_FFT)
  let windowSum = 0

  for (let n = 0; n < ALIAS_FFT; n += 1) {
    const phase = 2 * Math.PI * n / ALIAS_FFT
    const window = 0.35875 - 0.48829 * Math.cos(phase) + 0.14128 * Math.cos(2 * phase) - 0.01168 * Math.cos(3 * phase)

    windowSum += window
    real[n] = window * output[ALIAS_WARMUP + n]
  }

  fft(real, imaginary)
  const centre = ALIAS_HZ * ALIAS_FFT / RATE
  let largest = 0

  for (let bin = 1; bin < ALIAS_FFT / 2; bin += 1) {
    if (Math.abs(bin - centre) <= 8) continue
    largest = Math.max(largest, Math.hypot(real[bin], imaginary[bin]))
  }

  return dB(2 * largest / windowSum)
}

const aliasInput = () => sine(ALIAS_HZ, 0.5, ALIAS_WARMUP + ALIAS_FFT)

const largestStep = (signal: Float32Array, from: number, to: number) => {
  let largest = 0

  for (let n = from; n < to; n += 1) largest = Math.max(largest, Math.abs(signal[n + 1] - signal[n]))

  return largest
}

describe('v1 saturator worklet', () => {
  test('a bypassed Saturator passes the input delayed by its latency', async () => {
    const rig = await create(saturatorWorklet.modulePath, saturatorWorklet.processorName)
    configure(rig.processor, 1, { enabled: false, curve: 'soft', hiQuality: true })
    const input = sine(1000, 0.5, 4800)
    const output = render(rig, input, {})
    let worst = 0

    // The bypass fades in over 10 ms; after it the output is the input from STAGE_LATENCY_FRAMES (3) frames ago.
    for (let n = 1200; n < input.length; n += 1) worst = Math.max(worst, Math.abs(output[n] - input[n - 3]))
    expect(worst).toBeLessThan(1e-6)
  })

  test('standard quality evaluates the curve directly: alias level at 15 kHz, drive 24 dB, stays at its -8.6 dBFS (Hi-Quality alone reduces it)', async () => {
    const rig = await create(saturatorWorklet.modulePath, saturatorWorklet.processorName)
    configure(rig.processor, 1, { enabled: true, curve: 'soft', hiQuality: false })

    expect(aliasDbfs(render(rig, aliasInput(), { 'saturator.driveDb': 24 }))).toBeGreaterThan(-9.6)
  })
})

describe('v1 delay worklet', () => {
  // The RBJ band-pass (constant 0 dB peak) the filter is designed to match, as the magnitude of its transfer function.
  const rbjMagnitude = (centreHz: number, octaves: number, hz: number) => {
    const omega = 2 * Math.PI * centreHz / RATE
    const alpha = Math.sin(omega) * Math.sinh(0.5 * Math.log(2) * octaves * omega / Math.sin(omega))
    const w = 2 * Math.PI * hz / RATE
    const numerator = Math.hypot(alpha * (1 - Math.cos(2 * w)), alpha * Math.sin(2 * w))
    const denominator = Math.hypot(1 + alpha - 2 * Math.cos(omega) * Math.cos(w) + (1 - alpha) * Math.cos(2 * w), 2 * Math.cos(omega) * Math.sin(w) - (1 - alpha) * Math.sin(2 * w))

    return numerator / denominator
  }

  test('the feedback band-pass keeps the RBJ response at static settings (within 0.5 dB)', async () => {
    let worst = 0

    for (const { centre, octaves } of [{ centre: 1000, octaves: 0.5 }, { centre: 3000, octaves: 1 }, { centre: 800, octaves: 3 }]) {
      for (const ratio of [0.5, 0.8, 1, 1.25, 2]) {
        const hz = Math.round(centre * ratio / 10) * 10
        const rig = await create(delayWorklet.modulePath, delayWorklet.processorName)
        configure(rig.processor, 1, { enabled: true, syncLeft: false, syncRight: false, filterEnabled: true })
        const input = sine(hz, 0.25, 9600)

        const output = render(rig, input, {
          'delay.timeMs': 1, 'delay.timeRightMs': 1, 'delay.feedback': 0, 'delay.dryWet': 1, 'delay.filterHz': centre, 'delay.filterWidth': octaves,
        })

        let sine0 = 0
        let cosine0 = 0

        for (let n = 4800; n < 9600; n += 1) {
          sine0 += output[n] * Math.sin(2 * Math.PI * hz * n / RATE)
          cosine0 += output[n] * Math.cos(2 * Math.PI * hz * n / RATE)
        }

        const measured = dB(2 * Math.hypot(sine0, cosine0) / 4800 / 0.25)
        worst = Math.max(worst, Math.abs(measured - dB(rbjMagnitude(centre, octaves, hz))))
      }
    }

    expect(worst).toBeLessThan(0.5)
  })

  test('sweeping Filter Hz at feedback 0.8 leaves nothing above 4 kHz (it was -91 dBFS, the gate is -100)', async () => {
    const frames = 96_000
    const rig = await create(delayWorklet.modulePath, delayWorklet.processorName)
    configure(rig.processor, 1, { enabled: true, syncLeft: false, syncRight: false, filterEnabled: true })
    const filterHz = Float32Array.from({ length: frames }, (_, n) => 200 * 40 ** (0.5 + 0.5 * Math.sin(2 * Math.PI * 7 * n / RATE)))

    const output = render(rig, sine(800, 0.06, frames), {
      'delay.timeMs': 5, 'delay.timeRightMs': 5, 'delay.feedback': 0.8, 'delay.dryWet': 1, 'delay.filterHz': filterHz, 'delay.filterWidth': 2,
    })

    // Four cascaded RBJ high-passes at 4 kHz: what the sweep makes of the loop above the tone's own leak.
    const w = 2 * Math.PI * 4000 / RATE
    const alpha = Math.sin(w) / (2 * Math.SQRT1_2)
    const a0 = 1 + alpha
    const b0 = 0.5 * (1 + Math.cos(w)) / a0
    const b1 = -(1 + Math.cos(w)) / a0
    const a1 = -2 * Math.cos(w) / a0
    const a2 = (1 - alpha) / a0
    const high = Float64Array.from(output)

    for (let pass = 0; pass < 4; pass += 1) {
      let x1 = 0
      let x2 = 0
      let y1 = 0
      let y2 = 0

      for (let n = 0; n < frames; n += 1) {
        const x = high[n]
        const y = b0 * x + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2

        x2 = x1; x1 = x; y2 = y1; y1 = y
        high[n] = y
      }
    }

    let loudest = 0
    let residual = 0

    for (let n = 4800; n < frames; n += 1) {
      loudest = Math.max(loudest, Math.abs(output[n]))
      residual = Math.max(residual, Math.abs(high[n]))
    }

    expect(loudest).toBeLessThan(1)
    expect(dB(residual)).toBeLessThanOrEqual(-100)
  })
})

describe('v1 limiter worklet', () => {
  test('a lookahead change crossfades instead of dropping the audio', async () => {
    const rig = await create(limiterWorklet.modulePath, limiterWorklet.processorName)
    configure(rig.processor, 1, { enabled: true, lookaheadMs: 1.5 })
    const frames = 24_000
    // Off a zero crossing of the tone, where an abrupt end of the audio steps by most of its level.
    const change = 9728
    const input = sine(1000, 0.5, frames)

    const output = render(rig, input, {}, (start) => {
      if (start === change) configure(rig.processor, 2, { enabled: true, lookaheadMs: 6 })
    })

    const tone = largestStep(output, 4000, change - 100)

    // The tone's own step is 0.0654; the crossfade of 1.5 ms and 6 ms (4.5 cycles apart) may add the fade's own slope, not a gap.
    expect(largestStep(output, change - 2, change + 1500)).toBeLessThanOrEqual(1.25 * tone)
    // Settled, the output is the input delayed by the new lookahead (6 ms = 288 frames).
    let worst = 0

    for (let n = change + 1500; n < frames; n += 1) worst = Math.max(worst, Math.abs(output[n] - input[n - 288]))
    expect(worst).toBeLessThan(1e-4)
  })
})

describe('v1 autofilter worklet', () => {
  test('standard quality drive evaluates tanh directly: alias level at 15 kHz, drive 24 dB, stays at its -32.6 dBFS', async () => {
    const rig = await create(autoFilterWorklet.modulePath, autoFilterWorklet.processorName)
    configure(rig.processor, 1, { enabled: true, hiQuality: false })

    expect(aliasDbfs(render(rig, aliasInput(), { 'autofilter.frequencyHz': 20_000, 'autofilter.driveDb': 24 }))).toBeGreaterThan(-33.6)
  })
})

describe('v1 chorus worklet', () => {
  test('vintage saturation evaluates tanh directly: alias level at 15 kHz stays at its -35.2 dBFS', async () => {
    const rig = await create(modulationWorklet.modulePath, modulationWorklet.processorName, 'chorus')
    configure(rig.processor, 1, { enabled: true, mode: 'vintage', depthMs: 0, mix: 1 })

    expect(aliasDbfs(render(rig, aliasInput(), {}))).toBeGreaterThan(-36.2)
  })
})
