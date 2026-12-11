import { describe, expect, test } from 'bun:test'
import { drawWaveformSignal } from './draw-waveform-signal'
import type { WaveformFloatIntervals, WaveformSourceData } from './types'

type Point = readonly [number, number]

const paint = (data: WaveformSourceData, endPx: number, sourceEndFrame: number) => {
  const points: Point[] = []
  const commands: string[] = []

  drawWaveformSignal({
    fillStyle: '',
    beginPath() { commands.push('beginPath') },
    moveTo(x, y) { commands.push('moveTo'); points.push([x, y]) },
    lineTo(x, y) { commands.push('lineTo'); points.push([x, y]) },
    fill() { commands.push('fill') },
    arc() {},
  }, {
    data,
    sourceStartFrame: 0,
    sourceEndFrame,
    startPx: 0,
    endPx,
    topY: 0,
    contentH: 100,
    channelCount: 1,
    style: { maxHeightFraction: 1, minimumThicknessCssPx: 0 },
  })

  return { points, commands }
}

// Spiky, deterministic peaks: every interval differs from its neighbours the way real transients do.
const spikyIntervals = (intervalCount: number, framesPerInterval: number): WaveformFloatIntervals => {
  const values = new Float32Array(intervalCount * 2)

  for (let index = 0; index < intervalCount; index += 1) {
    const peak = 0.15 + 0.7 * (((index * 2654435761) >>> 8) % 100) / 100
    values[index * 2] = -peak
    values[index * 2 + 1] = peak
  }

  return { kind: 'intervals', encoding: 'float32', channels: [values], firstFrame: 0, sampleRate: 48_000, sourceFrameCount: intervalCount * framesPerInterval, framesPerInterval, intervalCount }
}

const upperEdge = (points: readonly Point[]) => points.slice(0, points.length / 2)

const totalVariation = (values: readonly number[]) => values.slice(1).reduce((sum, value, index) => sum + Math.abs(value - (values[index] ?? value)), 0)

describe('drawWaveformSignal smoothing', () => {
  test('samples stay exact: one point per sample at its own x and y', () => {
    const samples = new Float32Array([0.9, -0.2, 0.7, -0.8, 0.1, 0.5, -0.5, 0.3])

    const { points } = paint({ kind: 'samples', channels: [samples], firstFrame: 0, sampleRate: 48_000, sourceFrameCount: 8 }, 80, 8)

    // The sample points plus the closing anchor at the segment end, on each edge.
    expect(points.length).toBe(18)

    samples.forEach((sample, index) => {
      expect(points[index]?.[0]).toBeCloseTo(index * 10, 9)
      expect(points[index]?.[1]).toBeCloseTo(50 - sample * 50, 9)
    })
  })

  test('sparse intervals, a pixel or more apart, stay exact', () => {
    const data = spikyIntervals(10, 100)
    const { points } = paint(data, 100, 1000)
    const upper = upperEdge(points)

    expect(upper.length).toBe(12)
    expect(upper.slice(1, -1).map(([, y]) => y)).toEqual(Array.from(data.channels[0] ?? []).filter((_, index) => index % 2 === 1).map((peak) => 50 - peak * 50))
  })

  test('dense intervals draw a smoother outline than their raw per-pixel envelope', () => {
    const data = spikyIntervals(4000, 10)
    const { points } = paint(data, 100, 40_000)
    const raw = data.channels[0] ?? []

    const rawPeaks = Array.from({ length: 100 }, (_, column) => {
      let peak = 0

      for (let index = column * 40; index < column * 40 + 40; index += 1) {
        peak = Math.max(peak, raw[index * 2 + 1] ?? 0)
      }

      return 50 - peak * 50
    })


    expect(totalVariation(upperEdge(points).map(([, y]) => y))).toBeLessThan(totalVariation(rawPeaks) * 0.8)
  })

  test('dense intervals keep their loudest peak within a small tolerance', () => {
    const data = spikyIntervals(4000, 10)
    const transient = new Float32Array(data.channels[0] ?? [])
    transient[2000 * 2 + 1] = 1
    transient[2000 * 2] = -1

    const { points } = paint({ ...data, channels: [transient] }, 100, 40_000)

    // y = 0 is full scale; the tallest rendered point may sit at most 0.08 of full scale (4 px of 50) lower.
    expect(Math.min(...upperEdge(points).map(([, y]) => y))).toBeLessThanOrEqual(4)
  })

  test('dense intervals paint one continuous closed path inside the segment', () => {
    const { points, commands } = paint(spikyIntervals(4000, 10), 100, 40_000)
    const upper = upperEdge(points)

    expect(commands).toEqual(['beginPath', 'moveTo', ...Array(points.length - 1).fill('lineTo'), 'fill'])
    expect(points.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y) && x >= 0 && x <= 100)).toBe(true)
    expect(upper.every(([x], index) => index === 0 || x >= (upper[index - 1]?.[0] ?? 0))).toBe(true)
    expect(upper[0]?.[0]).toBe(0)
    expect(upper[upper.length - 1]?.[0]).toBe(100)
    expect(points[points.length - 1]?.[0]).toBe(0)
  })
})
