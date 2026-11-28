import { describe, expect, test } from 'bun:test'
import type { SynthFilterMode, SynthFilterShape } from '@daw-browser/shared'
import {
  createSynthEnvelopePath,
  createSynthFilterResponsePath,
  createSynthWavePath,
} from './synth-visualizations'

const shape = (mode: SynthFilterMode, frequencyHz: number): SynthFilterShape => ({ mode, slope: 12, frequencyHz, resonance: 0, highpassHz: 20 })

describe('synth visualizations', () => {
  test('draws distinct mathematical waveform paths', () => {
    const sine = createSynthWavePath('sine', 120, 40)
    const square = createSynthWavePath('square', 120, 40)

    expect(sine).toStartWith('M4.00,20.00')
    expect(square).toStartWith('M4.00,4.00')
    expect(sine).not.toBe(square)
  })

  test('includes attack, decay, sustain, and release envelope stages', () => {
    expect(createSynthEnvelopePath(
      { attackSec: 0.1, decaySec: 0.2, sustain: 0.4, releaseSec: 0.3 },
      220,
      52,
    )).toBe('M6.00,46.00 L24.91,6.00 L62.73,30.00 L157.27,30.00 L214.00,46.00')
  })

  test('keeps zero and extreme envelope coordinates within the inset drawing area', () => {
    const coordinates = (path: string) => Array.from(
      path.matchAll(/[ML](\d+\.\d+),(\d+\.\d+)/g),
      (match) => [Number(match[1]), Number(match[2])],
    )

    for (const envelope of [
      { attackSec: 0, decaySec: 0, sustain: 0, releaseSec: 0 },
      { attackSec: 60, decaySec: 60, sustain: 1, releaseSec: 60 },
    ]) {
      for (const [x, y] of coordinates(createSynthEnvelopePath(envelope, 220, 64))) {
        expect(x).toBeGreaterThanOrEqual(6)
        expect(x).toBeLessThanOrEqual(214)
        expect(y).toBeGreaterThanOrEqual(6)
        expect(y).toBeLessThanOrEqual(58)
      }
    }
  })

  test('changes the static filter response with filter mode and cutoff', () => {
    const lowpass = createSynthFilterResponsePath(shape('lowpass', 1000), 240, 60)
    const highpass = createSynthFilterResponsePath(shape('highpass', 1000), 240, 60)
    const openLowpass = createSynthFilterResponsePath(shape('lowpass', 12_000), 240, 60)

    expect(lowpass).not.toBe(highpass)
    expect(lowpass).not.toBe(openLowpass)
  })

  test('draws the 24 dB slope, the resonance peak and the series high-pass', () => {
    const base = shape('lowpass', 1000)
    const path = (updates: Partial<SynthFilterShape>) => createSynthFilterResponsePath({ ...base, ...updates }, 240, 60)

    expect(path({ slope: 24 })).not.toBe(path({}))
    expect(path({ resonance: 0.8 })).not.toBe(path({}))
    expect(path({ highpassHz: 400 })).not.toBe(path({}))
  })

  test('draws low-pass and high-pass responses in opposite directions', () => {
    const lowpass = createSynthFilterResponsePath(shape('lowpass', 1000), 240, 60)
    const highpass = createSynthFilterResponsePath(shape('highpass', 1000), 240, 60)
    const yCoordinates = (path: string) => path.match(/,(\d+\.\d+)/g)?.map((match) => Number(match.slice(1))) ?? []
    const lowpassY = yCoordinates(lowpass)
    const highpassY = yCoordinates(highpass)

    expect(lowpassY[0]).toBeLessThan(lowpassY.at(-1) ?? 0)
    expect(highpassY[0]).toBeGreaterThan(highpassY.at(-1) ?? 0)
  })
})
