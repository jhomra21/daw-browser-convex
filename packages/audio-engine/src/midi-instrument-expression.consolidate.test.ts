import { expect, test } from 'bun:test'
import type { MidiClip } from '@daw-browser/shared'
import { consolidateMidiClips } from '@daw-browser/timeline-core/consolidate-midi'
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

// What the scheduler plays: a clip-end rest yields to a value another clip sets at the same time.
const played = (events: readonly InstrumentExpressionEvent[]) => events.filter((event) => (
  !event.rest || !events.some((other) => !other.rest && other.timeSec === event.timeSec && other.noteId === event.noteId && other.expression === event.expression)
))

const valueAt = (events: readonly InstrumentExpressionEvent[], expression: string, noteId: number, timeSec: number) => (
  events.filter((event) => event.expression === expression && event.noteId === noteId && event.timeSec <= timeSec).at(-1)?.value ?? 0
)

const expectSamePlayback = (sources: readonly Source[], notes: readonly ExpressionNote[], expressions: readonly string[], noteIds: readonly number[]) => {
  const merged = consolidateMidiClips({ bpm: BPM, clips: sources })

  if (!merged) throw new Error('nothing merged')
  // A note belongs to the clip it plays in.
  const before = played(sources.flatMap((source) => compile(source, notes.filter((note) => note.startSec >= source.startSec && note.startSec < source.startSec + source.duration))))
  const after = played(compile(merged, notes))

  for (const expression of expressions) {
    for (const noteId of noteIds) {
      for (let timeSec = 0; timeSec <= 40; timeSec += 0.25) {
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
