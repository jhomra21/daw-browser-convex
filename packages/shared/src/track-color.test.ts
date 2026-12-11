import { describe, expect, test } from 'bun:test'

import { TRACK_COLOR_PALETTE, nextTrackColor } from './track-color'

const palette = (index: number) => {
  const color = TRACK_COLOR_PALETTE[index]

  if (!color) throw new Error('Palette index out of range.')

  return color
}

describe('next track color', () => {
  test('palette entries are distinct normalized hex colors', () => {
    expect(new Set(TRACK_COLOR_PALETTE).size).toBe(TRACK_COLOR_PALETTE.length)

    for (const color of TRACK_COLOR_PALETTE) expect(color).toMatch(/^#[0-9a-f]{6}$/)
  })

  test('an empty project starts at the first palette color', () => {
    expect(nextTrackColor([])).toBe(palette(0))
  })

  test('each new track takes the next palette color in order', () => {
    const tracks: Array<{ color?: string }> = []

    for (let index = 0; index < TRACK_COLOR_PALETTE.length; index += 1) {
      const color = nextTrackColor(tracks)

      expect(color).toBe(palette(index))
      tracks.push({ color })
    }
  })

  test('cycles back to the first color once every palette color is used', () => {
    const tracks = TRACK_COLOR_PALETTE.map((color) => ({ color }))

    expect(nextTrackColor(tracks)).toBe(palette(0))
    expect(nextTrackColor([...tracks, { color: palette(0) }])).toBe(palette(1))
  })

  test('skips used colors and fills the first gap', () => {
    expect(nextTrackColor([{ color: palette(0) }, { color: palette(2) }])).toBe(palette(1))
    expect(nextTrackColor([{ color: palette(1) }])).toBe(palette(0))
  })

  test('ignores tracks without a palette color and compares case-insensitively', () => {
    expect(nextTrackColor([{}, { color: undefined }, { color: '#123456' }, { color: 'timeline-surface' }])).toBe(palette(0))
    expect(nextTrackColor([{ color: palette(0).toUpperCase() }])).toBe(palette(1))
  })

  test('is deterministic for the same tracks', () => {
    const tracks = [{ color: palette(3) }, { color: palette(0) }]

    expect(nextTrackColor(tracks)).toBe(nextTrackColor([...tracks].reverse()))
  })
})
