import { describe, expect, test } from 'bun:test'
import { synthFilterMagnitude, synthFilterQ, synthResonanceForOldQ, type SynthFilterCurve } from './synth-filter'

const curve = (patch: Partial<SynthFilterCurve> = {}): SynthFilterCurve => ({
  mode: 'lowpass', slope: 12, frequencyHz: 1000, resonance: 0, highpassHz: 20, ...patch,
})

const db = (value: number) => 20 * Math.log10(value)

describe('synth filter resonance law', () => {
  test('0 is Butterworth, 100 percent has no damping, and the knob only rises', () => {
    expect(synthFilterQ(0)).toBeCloseTo(Math.SQRT1_2, 12)
    expect(synthFilterQ(1)).toBe(Infinity)

    let previous = 0

    for (let step = 0; step <= 100; step += 1) {
      const q = synthFilterQ(step / 100)

      expect(q).toBeGreaterThan(previous)
      previous = q
    }
  })

  test('an old linear Q maps to the knob that has the same peak at the cutoff', () => {
    for (const q of [0.8, 1, 2, 5, 10, 20, 30]) {
      expect(synthFilterQ(synthResonanceForOldQ(q))).toBeCloseTo(q, 9)
    }
  })

  test('the old default Q 0.7 and every Q below Butterworth land on 0', () => {
    expect(synthResonanceForOldQ(0.7)).toBe(0)
    expect(synthResonanceForOldQ(0.0001)).toBe(0)
  })

  test('the whole old range stays under 100 percent', () => {
    expect(synthResonanceForOldQ(30)).toBeLessThan(0.9)
  })
})

describe('synth filter magnitude', () => {
  test('a 12 dB low-pass is -3 dB at the cutoff at 0 and peaks at Q otherwise', () => {
    expect(db(synthFilterMagnitude(curve(), 1000, 48000))).toBeCloseTo(-3.0103, 3)
    expect(synthFilterMagnitude(curve({ resonance: synthResonanceForOldQ(10) }), 1000, 48000)).toBeCloseTo(10, 6)
  })

  test('the high-pass mirrors the low-pass, the band-pass peaks at 0 dB, the notch nulls the centre', () => {
    expect(db(synthFilterMagnitude(curve({ mode: 'highpass' }), 1000, 48000))).toBeCloseTo(-3.0103, 3)
    expect(synthFilterMagnitude(curve({ mode: 'bandpass', resonance: 0.5 }), 1000, 48000)).toBeCloseTo(1, 9)
    expect(synthFilterMagnitude(curve({ mode: 'notch', resonance: 0.5 }), 1000, 48000)).toBeLessThan(1e-9)
  })

  test('the band-pass keeps a unity peak at 100 percent instead of going silent', () => {
    expect(synthFilterMagnitude(curve({ mode: 'bandpass', resonance: 1 }), 1000, 48000)).toBeCloseTo(1, 9)
  })

  test('24 dB falls twice as fast and is -3 dB at the cutoff at 0 resonance (4th-order Butterworth)', () => {
    const lowpass = curve({ slope: 24 })

    expect(db(synthFilterMagnitude(lowpass, 1000, 48000))).toBeCloseTo(-3.0103, 3)
    expect(db(synthFilterMagnitude(lowpass, 8000, 48000)) / db(synthFilterMagnitude(curve(), 8000, 48000))).toBeGreaterThan(1.9)
  })

  test('the series high-pass is off at 20 Hz and a 12 dB Butterworth above', () => {
    expect(synthFilterMagnitude(curve({ frequencyHz: 20000 }), 100, 48000)).toBeCloseTo(
      synthFilterMagnitude(curve({ frequencyHz: 20000, highpassHz: 20 }), 100, 48000), 12)
    expect(db(synthFilterMagnitude(curve({ frequencyHz: 20000, highpassHz: 400 }), 400, 48000))).toBeCloseTo(-3.0103, 1)
  })

  test('only a low-pass or high-pass has a 24 dB slope', () => {
    expect(synthFilterMagnitude(curve({ mode: 'bandpass', slope: 24, resonance: 0.5 }), 700, 48000))
      .toBe(synthFilterMagnitude(curve({ mode: 'bandpass', slope: 12, resonance: 0.5 }), 700, 48000))
  })
})
