import { describe, expect, test } from 'bun:test'
import { getNativePanGains } from './native-pan-gains'

describe('native mixer pan gains', () => {
  test('matches the native law at representative pan positions', () => {
    const expected = [
      { pan: -1, left: Math.SQRT2, right: 0 },
      { pan: -0.5, left: Math.cos(Math.PI / 8) * Math.SQRT2, right: Math.sin(Math.PI / 8) * Math.SQRT2 },
      { pan: 0, left: 1, right: 1 },
      { pan: 0.5, left: Math.cos(3 * Math.PI / 8) * Math.SQRT2, right: Math.sin(3 * Math.PI / 8) * Math.SQRT2 },
      { pan: 1, left: 0, right: Math.SQRT2 },
    ]

    for (const position of expected) {
      const gains = getNativePanGains(position.pan)
      expect(gains.left).toBeCloseTo(position.left, 6)
      expect(gains.right).toBeCloseTo(position.right, 6)
    }
  })
})
