import { clamp, synthFilterMagnitude, type SynthEnvelopeParams, type SynthFilterCurve, type SynthWave } from '@daw-browser/shared'

const pathFromPoints = (points: readonly [number, number][]) => (
  points.map(([x, y], index) => `${index === 0 ? 'M' : 'L'}${x.toFixed(2)},${y.toFixed(2)}`).join(' ')
)

// The classic wave at `morph` 0; the shaped waves are the ones native/audio-core/src/dsp/synth_oscillator.h renders, before band-limiting.
const waveValue = (wave: SynthWave, phase: number, morph: number) => {
  if (wave === 'sine') return Math.sin(phase * Math.PI * 2)

  if (wave === 'square') return phase < 0.5 - 0.45 * morph ? 1 : -1

  const saw = (cycle: number) => cycle * 2 - 1

  if (wave === 'sawtooth') return saw(phase) - morph * saw((phase + 0.5) % 1)
  const peak = 0.5 + 0.45 * morph

  return phase < peak ? -1 + 2 * phase / peak : 1 - 2 * (phase - peak) / (1 - peak)
}

export function createSynthWavePath(wave: SynthWave, width: number, height: number, morph = 0): string {
  const padding = 4
  const steps = 64
  const middle = height / 2
  const amplitude = (height - padding * 2) / 2
  const points: Array<[number, number]> = []

  for (let index = 0; index <= steps; index += 1) {
    const phase = index / steps

    points.push([
      padding + phase * (width - padding * 2),
      middle - waveValue(wave, phase, morph) * amplitude,
    ])
  }

  return pathFromPoints(points)
}

export function createSynthEnvelopePath(
  envelope: SynthEnvelopeParams,
  width: number,
  height: number,
): string {
  const padding = 6
  const holdSec = 0.5
  const total = Math.max(0.001, envelope.attackSec + envelope.decaySec + holdSec + envelope.releaseSec)
  const x = (time: number) => padding + time / total * (width - padding * 2)
  const y = (level: number) => padding + (1 - clamp(level, 0, 1)) * (height - padding * 2)

  return pathFromPoints([
    [x(0), y(0)],
    [x(envelope.attackSec), y(1)],
    [x(envelope.attackSec + envelope.decaySec), y(envelope.sustain)],
    [x(envelope.attackSec + envelope.decaySec + holdSec), y(envelope.sustain)],
    [x(total), y(0)],
  ])
}

export function createSynthFilterResponsePath(
  curve: SynthFilterCurve,
  width: number,
  height: number,
): string {
  // The analytic response of the core's filter, so opening the editor
  // never allocates or starts an audio context solely for visualization.
  const padding = 6
  const steps = 48
  const logMin = Math.log(20)
  const logMax = Math.log(20_000)
  const points: Array<[number, number]> = []

  for (let index = 0; index <= steps; index += 1) {
    const fraction = index / steps
    const sampleFrequencyHz = Math.exp(logMin + (logMax - logMin) * fraction)
    const magnitudeDb = 20 * Math.log10(synthFilterMagnitude(curve, sampleFrequencyHz, 48_000))
    const x = padding + fraction * (width - padding * 2)
    const y = padding + (clamp(magnitudeDb, -48, 18) - 18) / -66 * (height - padding * 2)
    points.push([x, y])
  }

  return pathFromPoints(points)
}
