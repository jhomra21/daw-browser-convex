import { describe, expect, test } from 'bun:test'
import { isClipMovePress } from './clip-gesture-target'
import { waveformCanvasSize } from '~/lib/waveform-canvas'

test('only a clip title bar starts a move from a regular-sized clip', () => {
  const title = new EventTarget()
  const body = new EventTarget()

  expect(isClipMovePress([title], title, 80, 48)).toBe(true)
  expect(isClipMovePress([body], title, 80, 48)).toBe(false)
})

describe('clip waveform backing size', () => {
  test('uses effective horizontal density without shrinking CSS width', () => {
    const size = waveformCanvasSize({ cssWidthPx: 4096, cssHeightPx: 47, devicePixelRatio: 3 })
    expect(size.cssWidthPx).toBe(4096)
    expect(size.backingWidthPx).toBe(12288)
    expect(size.contextScaleX).toBe(3)
  })
})
