import { describe, expect, test } from 'bun:test'

import {
  arpeggiateClipNotes,
  arpeggiatorParamsEqual,
  arpeggiatorStepBeats,
  arpeggiatorStepSeconds,
  arpeggiatorSequence,
  arpeggiatorSteps,
} from './midi-arpeggiator'
import { ARPEGGIATOR_PATTERNS, ARPEGGIATOR_RATES, createDefaultArpeggiatorParams } from './effects-params'

const params = {
  ...createDefaultArpeggiatorParams(),
  enabled: true,
  pattern: 'up' as const,
  rate: '1/8' as const,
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
    const two = { ...params, steps: 1 }
    expect(pitches(arpeggiatorSequence(held, { ...two, pattern: 'up' }))).toEqual([60, 64, 67, 72, 76, 79])
    expect(pitches(arpeggiatorSequence(held, { ...two, pattern: 'down' }))).toEqual([79, 76, 72, 67, 64, 60])
    expect(pitches(arpeggiatorSequence(held, { ...two, pattern: 'updown' }))).toEqual([60, 64, 67, 72, 76, 79, 76, 72, 67, 64, 60])
    expect(pitches(arpeggiatorSequence(held.slice(0, 1), { ...two, pattern: 'updown' }))).toEqual([67, 79, 67])
  })

  test('random is a deterministic shuffle of the up sequence', () => {
    const random = { ...params, pattern: 'random-once' as const, steps: 1 }
    const first = pitches(arpeggiatorSequence(held, random))
    expect(first).toEqual(pitches(arpeggiatorSequence(held.toReversed(), random)))
    expect(first.toSorted((left, right) => left - right)).toEqual([60, 64, 67, 72, 76, 79])
  })

  test('single notes repeat once and two-note variants keep finite non-empty cycles', () => {
    for (const pattern of ARPEGGIATOR_PATTERNS) {
      expect(pitches(arpeggiatorSequence([{ pitch: 60, velocity: 1 }], { pattern })), pattern).toEqual([60])
      expect(arpeggiatorSequence([{ pitch: 60, velocity: 1 }, { pitch: 62, velocity: 1 }], { pattern }).length, pattern).toBeGreaterThan(0)
    }
  })

  test('carries each source velocity to its octave copies and merges equal pitches to the loudest', () => {
    const sequence = arpeggiatorSequence([...chord, { pitch: 60, velocity: 0.9 }], { ...params, steps: 1 })
    expect(sequence.map((entry) => [entry.pitch, entry.velocity])).toEqual([[60, 0.9], [64, 1], [67, 0.2], [72, 0.9], [76, 1], [79, 0.2]])
  })

  test('has exact golden index lists for every style with 3, 4 and 5 notes', () => {
    const expected = {
      3: [[0, 1, 2], [2, 1, 0], [0, 1, 2, 1, 0], [2, 1, 0, 1, 2], [0, 1, 2, 2, 1, 0], [2, 1, 0, 0, 1, 2], [0, 2, 1], [1, 2, 0], [0, 2, 1, 2], [0, 2, 1, 2], [0, 2, 1, 2], [0, 1, 0, 2], [0, 1, 0, 2], [0, 1, 2], [0, 1, 2], [1, 2, 0], [1, 2, 0], [1, 2, 0]],
      4: [[0, 1, 2, 3], [3, 2, 1, 0], [0, 1, 2, 3, 2, 1, 0], [3, 2, 1, 0, 1, 2, 3], [0, 1, 2, 3, 3, 2, 1, 0], [3, 2, 1, 0, 0, 1, 2, 3], [0, 3, 1, 2], [2, 1, 3, 0], [0, 3, 1, 2, 1, 3], [0, 3, 1, 3, 2, 3], [0, 3, 1, 3, 2, 3, 1, 3], [0, 1, 0, 2, 0, 3], [0, 1, 0, 2, 0, 3, 0, 2], [0, 1, 2, 3], [0, 1, 2, 3], [0, 1, 2, 3], [0, 1, 2, 3], [0, 1, 2, 3]],
      5: [[0, 1, 2, 3, 4], [4, 3, 2, 1, 0], [0, 1, 2, 3, 4, 3, 2, 1, 0], [4, 3, 2, 1, 0, 1, 2, 3, 4], [0, 1, 2, 3, 4, 4, 3, 2, 1, 0], [4, 3, 2, 1, 0, 0, 1, 2, 3, 4], [0, 4, 1, 3, 2], [2, 3, 1, 4, 0], [0, 4, 1, 3, 2, 3, 1, 4], [0, 4, 1, 4, 2, 4, 3, 4], [0, 4, 1, 4, 2, 4, 3, 4, 2, 4, 1, 4], [0, 1, 0, 2, 0, 3, 0, 4], [0, 1, 0, 2, 0, 3, 0, 4, 0, 3, 0, 2], [0, 1, 2, 3, 4], [0, 1, 2, 3, 4], [0, 1, 2, 3, 4], [0, 1, 2, 3, 4], [0, 1, 2, 3, 4]],
    } satisfies Record<number, readonly number[][]>

    const expectedByCount = new Map([[3, expected[3]], [4, expected[4]], [5, expected[5]]])

    for (const count of [3, 4, 5]) {
      const source = Array.from({ length: count }, (_, index) => ({ pitch: 60 + index * 2, velocity: 1 }))
      const styleOrders = expectedByCount.get(count)

      if (!styleOrders) throw new Error(`Missing ${count}-note arp style fixtures.`)

      for (const [index, pattern] of ARPEGGIATOR_PATTERNS.entries()) {
        const indices = pitches(arpeggiatorSequence(source, { pattern, distance: 12, steps: 0, patternOffset: 0 }))
          .map((pitch) => source.findIndex((note) => note.pitch === pitch))

        const expectedOrder = styleOrders[index]

        if (!expectedOrder) throw new Error(`Missing ${count}-note fixture for ${pattern}.`)

        expect(indices, `${count} notes, ${pattern}`).toEqual(expectedOrder)
      }
    }
  })
})

describe('rate, gate and step modifiers', () => {
  test('synced divisions and free rate have exact step durations at 60-200 bpm', () => {
    for (const rate of ARPEGGIATOR_RATES) {
      const params = { rate, rateMode: 'sync' as const, freeMs: 125 }

      for (const bpm of [60, 90, 120, 200]) {
        const expectedSeconds = arpeggiatorStepBeats(rate) * 60 / bpm
        expect(Math.abs(arpeggiatorStepSeconds(params, bpm) - expectedSeconds) * 48_000).toBeLessThanOrEqual(1)
      }
    }

    expect(arpeggiatorStepSeconds({ rate: '1/16', rateMode: 'free', freeMs: 37.5 }, 120)).toBe(0.0375)
  })

  test('Gate overlaps up to 200%, repeats stop after one cycle, and velocity decays per step', () => {
    const overlapping = arpeggiatorSteps(chord, { ...quarter, gate: 2 }, 0, 2)
    expect(overlapping[0]?.length).toBe(2)
    const once = arpeggiatorSteps(chord, { ...quarter, repeats: 1 }, 0, 6)
    expect(pitches(once)).toEqual([60, 64, 67])
    const delayedOnce = arpeggiatorSteps(chord, { ...quarter, repeats: 1 }, 4, 10, 120, 0, 4)
    expect(pitches(delayedOnce)).toEqual([64, 67, 60])

    const ramp = arpeggiatorSteps(chord.slice(0, 1), {
      ...quarter, velocityEnabled: true, velocityDecay: 2, velocityTarget: 0.2,
    }, 0, 4)

    expect(ramp.map((step) => step.velocity)).toEqual([0.5, 0.35, 0.2, 0.2])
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
    const whole = arpeggiatorSteps(chord, { ...params, pattern: 'updown', steps: 1 }, 0, 9)
    const sliced = [[0, 0.3], [0.3, 2.2], [2.2, 2.2], [2.2, 9]].flatMap(([from, to]) => arpeggiatorSteps(chord, { ...params, pattern: 'updown', steps: 1 }, from, to))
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

  test('gives every pitch in each chord-trigger step a unique id, including across held-note changes', () => {
    const notes = [
      note(0, 2, 60, 0.5), note(0, 2, 64, 1), note(0, 2, 67, 0.2),
      note(2, 2, 62, 0.7), note(2, 2, 65, 0.8), note(2, 2, 69, 0.9),
    ]

    const chordTrigger = { ...quarter, pattern: 'chord-trigger', retrigger: 'note' } satisfies Parameters<typeof arpeggiatorSteps>[1]
    const played = arpeggiateClipNotes(notes, chordTrigger, 4)

    expect(played.map(({ beat, pitch }) => [beat, pitch])).toEqual([
      [0, 60], [0, 64], [0, 67], [1, 60], [1, 64], [1, 67],
      [2, 62], [2, 65], [2, 69], [3, 62], [3, 65], [3, 69],
    ])
    expect(new Set(played.map((entry) => entry.id)).size).toBe(played.length)
    expect(played.map((entry) => entry.id)).toEqual(arpeggiateClipNotes(notes, chordTrigger, 4).map((entry) => entry.id))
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

  test('Beat retrigger keeps steps sounding and restarts the pattern at each interval', () => {
    const beatRetrigger = { ...quarter, rate: '1/8', retrigger: 'beat', interval: 2 } satisfies Parameters<typeof arpeggiateClipNotes>[1]

    const played = arpeggiateClipNotes([
      note(0, 4, 60), note(0, 4, 64), note(1.2, 2.8, 67),
    ], beatRetrigger, 4)

    expect(summary(played)).toEqual([
      [0, 0.25, 60, 0.9], [0.5, 0.25, 64, 0.9], [1, 0.25, 60, 0.9], [1.5, 0.25, 60, 0.9],
      [2, 0.25, 60, 0.9], [2.5, 0.25, 64, 0.9], [3, 0.25, 67, 0.9], [3.5, 0.25, 60, 0.9],
    ])
  })

  test('Beat retrigger restarts Repeats at each interval and pauses after one cycle', () => {
    const beatRetrigger = { ...quarter, repeats: 1, retrigger: 'beat', interval: 2 } satisfies Parameters<typeof arpeggiateClipNotes>[1]
    const played = arpeggiateClipNotes([note(0, 6, 60), note(0, 6, 64)], beatRetrigger, 6)

    expect(summary(played)).toEqual([
      [0, 0.5, 60, 0.9], [1, 0.5, 64, 0.9],
      [2, 0.5, 60, 0.9], [3, 0.5, 64, 0.9],
      [4, 0.5, 60, 0.9], [5, 0.5, 64, 0.9],
    ])
  })

  test('Beat retrigger restarts the velocity slope at each interval', () => {
    const beatRetrigger = {
      ...quarter, velocityEnabled: true, velocityDecay: 2, velocityTarget: 0.2, retrigger: 'beat', interval: 2,
    } satisfies Parameters<typeof arpeggiateClipNotes>[1]

    const played = arpeggiateClipNotes([note(0, 4, 60, 0.8)], beatRetrigger, 4)

    expect(played.filter(({ beat }) => beat === 0 || beat === 2).map(({ velocity }) => velocity)).toEqual([0.8, 0.8])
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
