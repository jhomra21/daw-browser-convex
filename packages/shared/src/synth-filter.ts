import { clamp } from './numeric'
import type { SynthFilterMode } from './synth-params'

// The Synth filter is a zero-delay-feedback state-variable filter with damping k = 1 / Q. Resonance 0 to 1 sets
// k = sqrt(2) (1 - r)^2: Butterworth (Q 0.707) at 0, a peak of Q at the cutoff, and no damping at 1 (it self-oscillates).
// The audio core builds the same law (synth_filter.h); the two must change together.
export const synthFilterQ = (resonance: number) => 1 / (Math.SQRT2 * (1 - resonance) ** 2)

// The knob that has the peak at the cutoff an old stored linear Q had (the audio core read it as an RBJ Q, whose peak at the
// cutoff is Q). A Q under Butterworth was a droop the new knob cannot draw; it lands on 0.
export const synthResonanceForOldQ = (q: number) => clamp(1 - Math.sqrt(1 / (Math.SQRT2 * q)), 0, 1)

export type SynthFilterCurve = {
  mode: SynthFilterMode
  slope: 12 | 24
  frequencyHz: number
  resonance: number
  highpassHz: number
}

// |H| of one 12 dB state-variable stage at x = tan(pi f / fs) / tan(pi fc / fs), the bilinear warp the core's filter has.
const stageMagnitude = (mode: SynthFilterMode, x: number, k: number) => {
  const real = 1 - x * x
  const denominator = Math.hypot(real, k * x)

  if (mode === 'lowpass') return 1 / denominator

  if (mode === 'highpass') return x * x / denominator

  return mode === 'bandpass' ? k * x / denominator : Math.abs(real) / denominator
}

// The 24 dB type is the 4th-order Butterworth poles as two stages; Resonance damps the sharper one (Q 1.31 at 0).
const FIRST_STAGE_DAMPING = 2 * Math.sin(3 * Math.PI / 8)
const SECOND_STAGE_DAMPING = 2 * Math.sin(Math.PI / 8)

// The band-pass has unity gain at the cutoff through k, so the core stops its k at Q 100 (synth_filter.h) instead of at silence.
const BANDPASS_MIN_DAMPING = 0.01

/**
 * The exact magnitude response of the Synth filter at `frequencyHz`: the main stage (two stages for the 24 dB low-pass and
 * high-pass; the band-pass and notch are always 12 dB) times the series 12 dB Butterworth high-pass, which is off at 20 Hz.
 */
export const synthFilterMagnitude = (curve: SynthFilterCurve, frequencyHz: number, sampleRateHz: number) => {
  const warp = (hz: number) => Math.tan(Math.PI * Math.min(hz, 0.499 * sampleRateHz) / sampleRateHz)
  const x = warp(frequencyHz) / warp(curve.frequencyHz)
  const damping = (1 - curve.resonance) ** 2
  const twoStage = curve.slope === 24 && (curve.mode === 'lowpass' || curve.mode === 'highpass')

  const main = twoStage
    ? stageMagnitude(curve.mode, x, FIRST_STAGE_DAMPING) * stageMagnitude(curve.mode, x, SECOND_STAGE_DAMPING * damping)
    : stageMagnitude(curve.mode, x, curve.mode === 'bandpass' ? Math.max(Math.SQRT2 * damping, BANDPASS_MIN_DAMPING) : Math.SQRT2 * damping)

  const highpass = curve.highpassHz <= 20 ? 1 : stageMagnitude('highpass', warp(frequencyHz) / warp(curve.highpassHz), Math.SQRT2)

  return main * highpass
}
