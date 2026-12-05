import { describe, expect, test } from 'bun:test'
import { isClipMovePress } from './ClipComponent'
import { waveformCanvasSize } from '~/lib/waveform-canvas'

test('only a clip title bar starts a move from a regular-sized clip', () => {
  const clip = document.createElement('div')
  const title = document.createElement('div')
  const body = document.createElement('div')
  title.dataset.clipTitleBar = 'true'
  clip.append(title, body)

  expect(isClipMovePress(title, clip, 80, 48)).toBe(true)
  expect(isClipMovePress(body, clip, 80, 48)).toBe(false)
})

describe('clip waveform backing size', () => {
  test('uses effective horizontal density without shrinking CSS width', () => {
    const size = waveformCanvasSize({ cssWidthPx: 4096, cssHeightPx: 47, devicePixelRatio: 3 })
    expect(size.cssWidthPx).toBe(4096)
    expect(size.backingWidthPx).toBe(12288)
    expect(size.contextScaleX).toBe(3)
  })
})
