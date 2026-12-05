import { describe, expect, test } from 'bun:test'
import type { MidiClip } from '@daw-browser/shared'
import { consolidateMidiClips, consolidateOverlaps, consolidateRefusal, consolidateRefusals } from './consolidate-midi'

// 120 bpm: one beat is 0.5 s.
const BPM = 120

const source = (startSec: number, duration: number, midi: Partial<MidiClip>, midiOffsetBeats?: number) => ({
  startSec,
  duration,
  midiOffsetBeats,
  midi: { wave: 'sine', notes: [], ...midi },
})

const note = (id: string, beat: number, length: number, pitch = 60) => ({ id, beat, length, pitch })

describe('consolidateMidiClips', () => {
  test('re-bases notes of two clips to the span start and leaves the gap between them empty', () => {
    const result = consolidateMidiClips({
      bpm: BPM,
      clips: [
        source(2, 2, { notes: [note('a', 0, 1)] }),
        source(6, 2, { notes: [note('b', 1, 1)] }),
      ],
    })

    expect(result?.startSec).toBe(2)
    expect(result?.duration).toBe(6)
    expect(result?.midi.notes).toEqual([note('a', 0, 1), note('b', 9, 1)])
  })

  test('reads each clip through its midiOffsetBeats and drops notes before the offset', () => {
    const result = consolidateMidiClips({
      bpm: BPM,
      clips: [source(4, 2, { notes: [note('early', 0, 1), note('kept', 3, 1)] }, 2)],
    })

    expect(result?.midi.notes).toEqual([note('kept', 1, 1)])
  })

  test('trims a note that starts before the clip window and one that ends after it', () => {
    const result = consolidateMidiClips({
      bpm: BPM,
      clips: [source(0, 2, { notes: [note('head', 0, 3), note('tail', 3, 3)] }, 1)],
    })

    // The offset shifts the notes 1 beat earlier: the head note plays beats 0..2, the tail note beats 2..5 cut to 2..4.
    expect(result?.midi.notes).toEqual([note('head', 0, 2), note('tail', 2, 2)])
  })

  test('keeps a note that starts exactly on the window start and drops one that starts or ends exactly on its edges', () => {
    const result = consolidateMidiClips({
      bpm: BPM,
      clips: [source(0, 2, { notes: [note('onStart', 0, 1), note('onEnd', 4, 1), note('endsAtStart', -1, 1), note('inside', 3, 1)] })],
    })

    expect(result?.midi.notes.map((entry) => entry.id)).toEqual(['onStart', 'inside'])
  })

  test('keeps notes of overlapping clips from both clips', () => {
    const result = consolidateMidiClips({
      bpm: BPM,
      clips: [
        source(0, 4, { notes: [note('a', 4, 1)] }),
        source(2, 4, { notes: [note('b', 0, 1)] }),
      ],
    })

    expect(result?.startSec).toBe(0)
    expect(result?.duration).toBe(6)
    expect(result?.midi.notes).toEqual([note('a', 4, 1), note('b', 4, 1)])
  })

  test('a time range trims every clip to the range and spans the trimmed windows', () => {
    const result = consolidateMidiClips({
      bpm: BPM,
      range: { startSec: 1, endSec: 5 },
      clips: [
        source(0, 3, { notes: [note('crossStart', 0, 6), note('inside', 3, 1), note('outside', 1, 1)] }),
        source(4, 4, { notes: [note('crossEnd', 0, 4), note('after', 4, 1)] }),
      ],
    })

    // Clip one contributes 1..3 s, clip two 4..5 s: the span is 1..5 s, i.e. 8 beats.
    expect(result?.startSec).toBe(1)
    expect(result?.duration).toBe(4)
    expect(result?.midi.notes).toEqual([
      note('crossStart', 0, 4),
      note('inside', 1, 1),
      note('crossEnd', 6, 2),
    ])
  })

  test('re-bases pitch bends and controllers by the same rule and drops those outside the window', () => {
    const result = consolidateMidiClips({
      bpm: BPM,
      clips: [source(2, 2, {
        cc: [{ id: 'in', beat: 1, controller: 1, value: 0.5 }, { id: 'out', beat: 5, controller: 1, value: 0.5 }],
        pitchBends: [{ id: 'bend', beat: 2, value: 0.5 }],
      }, 1)],
    })

    expect(result?.midi.cc).toEqual([{ id: 'in', beat: 0, controller: 1, value: 0.5 }])
    expect(result?.midi.pitchBends).toEqual([{ id: 'bend', beat: 1, value: 0.5 }])
  })

  test('takes the instrument settings from the earliest clip', () => {
    const result = consolidateMidiClips({
      bpm: BPM,
      clips: [
        source(8, 1, { wave: 'square' }),
        source(0, 1, { wave: 'triangle', gain: 0.5, inputChannel: 3 }),
      ],
    })

    expect(result?.midi).toMatchObject({ wave: 'triangle', gain: 0.5, inputChannel: 3 })
  })

  test('a repeated event id from a duplicated clip is dropped so ids stay unique', () => {
    const result = consolidateMidiClips({
      bpm: BPM,
      clips: [
        source(0, 2, { notes: [note('same', 0, 1)] }),
        source(2, 2, { notes: [note('same', 0, 1)] }),
      ],
    })

    expect(result?.midi.notes).toHaveLength(2)
    expect(result?.midi.notes.map((entry) => entry.id)).toEqual(['same', undefined])
  })

  test('a time range is the merged clip bounds, empty space at either end included', () => {
    const result = consolidateMidiClips({
      bpm: BPM,
      range: { startSec: 0, endSec: 10 },
      clips: [source(2, 1, { notes: [note('a', 0, 1)] }), source(6, 1, { notes: [note('b', 0, 1)] })],
    })

    expect(result?.startSec).toBe(0)
    expect(result?.duration).toBe(10)
    expect(result?.midi.notes).toEqual([note('a', 4, 1), note('b', 12, 1)])
  })

  test('returns null when no clip has any length inside the range', () => {
    expect(consolidateMidiClips({ bpm: BPM, range: { startSec: 10, endSec: 12 }, clips: [source(0, 2, {})] })).toBeNull()
    expect(consolidateMidiClips({ bpm: BPM, clips: [] })).toBeNull()
  })
})

describe('consolidateOverlaps', () => {
  test('clips that touch or leave a gap do not overlap, clips that share time do', () => {
    expect(consolidateOverlaps([source(0, 2, {}), source(2, 2, {})])).toBe(false)
    expect(consolidateOverlaps([source(0, 2, {}), source(5, 2, {})])).toBe(false)
    expect(consolidateOverlaps([source(0, 3, {}), source(2, 2, {})])).toBe(true)
    expect(consolidateOverlaps([source(0, 8, {}), source(2, 2, {})])).toBe(true)
  })

  test('only the part inside the time range counts', () => {
    expect(consolidateOverlaps([source(0, 3, {}), source(2, 4, {})], { startSec: 3, endSec: 6 })).toBe(false)
    expect(consolidateOverlaps([source(0, 3, {}), source(2, 4, {})], { startSec: 1, endSec: 6 })).toBe(true)
  })

  test('the refusal names the overlap', () => {
    expect(consolidateRefusal({ bpm: BPM, clips: [source(0, 3, {}), source(2, 2, {})] })).toBe(consolidateRefusals.overlap)
    expect(consolidateRefusals.overlap).toBe('Clips overlap; move them apart before consolidating')
  })
})
