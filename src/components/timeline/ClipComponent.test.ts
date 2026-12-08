import { expect, test } from 'bun:test'
import {
  getMidiPreviewNoteLayout,
  getVisibleMidiBarIndices,
  getVisibleMidiNoteProjection,
} from '~/lib/timeline-midi-rendering'

test('bounds MIDI bar indices to the visible slice at extreme zoom', () => {
  expect(getVisibleMidiBarIndices({
    clipDurationSec: 10_000,
    windowStartSec: 5_000.001,
    windowEndSec: 5_000.002,
    barDurationSec: 2,
  })).toBeNull()
  expect(getVisibleMidiBarIndices({
    clipDurationSec: 10_000,
    windowStartSec: 4_998,
    windowEndSec: 5_002,
    barDurationSec: 2,
  })).toEqual({ firstBar: 2499, lastBar: 2501 })
})

test('culls MIDI notes wholly outside a deep slice before projection', () => {
  expect(getVisibleMidiNoteProjection({
    noteBeat: 0,
    noteLength: 1,
    midiOffsetBeats: 0,
    secondsPerBeat: 0.5,
    windowStartSec: 5_000,
    windowEndSec: 5_000.001,
  })).toBeNull()
  expect(getVisibleMidiNoteProjection({
    noteBeat: 10_002,
    noteLength: 1,
    midiOffsetBeats: 0,
    secondsPerBeat: 0.5,
    windowStartSec: 5_000,
    windowEndSec: 5_000.001,
  })).toBeNull()
})

test('keeps MIDI preview notes thin and centred when the pitch range is small', () => {
  const innerHeightPx = 83
  const oneNote = getMidiPreviewNoteLayout({ minPitch: 60, maxPitch: 60, innerHeightPx })
  const twoPitches = getMidiPreviewNoteLayout({ minPitch: 60, maxPitch: 63, innerHeightPx })

  expect(oneNote.noteHeightPx).toBe(Math.floor(innerHeightPx / 12))
  expect(twoPitches.noteHeightPx).toBe(oneNote.noteHeightPx)
  expect(oneNote.noteTopPx(60) + oneNote.noteHeightPx / 2).toBe(innerHeightPx / 2)
  expect(twoPitches.noteTopPx(63)).toBe(innerHeightPx - twoPitches.noteTopPx(60) - twoPitches.noteHeightPx)
  expect(twoPitches.noteTopPx(63)).toBeLessThan(twoPitches.noteTopPx(60))
})

test('fits a wide MIDI pitch range inside the preview without growing the notes', () => {
  const innerHeightPx = 83
  const wide = getMidiPreviewNoteLayout({ minPitch: 36, maxPitch: 96, innerHeightPx })

  expect(wide.noteHeightPx).toBe(Math.floor(innerHeightPx / 12))
  expect(wide.noteTopPx(96)).toBe(0)
  expect(wide.noteTopPx(36) + wide.noteHeightPx).toBeCloseTo(innerHeightPx, 6)

  for (const range of [0, 1, 5, 11, 12, 40, 127]) {
    const layout = getMidiPreviewNoteLayout({ minPitch: 0, maxPitch: range, innerHeightPx })

    expect(layout.noteTopPx(range)).toBeGreaterThanOrEqual(0)
    expect(layout.noteTopPx(0) + layout.noteHeightPx).toBeLessThanOrEqual(innerHeightPx + 1e-6)
  }
})
