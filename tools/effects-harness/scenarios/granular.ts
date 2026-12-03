// Acceptance tests G1 to G10 (f) from instruments-research-2026-11-27/granular.md, rendered through the production wasm core:
// level across grain size, density and Shape, the note-off cut, key follow, the window's ends and asymmetry across Shape, the grain
// read and its alias, jittered onsets, density changes and Spray in seconds, the scan and the source end, stereo sources and Spread,
// and the window tables.
import { peakFrequencyHz, stepRatio } from '../instrument-dsp'
import { correlation, maxStep, peakAbs, rmsDb } from '../dsp'
import { instruments, sampleAsset } from '../instruments'
import type { Family } from './index'
import type { Harness, Scenario } from '../harness'
import type { GranularParams } from '../../../packages/shared/src/granular-params'
import { constant, linearToDb, noise, ramp, silence, sine } from '../signals'

const rates = [48000] as const

// The grain window of a Shape, from its definition (Granulator III's Classic grain): the Hann crossfaded into a sharp attack with an
// exponential decay as Shape leaves 0.5 towards 0, mirrored above it. Zero at both ends.
const sharpWindow = (phase: number) => {
  const edge = Math.exp(-5)

  return (phase < 0.03 ? 0.5 - 0.5 * Math.cos(Math.PI * phase / 0.03) : 1) * (Math.exp(-5 * phase) - edge) / (1 - edge)
}

const windowOf = (skew: number, phase: number) => {
  const mirrored = skew > 0.5
  const x = mirrored ? 1 - phase : phase
  const crossfade = 2 * (mirrored ? 1 - skew : skew)

  return (0.5 - 0.5 * Math.cos(2 * Math.PI * x)) * crossfade + sharpWindow(x) * (1 - crossfade)
}

// The mean of the squared window: the power a grain carries, which the core's level normalisation divides by.
const windowPower = (skew: number) => {
  const steps = 4096

  return Array.from({ length: steps }, (_, step) => windowOf(skew, (step + 0.5) / steps) ** 2).reduce((sum, value) => sum + value, 0) / steps
}

// The research asked for "spread across all 9 <= 3 dB", which contradicts its own 1/sqrt(max(1, overlap)) formula: a cloud that
// does not overlap (density x grain < 1) is silent between grains, so its time-averaged RMS is lower by design. The core never
// boosts a sparse cloud, so the level is held across the settings whose clouds overlap, and a sparse cloud peaks no higher than its
// source (the Hermite read of noise overshoots its peaks, so by up to 1.5 dB; the boost this guards against was +15 dB). The peak is not checked on overlapping clouds: independent grains of noise sum towards a Gaussian, whose peak runs above
// the uniform source's by crest factor (+3 dB at 64 grains) with the gain well under unity.
const levelSpread: Scenario = {
  effect: 'granular',
  name: 'g1-level-across-grain-size-and-density',
  rates,
  run: async (h) => {
    const source = noise(4 * h.rate, 0.5, 5)
    const asset = sampleAsset('noise', h.rate, source)
    const sourcePeak = peakAbs(source)

    // A cloud overlaps when the power of its grains reaches the core's floor of 0.5 (kGranularMinimumCloudPower); a sparser one is
    // quieter than the source by design, and its window's power is what Shape changes.
    for (const skew of [0, 0.5, 1]) {
      const power = windowPower(skew)
      const overlapping: number[] = []
      let sparsePeakAboveSource = -Infinity

      for (const grainSizeMs of [20, 100, 1000]) {
        for (const densityHz of [2, 20, 200]) {
          const granular = instruments.granular(asset, { grainSizeMs, densityHz, 'shape': skew })
          const output = await h.renderInstrument(granular, { frames: 3 * h.rate, notes: [{ frame: 0, pitch: 60, velocity: 1 }] })
          const level = rmsDb(output[0], h.rate, 3 * h.rate)
          const peakAboveSource = linearToDb(peakAbs(output[0]) / sourcePeak)
          const overlaps = densityHz * grainSizeMs / 1000 * power >= 0.5

          if (overlaps) overlapping.push(level)
          else sparsePeakAboveSource = Math.max(sparsePeakAboveSource, peakAboveSource)

          h.info(`RMS, Shape ${skew}, grain ${grainSizeMs} ms, density ${densityHz} Hz`, level, 'dBFS')
          h.info(`Peak above the source, Shape ${skew}, grain ${grainSizeMs} ms, density ${densityHz} Hz`, peakAboveSource, 'dB')

          if (skew === 0.5 && grainSizeMs === 20 && densityHz === 2) await h.wav('quietest', output)
        }
      }

      h.atMost(`RMS spread across the settings whose clouds overlap, Shape ${skew}`, Math.max(...overlapping) - Math.min(...overlapping), 3, 'dB', 'G1; report: 31 dB swing (D1), default 64-grain cap')
      h.atMost(`output peak above the source peak, worst of the settings whose clouds do not overlap, Shape ${skew}`, sparsePeakAboveSource, 1.5, 'dB', 'G1: no boost (up to +15 dB before); the Hermite read overshoots the peaks of white noise by about +1.3 dB')
    }
  },
}

// The source is a 220 Hz sine with spray 0, so every grain is coherent and the steady steps are small; the off lands at 8 phases.
const noteOff: Scenario = {
  effect: 'granular',
  name: 'g2-note-off-cut',
  rates,
  run: async (h) => {
    const granular = instruments.granular(sampleAsset('sine220', h.rate, sine(4 * h.rate, 220, h.rate, 0.5)), { grainSizeMs: 100, densityHz: 20, spray: 0 })
    const window = Math.round(0.005 * h.rate)
    const first = 2 * h.rate
    let worst = { ratio: 0, step: 0 }

    for (let trial = 0; trial < 8; trial += 1) {
      const frame = first + trial * Math.round(h.rate / 220 / 8)
      const output = await h.renderInstrument(granular, { frames: frame + window, notes: [{ frame: 0, pitch: 60, velocity: 1, offFrame: frame }] })
      const ratio = stepRatio(output[0], frame, window, 10 * window)

      if (ratio > worst.ratio) {
        worst = { ratio, step: maxStep(output[0], frame, frame + window) }
        await h.wav('note-off', output)
      }
    }

    h.info('largest step in the 5 ms after the last note-off', worst.step, '', 'engine before: 1.10 against 0.033 elsewhere (D6)')
    h.atMost('largest step after the last note-off / largest step in the 50 ms before, worst of 8 phases', worst.ratio, 2, '', 'G2')
  },
}

const keyFollow: Scenario = {
  effect: 'granular',
  name: 'g3-key-follow',
  rates,
  run: async (h) => {
    const granular = instruments.granular(sampleAsset('sine1k', h.rate, sine(4 * h.rate, 1000, h.rate, 0.5)), { grainSizeMs: 100, densityHz: 20, spray: 0 })
    const size = 65536
    const from = Math.round(0.5 * h.rate)

    const peak = async (pitch: number) =>
      peakFrequencyHz((await h.renderInstrument(granular, { frames: from + size, notes: [{ frame: 0, pitch, velocity: 1 }] }))[0], h.rate, from, size)

    const root = await peak(60)

    for (const pitch of [48, 72]) h.within(`note ${pitch} against note 60 as pitch error`, 1200 * Math.log2(await peak(pitch) / root) - 100 * (pitch - 60), 0, 5, 'cents', 'G3: key follow 100%')
  },
}

// A DC source makes the grain window the whole signal. The second grain of a 2 Hz cloud starts at 0.5 s, the note's attack long over,
// and 100 ms (4800 frames) later it ends.
const skewedGrain = async (h: Harness, skew: number) => {
  const dc = sampleAsset('dc', h.rate, constant(2 * h.rate, 0.5))
  const length = grainOf(h, 100)
  const start = h.rate / 2

  const output = (await h.renderInstrument(instruments.granular(dc, { 'shape': skew, grainSizeMs: 100, densityHz: 2, spray: 0, stereoSpread: 0 }),
    { frames: start + length + 64, notes: [{ frame: 0, pitch: 60, velocity: 1 }] }))[0]

  return { length, start, output, grain: output.subarray(start, start + length + 2) }
}

// G4 (f): the window is zero at both ends at every Shape, and Shape moves the energy: the attack is sharp and the decay exponential
// at 0, the grain symmetric at 0.5, and the mirror of 0 at 1.
const windowSkew: Scenario = {
  effect: 'granular',
  name: 'g4-window-shape',
  rates,
  run: async (h) => {
    const centroids: number[] = []

    for (const skew of [0, 0.5, 1]) {
      const { length, start, output, grain } = await skewedGrain(h, skew)
      const peak = peakAbs(grain)
      const ends = Math.max(...[start - 2, start - 1, start, start + length - 3, start + length - 2, start + length - 1, start + length, start + length + 1].map((frame) => Math.abs(output[frame])))
      let [energy, moment] = [0, 0]

      grain.forEach((value, frame) => {
        energy += value ** 2
        moment += value ** 2 * frame / length
      })

      centroids.push(moment / energy)
      h.atMost(`Shape ${skew}: largest level within 2 frames of either end of a grain, against its peak`, ends / peak, 1e-3, '', 'G4; the Gaussian before ended at 0.0211 (D2). A sharp end is a 3% raised-cosine ramp, 2 frames of it is 2.4e-4 and the table read adds its own error')
      h.info(`Shape ${skew}: energy centroid of the grain, 0 its start and 1 its end`, moment / energy, '')
      await h.wav(`shape-${skew}`, [output, output])
    }

    h.atMost('Shape 0: energy centroid (sharp attack, exponential decay)', centroids[0], 0.15, '', 'G4; the exponential alone has 0.1')
    h.within('Shape 0.5: energy centroid (symmetric)', centroids[1], 0.5, 0.01, '', 'G4')
    h.atLeast('Shape 1: energy centroid (exponential attack, abrupt end)', centroids[2], 0.85, '', 'G4')
    h.within('Shape 0 against Shape 1: centroids mirror each other', centroids[0] + centroids[2], 1, 0.01, '', 'G4')

    // The decay of Shape 0 is exponential: a quarter of a grain later it is e^-1.25 of what it was.
    const { grain, length } = await skewedGrain(h, 0)
    h.within('Shape 0: level at the middle of the grain / at a quarter of it', Math.abs(grain[Math.round(length / 2)] / grain[Math.round(length / 4)]), 0.2865, 0.02, '', 'G4: exp(-5 * 0.25) with a rate of 5 per grain')

    // And its attack is sharp: it reaches 90% of its peak within 5% of the grain.
    const peak = peakAbs(grain)
    const rise = grain.findIndex((value) => Math.abs(value) >= 0.9 * peak)
    h.atMost('Shape 0: frames to 90% of the peak, as a part of the grain', rise / length, 0.05, '', 'G4')
  },
}


const grainOf = (h: { rate: number }, grainMs: number) => Math.round(grainMs * 0.001 * h.rate)

// One 200 ms Hann grain of a sine at `position` 0.5, played `pitchSemitones` away. The grain is the whole sound (density 0.25 Hz), so its
// ideal is known to the sample: the source read at 0.5 * (N - 1) + age * ratio under the window.
const singleGrain = async (
  h: Harness, source: Float32Array, pitchSemitones: number, hiQuality = true,
) => (await h.renderInstrument(
  instruments.granular(sampleAsset('tone', h.rate, source), { grainSizeMs: 200, densityHz: 0.25, spray: 0, stereoSpread: 0, pitchSemitones, hiQuality }),
  { frames: grainOf(h, 200) + 64, notes: [{ frame: 0, pitch: 60, velocity: 1 }] },
))[0]

const hannAt = (age: number, length: number) => 0.5 - 0.5 * Math.cos(2 * Math.PI * age / (length - 1))

// The ideal of a sine of amplitude 0.5 at `frequencyHz` through the grain, from the frame `start` (the engine starts a grain on the
// frame of the note or the next; the best of the first three is taken, as the interpolation is what is measured).
const idealGrain = (h: Harness, frequencyHz: number, pitchSemitones: number, start: number) => {
  const length = grainOf(h, 200)
  const sourceFrames = 4 * h.rate
  const ratio = 2 ** (pitchSemitones / 12)
  const first = 0.5 * (sourceFrames - 1)

  return Float64Array.from({ length: length + 64 }, (_, frame) => {
    const age = frame - start

    return age < 0 || age >= length ? 0 : 0.5 * hannAt(age, length) * Math.sin(2 * Math.PI * frequencyHz * (first + ratio * age) / h.rate)
  })
}

// Error of `output` against `gain` times the best-aligned ideal, in dB re the ideal, over the middle of the grain (the note's attack and
// the window's ends are left out), with the gain and the alignment that fit best.
const grainError = (h: Harness, output: Float32Array, frequencyHz: number, pitchSemitones: number, gain?: number) => {
  const from = 600
  const to = grainOf(h, 200) - 600

  return [0, 1, 2].map((start) => {
    const ideal = idealGrain(h, frequencyHz, pitchSemitones, start)
    let cross = 0
    let power = 0

    for (let frame = from; frame < to; frame += 1) {
      cross += output[frame] * ideal[frame]
      power += ideal[frame] ** 2
    }

    const fitted = gain ?? cross / power
    let error = 0

    for (let frame = from; frame < to; frame += 1) error += (output[frame] - fitted * ideal[frame]) ** 2

    return { gain: fitted, db: 10 * Math.log10(error / (fitted ** 2 * power) + 1e-30) }
  }).reduce((best, candidate) => candidate.db < best.db ? candidate : best)
}

// Amplitude of the component at `frequencyHz` under the Hann grain window, by least squares on the windowed sine and cosine.
const grainComponent = (h: Harness, output: Float32Array, frequencyHz: number) => {
  const length = grainOf(h, 200)
  let [ss, sc, cc, so, co] = [0, 0, 0, 0, 0]

  for (let frame = 600; frame < length - 600; frame += 1) {
    const window = hannAt(frame, length)
    const sin = window * Math.sin(2 * Math.PI * frequencyHz * frame / h.rate)
    const cos = window * Math.cos(2 * Math.PI * frequencyHz * frame / h.rate)
    ss += sin * sin
    sc += sin * cos
    cc += cos * cos
    so += sin * output[frame]
    co += cos * output[frame]
  }

  const determinant = ss * cc - sc * sc

  return Math.hypot((so * cc - co * sc) / determinant, (co * ss - so * sc) / determinant)
}

// G6 (f): 2, 5 and 10 kHz sines read 0.37 and 7.13 st up and 3.37 st down (so the Hermite and the band-limited read are both measured),
// and the alias of a 15 kHz sine 12 st up.
const interpolation: Scenario = {
  effect: 'granular',
  name: 'g6-interpolation-and-alias',
  rates,
  run: async (h) => {
    for (const pitchSemitones of [0.37, 7.13, -3.37]) {
      const gain = grainError(h, await singleGrain(h, sine(4 * h.rate, 100, h.rate, 0.5), pitchSemitones), 100, pitchSemitones).gain

      for (const [frequencyHz, limit] of [[2000, -70], [5000, -45], [10000, -25]] as const) {
        const { db } = grainError(h, await singleGrain(h, sine(4 * h.rate, frequencyHz, h.rate, 0.5), pitchSemitones), frequencyHz, pitchSemitones, gain)
        h.atMost(`interpolation error, ${frequencyHz} Hz at ${pitchSemitones > 0 ? '+' : ''}${pitchSemitones} st`, db, limit, 'dB', 'G6; linear read before: -44 / -28 / -16 dB at +0 st')
      }
    }

    const alias = await singleGrain(h, sine(4 * h.rate, 15000, h.rate, 0.5), 12)
    h.atMost('15 kHz sine 12 st up: alias at 18 kHz', linearToDb(grainComponent(h, alias, 18000)), -60, 'dBFS', 'G6; no prefilter before: a loud 18 kHz tone (D5)')
    await h.wav('alias-15k-up-12', [alias, alias])
    h.info('15 kHz sine 12 st up, Hi-Quality off: alias at 18 kHz', linearToDb(grainComponent(h, await singleGrain(h, sine(4 * h.rate, 15000, h.rate, 0.5), 12, false), 18000)), 'dBFS', 'G6: the Hermite read alone')
  },
}

const normalizedAutocorrelation = (signal: Float32Array, from: number, to: number, lag: number) => {
  let energy = 0
  let lagged = 0

  for (let frame = from; frame < to; frame += 1) {
    energy += signal[frame] ** 2
    lagged += signal[frame] * signal[frame + lag]
  }

  return lagged / energy
}

// G7 (f): onsets, the density change and Spray in seconds.
const jitter: Scenario = {
  effect: 'granular',
  name: 'g7-jitter-density-step-and-spray-seconds',
  rates,
  run: async (h) => {
    const noiseAsset = sampleAsset('noise', h.rate, noise(4 * h.rate, 0.5, 9))
    const lag = Math.round(h.rate / 12)

    const periodic = async (jitterAmount: number) => normalizedAutocorrelation(
      (await h.renderInstrument(instruments.granular(noiseAsset, { grainSizeMs: 100, densityHz: 12, spray: 0, stereoSpread: 0, jitter: jitterAmount }),
        { frames: 4 * h.rate, notes: [{ frame: 0, pitch: 60, velocity: 1 }] }))[0],
      h.rate / 2, 3.5 * h.rate, lag)

    h.info('autocorrelation at 1 / density, jitter 0', await periodic(0), '', 'D9: 1.000 at spray 0')
    h.atMost('autocorrelation at 1 / density, jitter 100%', await periodic(1), 0.2, '', 'G7')

    // Density 0.25 Hz plays one 20 ms grain at the note and the next four seconds on. The step to 100 Hz at 1.5 s must bring a grain in
    // within one new period (10 ms) and one grain (20 ms), not at 4 s.
    const dc = sampleAsset('dc', h.rate, constant(2 * h.rate, 0.5))
    const slow = instruments.granular(dc, { grainSizeMs: 20, densityHz: 0.25, spray: 0, stereoSpread: 0 })
    const fast = instruments.granular(dc, { grainSizeMs: 20, densityHz: 100, spray: 0, stereoSpread: 0 })
    const step = 563 * 128
    const output = (await h.renderInstrument(slow, { frames: 3 * h.rate, notes: [{ frame: 0, pitch: 60, velocity: 1 }], republish: { frame: step, state: fast.state } }))[0]
    let first = step

    while (first < output.length && Math.abs(output[first]) < 1e-4) first += 1

    h.atMost('seconds from the density step 0.25 -> 100 Hz to the first new grain', (first - step) / h.rate, 0.01 + 0.02, 's', 'G7; before: the next onset of the old 4 s period (D10)')

    // A ramp source of the same slope on a 2 s and a 20 s file: a grain's level tells where in the source it started, so the spread
    // of the levels is the spread of Spray in seconds. K is level per second of position, from two spray-free positions.
    const slope = 0.04
    const spray = 0.05
    const grains = { grainSizeMs: 10, densityHz: 40, stereoSpread: 0 }

    const peaks = async (seconds: number, position: number, spraySeconds: number, length: number) => {
      const asset = sampleAsset('ramp', h.rate, ramp(seconds * h.rate, 0, slope * seconds))
      const out = (await h.renderInstrument(instruments.granular(asset, { ...grains, position, spray: spraySeconds }), { frames: length, notes: [{ frame: 0, pitch: 60, velocity: 1 }] }))[0]
      const block = h.rate / 40

      return Array.from({ length: Math.floor(length / block) - 2 }, (_, index) => peakAbs(out.subarray((index + 2) * block, (index + 3) * block)))
    }

    const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length
    const [low, high] = await Promise.all([peaks(2, 0.4, 0, h.rate), peaks(2, 0.6, 0, h.rate)])
    const perSecond = (mean(high) - mean(low)) / 0.4

    const spread = (values: readonly number[]) => {
      const centre = mean(values)

      return Math.sqrt(mean(values.map((value) => (value - centre) ** 2))) / perSecond
    }

    const [short, long] = [spread(await peaks(2, 0.5, spray, 10 * h.rate)), spread(await peaks(20, 0.5, spray, 10 * h.rate))]
    h.within('spread of grain starts at Spray 0.05 s on a 2 s file', short, spray / Math.sqrt(3), 0.003, 's', 'G7: uniform +-0.05 s')
    h.within('spread on a 20 s file / on a 2 s file', long / short, 1, 0.05, '', 'G7; before: 10 (Spray was a fraction of the file, D12)')
  },
}

// G8 (f): the source end and the scan.
const scan: Scenario = {
  effect: 'granular',
  name: 'g8-source-end-and-scan',
  rates,
  run: async (h) => {
    const edge = sampleAsset('dc', h.rate, constant(2 * h.rate, 0.5))

    const out = (await h.renderInstrument(instruments.granular(edge, { grainSizeMs: 100, densityHz: 12, position: 0.98, spray: 0, stereoSpread: 0 }),
      { frames: 2 * h.rate, notes: [{ frame: 0, pitch: 60, velocity: 1 }] }))[0]

    h.atMost('largest step of 100 ms grains on a DC source at position 0.98', maxStep(out, 0, out.length), 0.01, '', 'G8; before: 0.122 (D11)')

    // A ramp source: the mean level over whole grain periods follows the mean start of the grains. K is level per second of position.
    const seconds = 10
    const source = sampleAsset('ramp', h.rate, ramp(seconds * h.rate, 0, 0.08 * seconds))
    const grains = { grainSizeMs: 20, densityHz: 50, spray: 0, stereoSpread: 0 }
    const note = [{ frame: 0, pitch: 60, velocity: 1 }]
    const mean = (signal: Float32Array, from: number, to: number) => signal.subarray(from, to).reduce((sum, value) => sum + value, 0) / (to - from)

    const meanAt = async (patch: Partial<GranularParams>, from: number) =>
      mean((await h.renderInstrument(instruments.granular(source, { ...grains, ...patch }), { frames: from + h.rate, notes: note }))[0], from, from + h.rate)

    const perSecond = (await meanAt({ position: 0.5 }, h.rate) - await meanAt({ position: 0.3 }, h.rate)) / (0.2 * seconds)
    const scanned = { position: 0.1, scan: true, scanSpeed: 1, scanDistance: 1, scanLoop: true }
    const advance = (await meanAt(scanned, 2 * h.rate) - await meanAt(scanned, h.rate)) / perSecond
    h.within('mean grain start advance per second at Scan 1 s/s, 50 Hz', advance, 1, 0.01, 's', 'G8')
  },
}

// G9 (f): a stereo source stays stereo, and Spread decorrelates the two sides.
const stereo: Scenario = {
  effect: 'granular',
  name: 'g9-stereo-source-and-spread',
  rates,
  run: async (h) => {
    const left = noise(2 * h.rate, 0.5, 4)
    const leftOnly = { assetKey: 'left-only', sampleRate: h.rate, planes: [left, silence(left.length)] }
    const mono = sampleAsset('mono', h.rate, left)
    const note = [{ frame: 0, pitch: 60, velocity: 1 }]
    const grains = { grainSizeMs: 100, densityHz: 20, spray: 0.05 }
    const play = (asset: typeof mono, stereoSpread: number) => h.renderInstrument(instruments.granular(asset, { ...grains, stereoSpread }), { frames: 2 * h.rate, notes: note })
    const [stereoOut, stereoSpread, monoOut, monoSpread] = await Promise.all([play(leftOnly, 0), play(leftOnly, 0.5), play(mono, 0), play(mono, 1)])
    h.atMost('right channel of a hard-left stereo source, Spread 0', rmsDb(stereoOut[1], h.rate / 2, 2 * h.rate), -60, 'dBFS', 'G9')
    h.atMost('right channel of a hard-left stereo source, Spread 50%', rmsDb(stereoSpread[1], h.rate / 2, 2 * h.rate), -60, 'dBFS', 'G9')

    h.within('left of the stereo source against the same signal as a mono source at the centre', rmsDb(stereoOut[0], h.rate / 2, 2 * h.rate) - rmsDb(monoOut[0], h.rate / 2, 2 * h.rate), 3.01, 0.1, 'dB', 'G9: balance on stereo, constant power on mono; before 0 dB')
    h.atLeast('left/right correlation of a mono source, Spread 0', correlation(monoOut[0], monoOut[1], h.rate / 2, 2 * h.rate), 0.99, '', 'G9')
    h.atMost('left/right correlation of a mono source, Spread 100%', correlation(monoSpread[0], monoSpread[1], h.rate / 2, 2 * h.rate), 0.5, '', 'G9; before: pan only, still near 1')
  },
}

// G10 (f): the window tables against the closed forms, and the cost of a grain.
const windowTable: Scenario = {
  effect: 'granular',
  name: 'g10-window-table-and-cost',
  rates,
  run: async (h) => {
    const length = grainOf(h, 100)
    const dc = sampleAsset('dc', h.rate, constant(2 * h.rate, 0.5))

    // The Hann (0.5) reads the table of the closed form within 1e-5. The 3% raised-cosine attack of the sharp window is the steepest part
    // of any shape (its second derivative bounds the linear table read at about 6e-4). A grain reads the table row nearest to its Shape
    // (32 steps, 0.4 is 0.00625 from its row), so a Shape between rows is the window of its row: off by up to a step's change.
    for (const skew of [0, 0.25, 0.4, 0.5, 0.75, 1]) {
      const out = (await h.renderInstrument(instruments.granular(dc, { 'shape': skew, grainSizeMs: 100, densityHz: 2, spray: 0, stereoSpread: 0 }),
        { frames: length + 64, notes: [{ frame: 0, pitch: 60, velocity: 1 }] }))[0]

      const worst = [0, 1, 2].map((start) => {
        const ideal = Array.from({ length: length + 64 }, (_, frame) => frame - start < 0 || frame - start >= length ? 0 : windowOf(skew, (frame - start) / (length - 1)))
        let [cross, power] = [0, 0]

        for (let frame = 100; frame < length - 100; frame += 1) {
          cross += out[frame] * ideal[frame]
          power += ideal[frame] ** 2
        }

        const gain = cross / power

        return Math.max(...ideal.slice(100, length - 100).map((value, index) => Math.abs(out[index + 100] / gain - value)))
      }).reduce((best, candidate) => Math.min(best, candidate))

      h.atMost(`Shape ${skew} window: largest difference from the closed form`, worst, skew === 0.5 ? 1e-5 : skew === 0.4 ? 0.02 : 1e-3, '', 'G10')
    }

    // 64 grains sounding (200 Hz, 320 ms) against the same render with one 5 ms grain a note: the difference over the grain-samples.
    const cloud = { grainSizeMs: 320, densityHz: 200, maxGrains: 64, spray: 0, stereoSpread: 0 }
    const heavy = instruments.granular(dc, cloud)
    const light = instruments.granular(dc, { grainSizeMs: 5, densityHz: 0.25, spray: 0, stereoSpread: 0 })
    const seconds = 6
    const note = [{ frame: 0, pitch: 60, velocity: 1 }]

    const best = async (instrument: typeof heavy) => {
      let fastest = Infinity

      for (let run = 0; run < 3; run += 1) {
        const started = performance.now()
        await h.renderInstrument(instrument, { frames: seconds * h.rate, notes: note })
        fastest = Math.min(fastest, performance.now() - started)
      }

      return fastest
    }

    const grainSamples = 64 * (seconds * h.rate - grainOf(h, 320))
    const idle = await best(light)
    h.atMost('cost of a grain-sample with 64 grains (Hermite read, window table), wasm in bun', (await best(heavy) - idle) * 1e6 / grainSamples, 4.5, 'ns', 'G10: the linear read with the closed-form window and per-sample pan cost 5.2 ns here; wall clock, best of three')
    h.info('cost of a grain-sample with 64 grains 7.13 st up (band-limited read), wasm in bun', (await best(instruments.granular(dc, { ...cloud, pitchSemitones: 7.13 })) - idle) * 1e6 / grainSamples, 'ns', 'G6')
    h.info('cost of a grain-sample with 64 grains 12 st up, Hi-Quality off (Hermite read), wasm in bun', (await best(instruments.granular(dc, { ...cloud, pitchSemitones: 12, hiQuality: false })) - idle) * 1e6 / grainSamples, 'ns', 'G6')
    // 8% of one core at 48 kHz is 26 ns a grain-sample at 64 grains; a wall-clock row on a busy machine swings by more than that margin, so it informs.
    h.info('cost of a grain-sample with 64 grains 12 st up (band-limited read, Hi-Quality), wasm in bun', (await best(instruments.granular(dc, { ...cloud, pitchSemitones: 12 })) - idle) * 1e6 / grainSamples, 'ns', 'G6: target 26 ns (8% of one core); the Best sinc cost about 90 ns')
  },
}

export const granular: Family = {
  scenarios: [levelSpread, noteOff, keyFollow, windowSkew, interpolation, jitter, scan, stereo, windowTable],
  notEncoded: [
    'G4 window sidelobe levels; G5 backend parity.',
  ],
}
