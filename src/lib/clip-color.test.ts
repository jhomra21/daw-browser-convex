import { describe, expect, test } from 'bun:test'
import { resolveClipColor, trackColorForClip } from './clip-color'

const tokens = {
  'clip-audio': '#22c55e',
  'clip-midi': '#3b82f6',
  'clip-recording': '#ef4444',
}

describe('clip color helpers', () => {
  test('resolves default clip tokens and preserves custom colors', () => {
    expect(resolveClipColor('clip-audio', tokens)).toBe('#22c55e')
    expect(resolveClipColor('clip-midi', tokens)).toBe('#3b82f6')
    expect(resolveClipColor('clip-recording', tokens)).toBe('#ef4444')
    expect(resolveClipColor('#f2994a', tokens)).toBe('#f2994a')
    expect(resolveClipColor('timeline-surface', tokens)).toBe('#22c55e')
  })

  test('uses only custom hex track colors for clips', () => {
    expect(trackColorForClip('#f2994a')).toBe('#f2994a')
    expect(trackColorForClip('timeline-surface')).toBeUndefined()
    expect(trackColorForClip('clip-audio')).toBeUndefined()
    expect(trackColorForClip(undefined)).toBeUndefined()
  })
})
