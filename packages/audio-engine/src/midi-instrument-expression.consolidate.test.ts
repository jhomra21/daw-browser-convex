import { expect, test } from 'bun:test'
import type { MidiClip } from '@daw-browser/shared'
import { consolidateMidiClips, consolidateRefusal, consolidateRefusals } from '@daw-browser/timeline-core/consolidate-midi'
import { compileClipInstrumentExpression, type ExpressionNote, type InstrumentExpressionEvent } from './midi-instrument-expression'

// 60 bpm: a beat is a second.
const BPM = 60

type Source = { startSec: number; duration: number; midiOffsetBeats?: number; midi: MidiClip }

const clip = (startSec: number, duration: number, midi: Partial<MidiClip>, midiOffsetBeats?: number): Source => ({
  startSec, duration, midiOffsetBeats, midi: { wave: 'sine', notes: [], ...midi },
})

const compile = (source: Pick<Source, 'startSec' | 'duration' | 'midiOffsetBeats' | 'midi'>, notes: readonly ExpressionNote[]) => (
  compileClipInstrumentExpression({ clip: source, bpm: BPM, notes, rangeStartSec: 0, rangeEndSec: 100 })
)

// What the scheduler plays: note events keep their emission order, a clip-end rest yields to a value set at the same time, and
// everything is applied in time order, so the value at an instant is the last event at or before it.
const played = (perClip: ReadonlyArray<readonly InstrumentExpressionEvent[]>) => {
  const all = perClip.flat()
  const note = all.filter((event) => event.noteId !== 0)
  const instrument = all.filter((event) => event.noteId === 0).sort((left, right) => left.timeSec - right.timeSec || Number(right.rest === true) - Number(left.rest === true))

  return [...note, ...instrument].sort((left, right) => left.timeSec - right.timeSec)
}

const valueAt = (events: readonly InstrumentExpressionEvent[], expression: string, noteId: number, timeSec: number) => (
  events.filter((event) => event.expression === expression && event.noteId === noteId && event.timeSec <= timeSec).at(-1)?.value ?? 0
)

const expectSamePlayback = (sources: readonly Source[], notes: readonly ExpressionNote[], expressions: readonly string[], noteIds: readonly number[]) => {
  const merged = consolidateMidiClips({ bpm: BPM, clips: sources })

  if (!merged) throw new Error('nothing merged')
  // A note belongs to the clip it plays in.
  const before = played(sources.map((source) => compile(source, notes.filter((note) => note.startSec >= source.startSec && note.startSec < source.startSec + source.duration))))
  const after = played([compile(merged, notes)])
  // The grid, plus every instant an event or a note starts or ends, so the value a note-on really gets is compared.
  const instants = new Set([...before, ...after].map((event) => event.timeSec))

  for (let timeSec = 0; timeSec <= 40; timeSec += 0.25) instants.add(timeSec)

  for (const note of notes) {
    instants.add(note.startSec)
    instants.add(note.endSec)
  }

  for (const expression of expressions) {
    for (const noteId of noteIds) {
      for (const timeSec of instants) {
        expect({ expression, noteId, timeSec, value: valueAt(after, expression, noteId, timeSec) })
          .toEqual({ expression, noteId, timeSec, value: valueAt(before, expression, noteId, timeSec) })
      }
    }
  }
}

test('a bend a trimmed clip carries into its window still sounds after the merge', () => {
  expectSamePlayback(
    [clip(0, 4, { pitchBends: [{ beat: 1, value: 0.2 }] }), clip(10, 4, { pitchBends: [{ beat: 0, value: 0.5 }, { beat: 3, value: -0.5 }] }, 2)],
    [],
    ['pitch-bend'],
    [0],
  )
})

test('a bend left open at a clip end rests there instead of reaching the next clip', () => {
  expectSamePlayback(
    [clip(0, 4, { pitchBends: [{ beat: 1, value: 0.8 }], cc: [{ beat: 0, controller: 1, value: 0.6 }] }), clip(10, 4, { pitchBends: [{ beat: 2, value: 0.1 }] })],
    [],
    ['pitch-bend', 'mod-wheel'],
    [0],
  )
})

test('adjacent clips: the second clip entry value wins over the first clip rest at the shared edge', () => {
  expectSamePlayback(
    [clip(0, 4, { pitchBends: [{ beat: 1, value: 0.8 }] }), clip(4, 4, { pitchBends: [{ beat: 0, value: 0.3 }] }), clip(8, 4, { pitchBends: [{ beat: 0, value: 0.4 }] }, 1)],
    [],
    ['pitch-bend'],
    [0],
  )
})

test('a member channel bend and poly pressure do not leak from one clip to the notes of the next', () => {
  const notes: ExpressionNote[] = [
    { noteId: 1, pitch: 60, channel: 2, startSec: 1, endSec: 3 },
    { noteId: 2, pitch: 60, channel: 2, startSec: 11, endSec: 13 },
  ]

  expectSamePlayback(
    [
      clip(0, 4, { pitchBends: [{ beat: 0, value: 0.7, channel: 2 }], polyPressure: [{ beat: 0, pitch: 60, value: 0.9, channel: 2 }] }),
      clip(10, 4, { pitchBends: [{ beat: 2, value: 0.2, channel: 2 }] }),
    ],
    notes,
    ['pitch-bend', 'pressure'],
    [1, 2],
  )
})

test('a zero bend a trimmed clip carries in, and a zero bend left at a clip end, play as the clips did, adjacent or apart', () => {
  for (const second of [4, 6]) {
    expectSamePlayback(
      [clip(0, 4, { pitchBends: [{ beat: 1, value: 0.8 }, { beat: 3, value: 0 }] }), clip(second, 4, { pitchBends: [{ beat: 0, value: 0 }, { beat: 3, value: 0.4 }] }, 1)],
      [],
      ['pitch-bend'],
      [0],
    )
  }
})

test('a zero member channel bend carried into a window or left at a clip end plays as the clips did', () => {
  const notes: ExpressionNote[] = [
    { noteId: 1, pitch: 60, channel: 2, startSec: 1, endSec: 3 },
    { noteId: 2, pitch: 60, channel: 2, startSec: 5, endSec: 7 },
  ]

  expectSamePlayback(
    [clip(0, 4, { pitchBends: [{ beat: 0, value: 0.6, channel: 2 }, { beat: 2, value: 0, channel: 2 }] }), clip(4, 4, { pitchBends: [{ beat: 0, value: 0, channel: 2 }] }, 0)],
    notes,
    ['pitch-bend'],
    [1, 2],
  )
})

test('a rest of one instrument-wide bend stream does not land after the next clip bend on the other stream of the same instrument', () => {
  // Channel 1 and no channel are two streams, but both move the one instrument bend.
  expectSamePlayback(
    [clip(0, 4, { pitchBends: [{ beat: 1, value: 0.8, channel: 1 }] }), clip(4, 4, { pitchBends: [{ beat: 0, value: 0.3 }] })],
    [],
    ['pitch-bend'],
    [0],
  )
})

const polyThenChannelPressure = (noteAPitch: number) => {
  const sources = [
    clip(0, 4, { polyPressure: [{ beat: 0, pitch: 60, value: 0.9, channel: 2 }], notes: [{ beat: 1, length: 2, pitch: 60, channel: 2 }] }),
    clip(4, 4, { channelPressure: [{ beat: 0, value: 0.7, channel: 2 }], notes: [{ beat: 1, length: 2, pitch: noteAPitch, channel: 2 }] }),
  ]

  const notes: ExpressionNote[] = [
    { noteId: 1, pitch: 60, channel: 2, startSec: 1, endSec: 3 },
    { noteId: 2, pitch: noteAPitch, channel: 2, startSec: 5, endSec: 7 },
  ]

  return { sources, notes }
}

test('poly pressure that would be reset over the next clip channel pressure for the same note is refused', () => {
  const { sources } = polyThenChannelPressure(60)

  expect(consolidateRefusal({ bpm: BPM, clips: sources })).toBe(consolidateRefusals.pressure)
})

test('poly pressure on another pitch than the next clip notes plays as the clips did', () => {
  const { sources, notes } = polyThenChannelPressure(62)

  expect(consolidateRefusal({ bpm: BPM, clips: sources })).toBeUndefined()
  expectSamePlayback(sources, notes, ['pressure'], [1, 2])
})
