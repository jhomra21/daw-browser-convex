import { describe, expect, test } from 'bun:test'
import { getNativePanGains } from './native-pan-gains'

describe('native mixer pan gains', () => {
  test.each([
    [-1, 0, Math.SQRT2],
    [-0.5, Math.cos(Math.PI / 8) * Math.SQRT2, Math.sin(Math.PI / 8) * Math.SQRT2],
    [0, 1, 1],
    [0.5, Math.cos(3 * Math.PI / 8) * Math.SQRT2, Math.sin(3 * Math.PI / 8) * Math.SQRT2],
    [1, 0, Math.SQRT2],
  ])('matches the native law at pan %s', (pan, left, right) => {
    const gains = getNativePanGains(pan)
    expect(gains.left).toBeCloseTo(left, 6)
    expect(gains.right).toBeCloseTo(right, 6)
  })
})
