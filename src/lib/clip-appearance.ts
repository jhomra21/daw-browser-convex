import { isHexColor } from '@daw-browser/shared'

// How a clip paints its colour: one opaque body, a header strip, and content (waveform, notes, name, fade lines) whose colour is
// chosen against the body so it stays readable on any clip colour, theme token or user-picked hex.

type Rgb = readonly [number, number, number]

const WHITE: Rgb = [255, 255, 255]
const BLACK: Rgb = [0, 0, 0]
const MUTED_TINT: Rgb = [156, 163, 175]
const FALLBACK: Rgb = [107, 114, 128]
const MIN_CONTENT_CONTRAST = 4.5

const BODY_LIGHTEN = 0.32
const SELECTED_BODY_LIGHTEN = 0.6
const MUTED_WASH = 0.72
const FADE_SHADE_ALPHA = '2e'

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))

const channel = (hex: string, index: number) => parseInt(hex.slice(index, index + 2), 16)

const hexToRgb = (hex: string): Rgb => {
  const full = hex.length === 4 ? `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}` : hex

  return [channel(full, 1), channel(full, 3), channel(full, 5)]
}

const encode = (linear: number) => {
  const value = clamp(linear, 0, 1)

  return Math.round((value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055) * 255)
}

const oklchPattern = /^oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+)(?:deg)?\s*(?:\/[^)]*)?\)$/i

const oklchToRgb = (value: string): Rgb | undefined => {
  const match = oklchPattern.exec(value.trim())

  if (!match) return undefined
  const lightness = Number(match[1]) / (match[2] === '%' ? 100 : 1)
  const hue = (Number(match[4]) * Math.PI) / 180
  const a = Number(match[3]) * Math.cos(hue)
  const b = Number(match[3]) * Math.sin(hue)
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3

  return [
    encode(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    encode(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    encode(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ]
}

const parseColor = (value: string): Rgb => (isHexColor(value) ? hexToRgb(value) : oklchToRgb(value)) ?? FALLBACK

const hexChannel = (value: number) => clamp(Math.round(value), 0, 255).toString(16).padStart(2, '0')

const toHex = ([r, g, b]: Rgb) => `#${hexChannel(r)}${hexChannel(g)}${hexChannel(b)}`

// Whole channels, so the contrast checked here is the contrast of the hex the canvas and the DOM paint.
const mixChannel = (from: number, to: number, amount: number) => Math.round(from + (to - from) * amount)

const mix = (from: Rgb, to: Rgb, amount: number): Rgb => [
  mixChannel(from[0], to[0], amount),
  mixChannel(from[1], to[1], amount),
  mixChannel(from[2], to[2], amount),
]

const linearChannel = (value: number) => {
  const unit = value / 255

  return unit <= 0.04045 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4
}

const rgbLuminance = ([r, g, b]: Rgb) => 0.2126 * linearChannel(r) + 0.7152 * linearChannel(g) + 0.0722 * linearChannel(b)

const rgbContrast = (a: Rgb, b: Rgb) => {
  const first = rgbLuminance(a)
  const second = rgbLuminance(b)

  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05)
}

export const luminance = (color: string) => rgbLuminance(parseColor(color))

export const contrastRatio = (a: string, b: string) => rgbContrast(parseColor(a), parseColor(b))

// A tint of the clip colour reads as part of the clip; plain black or white is the fallback when no tint reaches the target.
const readableOn = (surface: Rgb, base: Rgb): Rgb => {
  const candidates = [mix(base, BLACK, 0.82), mix(base, WHITE, 0.92), BLACK, WHITE]

  return candidates.find((candidate) => rgbContrast(candidate, surface) >= MIN_CONTENT_CONTRAST) ?? WHITE
}

export type ClipAppearanceState = { selected: boolean; muted: boolean }

export const clipAppearance = (color: string, state: ClipAppearanceState) => {
  const base = state.muted ? mix(parseColor(color), MUTED_TINT, MUTED_WASH) : parseColor(color)
  const body = mix(base, WHITE, state.selected ? SELECTED_BODY_LIGHTEN : BODY_LIGHTEN)
  const content = readableOn(body, base)
  const bodyHex = toHex(body)
  const contentHex = toHex(content)

  return {
    header: toHex(base),
    body: bodyHex,
    border: toHex(mix(base, BLACK, 0.35)),
    separator: toHex(mix(base, BLACK, 0.25)),
    // Waveform, notes and fade lines.
    content: contentHex,
    // The clip name, set against the header.
    text: toHex(readableOn(base, base)),
    // Bar lines inside the body: part of the clip colour, under the content, never lighter or darker than a tint of it.
    grid: toHex(mix(body, content, 0.14)),
    // Audio start and end silence inside the clip: the body, a step toward the content colour.
    pad: toHex(mix(body, content, 0.1)),
    fadeShade: contentHex + FADE_SHADE_ALPHA,
  }
}
