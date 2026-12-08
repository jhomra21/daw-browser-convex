import { describe, expect, test } from 'bun:test'
import { clipAppearance, contrastRatio, luminance } from './clip-appearance'

const states = [
  { selected: false, muted: false },
  { selected: true, muted: false },
  { selected: false, muted: true },
  { selected: true, muted: true },
]

const channelSteps = [0, 51, 102, 153, 204, 255]

const everyColor = channelSteps.flatMap((r) => channelSteps.flatMap((g) => channelSteps.map((b) => (
  '#' + [r, g, b].map((channel) => channel.toString(16).padStart(2, '0')).join('')
))))

const opaqueHex = /^#[0-9a-f]{6}$/

describe('contrast ratio', () => {
  test('follows the WCAG definition', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5)
    expect(contrastRatio('#808080', '#808080')).toBe(1)
    expect(luminance('#ffffff')).toBeCloseTo(1, 5)
  })
})

describe('clip appearance', () => {
  test('keeps content and name readable on every colour in every state', () => {
    for (const color of everyColor) {
      for (const state of states) {
        const look = clipAppearance(color, state)

        expect(contrastRatio(look.content, look.body)).toBeGreaterThanOrEqual(4.5)
        expect(contrastRatio(look.text, look.header)).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  test('paints opaque colours the canvas and the DOM both accept', () => {
    for (const color of everyColor) {
      const look = clipAppearance(color, states[0])

      for (const value of [look.header, look.body, look.border, look.separator, look.content, look.text, look.grid, look.pad]) {
        expect(value).toMatch(opaqueHex)
      }
    }
  })

  test('separates the header from the body', () => {
    for (const color of ['#22c55e', '#f6e05e', '#1e3a8a', '#000000']) {
      const look = clipAppearance(color, states[0])

      expect(look.header).not.toBe(look.body)
    }

    // A white clip has no lighter body; its separator line still splits the strip from the body.
    expect(clipAppearance('#ffffff', states[0]).separator).not.toBe(clipAppearance('#ffffff', states[0]).body)
  })

  test('reads theme tokens written as oklch', () => {
    const look = clipAppearance('oklch(0.64 0.15 160)', states[0])

    expect(look.body).toMatch(opaqueHex)
    expect(contrastRatio(look.content, look.body)).toBeGreaterThanOrEqual(4.5)
    // oklch(0.64 0.15 160) is the default audio green.
    expect(clipAppearance('oklch(0.64 0.15 160)', states[0]).header).toBe('#00a76c')
  })

  test('falls back to a neutral clip for an unreadable colour', () => {
    expect(clipAppearance('not-a-colour', states[0]).body).toMatch(opaqueHex)
  })

  test('lightens a selected body and desaturates a muted one', () => {
    const color = '#22c55e'
    const idle = clipAppearance(color, states[0])
    const selected = clipAppearance(color, states[1])
    const muted = clipAppearance(color, states[2])
    const spread = (hex: string) => Math.max(...[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))) - Math.min(...[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)))

    expect(luminance(selected.body)).toBeGreaterThan(luminance(idle.body))
    expect(spread(muted.body)).toBeLessThan(spread(idle.body))
  })

  test('draws grid lines that stay quieter than the content', () => {
    for (const color of everyColor) {
      const look = clipAppearance(color, states[0])

      expect(contrastRatio(look.grid, look.body)).toBeLessThan(contrastRatio(look.content, look.body))
      expect(contrastRatio(look.grid, look.body)).toBeLessThan(2)
    }
  })

  test('tints the silent pad toward the content while fade lines stay visible on it', () => {
    for (const color of everyColor) {
      const look = clipAppearance(color, states[0])

      expect(look.pad).not.toBe(look.body)
      expect(contrastRatio(look.content, look.pad)).toBeGreaterThanOrEqual(3)
    }
  })

  test('shades fades with a translucent tint of the content colour', () => {
    const look = clipAppearance('#f6e05e', states[0])

    expect(look.fadeShade).toBe(look.content + '2e')
  })
})
