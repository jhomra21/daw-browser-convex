import { expect, test } from 'bun:test'
import { compileClipInstrumentExpression, type ExpressionNote, type InstrumentExpressionEvent } from './midi-instrument-expression'
import type { Clip } from '@daw-browser/timeline-core/types'

type ClipMidi = NonNullable<Clip['midi']>

const clipWith = (midi: Partial<ClipMidi>, midiOffsetBeats = 0): Pick<Clip, 'startSec' | 'duration' | 'midiOffsetBeats' | 'midi'> => ({
  startSec: 2,
  duration: 4,
  midiOffsetBeats,
  midi: { wave: 'sine', notes: [], ...midi },
})

// 60 bpm: a beat is a second, so the clip plays from 2 s to 6 s.
const compile = (clip: ReturnType<typeof clipWith>, notes: readonly ExpressionNote[] = [], rangeStartSec = 0, rangeEndSec = 10) =>
  compileClipInstrumentExpression({ clip, bpm: 60, notes, rangeStartSec, rangeEndSec })

const note = (noteId: number, channel: number, startSec: number, endSec: number, pitch = 60): ExpressionNote => ({ noteId, pitch, channel, startSec, endSec })

test('a channel 1 bend moves the whole instrument and rests when the clip ends', () => {
  expect(compile(clipWith({ pitchBends: [{ beat: 1, value: 0.5 }, { beat: 2, value: -1 }] }))).toEqual([
    { timeSec: 3, expression: 'pitch-bend', noteId: 0, value: 0.5 },
    { timeSec: 4, expression: 'pitch-bend', noteId: 0, value: -1 },
    { timeSec: 6, expression: 'pitch-bend', noteId: 0, value: 0, rest: true },
  ])
})

test('clip-end rests are emitted once when the end is a schedule-window boundary', () => {
  const clip = clipWith({ pitchBends: [{ beat: 1, value: 0.5 }] })

  // The schedule keeps a window's events in [start, end), so an event at a window's end would be dropped.
  const compileWindows = (windows: readonly (readonly [number, number])[]) => windows.flatMap(([rangeStartSec, rangeEndSec]) => (
    compileClipInstrumentExpression({ clip, bpm: 60, notes: [], rangeStartSec, rangeEndSec })
      .filter((event) => event.rest && event.timeSec >= rangeStartSec && event.timeSec < rangeEndSec)
  ))

  const expected = [{ timeSec: 6, expression: 'pitch-bend', noteId: 0, value: 0, rest: true }] satisfies InstrumentExpressionEvent[]

  expect(compileWindows([[0, 6], [6, 10]])).toEqual(expected)
  expect(compileWindows([[0, 5], [5, 6], [6, 10]])).toEqual(expected)
})

test('mod wheel is CC 1 and slide is CC 74; other controllers and CC 1 on a member channel stay instrument-wide or are ignored', () => {
  const events = compile(clipWith({ cc: [
    { beat: 0, controller: 1, value: 0.25 }, { beat: 1, controller: 74, value: 0.75 }, { beat: 1, controller: 7, value: 1 },
  ] }))

  expect(events.filter((event) => event.timeSec < 6)).toEqual([
    { timeSec: 2, expression: 'mod-wheel', noteId: 0, value: 0.25 },
    { timeSec: 3, expression: 'slide', noteId: 0, value: 0.75 },
  ])
})

test('a member channel moves only its own notes, and a note that starts later starts at the value its channel holds', () => {
  const events = compile(
    clipWith({ pitchBends: [{ beat: 0, value: 0.2, channel: 2 }, { beat: 1, value: 0.4, channel: 2 }, { beat: 1, value: -0.6, channel: 3 }] }),
    [note(1, 2, 2, 2.5), note(2, 3, 2, 5), note(3, 2, 3.5, 5, 64)],
  )

  expect(events).toEqual([
    { timeSec: 2, expression: 'pitch-bend', noteId: 1, value: 0.2 },
    { timeSec: 3, expression: 'pitch-bend', noteId: 2, value: -0.6 },
    { timeSec: 3.5, expression: 'pitch-bend', noteId: 3, value: 0.4 },
  ])
})

test('poly pressure moves the notes of its pitch, whatever their channel', () => {
  expect(compile(clipWith({ polyPressure: [{ beat: 1, pitch: 64, value: 0.9 }] }), [note(1, 1, 2, 5, 60), note(2, 1, 2, 5, 64)])).toEqual([
    { timeSec: 3, expression: 'pressure', noteId: 2, value: 0.9 },
  ])
})

test('poly pressure targets the matching pitch and channel', () => {
  expect(compile(
    clipWith({ polyPressure: [{ beat: 1, pitch: 64, value: 0.9, channel: 2 }] }),
    [note(1, 2, 2, 5, 64), note(2, 3, 2, 5, 64)],
  )).toEqual([{ timeSec: 3, expression: 'pressure', noteId: 1, value: 0.9 }])
})

test('trimmed events hold: the clip starts with the latest value the trim cut off', () => {
  expect(compile(clipWith({ channelPressure: [{ beat: 0, value: 0.3 }, { beat: 1, value: 0.6 }, { beat: 3, value: 0.9 }] }, 2)).slice(0, 2)).toEqual([
    { timeSec: 2, expression: 'pressure', noteId: 0, value: 0.6 },
    { timeSec: 3, expression: 'pressure', noteId: 0, value: 0.9 },
  ])
})

test('a range that starts inside the clip is seeded with the value held there and sees only later events', () => {
  const clip = clipWith({ pitchBends: [{ beat: 0, value: 0.5 }, { beat: 3, value: 0.25 }] })

  expect(compile(clip, [], 4, 10)).toEqual([
    { timeSec: 4, expression: 'pitch-bend', noteId: 0, value: 0.5 },
    { timeSec: 5, expression: 'pitch-bend', noteId: 0, value: 0.25 },
    { timeSec: 6, expression: 'pitch-bend', noteId: 0, value: 0, rest: true },
  ])
  expect(compile(clip, [], 7, 10)).toEqual([])
  expect(compile(clip, [], 0, 4)).toEqual([{ timeSec: 2, expression: 'pitch-bend', noteId: 0, value: 0.5 }])
})

test('a note cut by the range starts at the range start with the value its channel holds', () => {
  expect(compile(clipWith({ pitchBends: [{ beat: 0, value: 0.5, channel: 2 }] }), [note(7, 2, 2, 5)], 4, 10)).toEqual([
    { timeSec: 4, expression: 'pitch-bend', noteId: 7, value: 0.5 },
  ])
})
