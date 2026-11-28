import { describe, expect, test } from 'bun:test'

import {
  arpeggiateClipNotes,
  arpeggiatorParamsEqual,
  arpeggiatorSequence,
  arpeggiatorSteps,
} from './midi-arpeggiator'

const params = {
  enabled: true,
  pattern: 'up' as const,
  rate: '1/8' as const,
  octaves: 1,
  gate: 0.5,
  hold: true,
}

const quarter = { ...params, rate: '1/4' as const }
const chord = [{ pitch: 60, velocity: 0.5 }, { pitch: 64, velocity: 1 }, { pitch: 67, velocity: 0.2 }]
const pitches = (steps: readonly { pitch: number }[]) => steps.map((step) => step.pitch)

describe('arpeggiatorParamsEqual', () => {
  test('compares equivalent values structurally', () => {
    expect(arpeggiatorParamsEqual(params, { ...params })).toBe(true)
    expect(arpeggiatorParamsEqual(params, { ...params, gate: 0.75 })).toBe(false)
    expect(arpeggiatorParamsEqual(params, undefined)).toBe(false)
    expect(arpeggiatorParamsEqual(undefined, undefined)).toBe(true)
  })
})

describe('arpeggiatorSequence', () => {
  const held = [{ pitch: 67, velocity: 1 }, { pitch: 60, velocity: 1 }, { pitch: 64, velocity: 1 }]

  test('keeps the up, down and updown orders over octaves, whatever the press order', () => {
    const two = { ...params, octaves: 2 }
    expect(pitches(arpeggiatorSequence(held, { ...two, pattern: 'up' }))).toEqual([60, 64, 67, 72, 76, 79])
    expect(pitches(arpeggiatorSequence(held, { ...two, pattern: 'down' }))).toEqual([79, 76, 72, 67, 64, 60])
    expect(pitches(arpeggiatorSequence(held, { ...two, pattern: 'updown' }))).toEqual([60, 64, 67, 72, 76, 79, 76, 72, 67, 64, 60])
    expect(pitches(arpeggiatorSequence(held.slice(0, 1), { ...two, pattern: 'updown' }))).toEqual([67, 79, 67])
  })

  test('random is a deterministic shuffle of the up sequence', () => {
    const random = { ...params, pattern: 'random' as const, octaves: 2 }
    const first = pitches(arpeggiatorSequence(held, random))
    expect(first).toEqual(pitches(arpeggiatorSequence(held.toReversed(), random)))
    expect(first.toSorted((left, right) => left - right)).toEqual([60, 64, 67, 72, 76, 79])
  })

  test('carries each source velocity to its octave copies and merges equal pitches to the loudest', () => {
    const sequence = arpeggiatorSequence([...chord, { pitch: 60, velocity: 0.9 }], { ...params, octaves: 2 })
    expect(sequence.map((entry) => [entry.pitch, entry.velocity])).toEqual([[60, 0.9], [64, 1], [67, 0.2], [72, 0.9], [76, 1], [79, 0.2]])
  })
})

describe('arpeggiatorSteps', () => {
  test('golden: a 3-note chord at 1/4 steps on whole beats with per-note velocity and gate length', () => {
    expect(arpeggiatorSteps(chord, quarter, 0, 4)).toEqual([
      { step: 0, beat: 0, length: 0.5, pitch: 60, velocity: 0.5 },
      { step: 1, beat: 1, length: 0.5, pitch: 64, velocity: 1 },
      { step: 2, beat: 2, length: 0.5, pitch: 67, velocity: 0.2 },
      { step: 3, beat: 3, length: 0.5, pitch: 60, velocity: 0.5 },
    ])
  })

  test('steps sit on the rate grid and a range includes its start and excludes its end', () => {
    const steps = arpeggiatorSteps(chord, { ...params, rate: '1/16' }, 0.1, 0.75)
    expect(steps.map((step) => step.beat)).toEqual([0.25, 0.5])
    expect(arpeggiatorSteps(chord, quarter, 1, 2).map((step) => step.beat)).toEqual([1])
    expect(arpeggiatorSteps(chord, quarter, 1, 1)).toEqual([])
    expect(arpeggiatorSteps(chord, quarter, 1 - 1e-12, 2).map((step) => step.beat)).toEqual([1])
  })

  test('consecutive ranges equal one range, so stepping in slices never restarts the pattern', () => {
    const whole = arpeggiatorSteps(chord, { ...params, pattern: 'updown', octaves: 2 }, 0, 9)
    const sliced = [[0, 0.3], [0.3, 2.2], [2.2, 2.2], [2.2, 9]].flatMap(([from, to]) => arpeggiatorSteps(chord, { ...params, pattern: 'updown', octaves: 2 }, from, to))
    expect(sliced).toEqual(whole)
  })

  test('golden: a key added at step 2 keeps the position instead of restarting', () => {
    const two = chord.slice(0, 2)
    const played = [...arpeggiatorSteps(two, quarter, 0, 2), ...arpeggiatorSteps(chord, quarter, 2, 4)]
    expect(pitches(played)).toEqual([60, 64, 67, 60])
  })

  test('is empty without notes or with a closed gate and wraps negative positions', () => {
    expect(arpeggiatorSteps([], quarter, 0, 4)).toEqual([])
    expect(arpeggiatorSteps(chord, { ...quarter, gate: 0 }, 0, 4)).toEqual([])
    expect(pitches(arpeggiatorSteps(chord, quarter, -2, 0))).toEqual([64, 67])
  })
})

describe('arpeggiateClipNotes', () => {
  const note = (beat: number, length: number, pitch: number, velocity?: number) => ({ beat, length, pitch, velocity })
  const summary = (notes: readonly { beat: number; length: number; pitch: number; velocity?: number }[]) => notes.map((entry) => [entry.beat, entry.length, entry.pitch, entry.velocity])

  test('golden: one chord steps through its held notes with their own velocities', () => {
    const notes = [note(0, 3, 60, 0.5), note(0, 3, 64, 1), note(0, 3, 67, 0.2)]
    expect(summary(arpeggiateClipNotes(notes, quarter, 8))).toEqual([[0, 0.5, 60, 0.5], [1, 0.5, 64, 1], [2, 0.5, 67, 0.2]])
  })

  test('golden: consecutive chords never stack, even with Hold on', () => {
    const notes = [note(0, 2, 60, 1), note(0, 2, 64, 1), note(2, 2, 67, 1)]
    const played = arpeggiateClipNotes(notes, quarter, 4)
    expect(summary(played)).toEqual([[0, 0.5, 60, 1], [1, 0.5, 64, 1], [2, 0.5, 67, 1], [3, 0.5, 67, 1]])
    const holdOff = { ...quarter, hold: false }
    expect(arpeggiateClipNotes(notes, holdOff, 4)).toEqual(played)
  })

  test('golden: overlapping notes form one held set, so there is one arp', () => {
    const notes = [note(0, 4, 60, 1), note(1, 1, 67, 1)]
    expect(summary(arpeggiateClipNotes(notes, quarter, 4))).toEqual([[0, 0.5, 60, 1], [1, 0.5, 67, 1], [2, 0.5, 60, 1], [3, 0.5, 60, 1]])
  })

  test('a note that starts off the grid waits for the next grid step', () => {
    expect(summary(arpeggiateClipNotes([note(0.1, 2, 60)], quarter, 8))).toEqual([[1, 0.5, 60, 0.9], [2, 0.5, 60, 0.9]])
  })

  test('golden: steps follow the song grid when the clip note axis is offset from it', () => {
    const notes = [note(0, 3, 60, 1), note(0, 3, 64, 1), note(0, 3, 67, 1)]
    expect(summary(arpeggiateClipNotes(notes, quarter, 3, 0.5))).toEqual([[0.5, 0.5, 64, 1], [1.5, 0.5, 67, 1], [2.5, 0.5, 60, 1]])
    expect(arpeggiateClipNotes(notes, quarter, 3, 0.5 + 1e-12).map((entry) => entry.pitch)).toEqual([64, 67, 60])
    expect(arpeggiateClipNotes(notes, quarter, 3, 4 - 1e-12).map((entry) => entry.beat)).toEqual([0, 1, 2])
  })

  test('stops at the end beat and gives every step a unique id', () => {
    const played = arpeggiateClipNotes([note(0, 8, 60, 1), note(0, 8, 64, 1)], params, 2)
    expect(played.map((entry) => entry.beat)).toEqual([0, 0.5, 1, 1.5])
    expect(new Set(played.map((entry) => entry.id)).size).toBe(played.length)
  })

  test('returns nothing for no notes', () => {
    expect(arpeggiateClipNotes([], quarter, 4)).toEqual([])
  })
})
