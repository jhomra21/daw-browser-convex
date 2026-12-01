import { DEFAULT_BPM } from '@daw-browser/timeline-core/project-defaults'
import { normalizeLegacyMidiClip } from '@daw-browser/shared'
import type { Clip } from '@daw-browser/timeline-core/types'
import type { PortableExpressionKind } from './portable-frame-scheduling'

export type ExpressionNote = {
  noteId: number
  pitch: number
  channel: number
  startSec: number
  endSec: number
}

export type InstrumentExpressionEvent = {
  timeSec: number
  expression: PortableExpressionKind
  /** 0 moves the whole instrument; a note id moves that note only. */
  noteId: number
  value: number
  /** The clip ended: the value returns to rest, unless a later clip sets one at the same time. */
  rest?: true
}

type Sample = { timeSec: number; value: number; trimmedBeat?: number }

const MOD_WHEEL_CC = 1
const SLIDE_CC = 74

// Channel 1 (or none) is the instrument's own channel; channels 2 to 16 are an MPE member channel, one note each.
const memberChannel = (channel: number | undefined) => channel !== undefined && channel >= 2

/**
 * A clip's bend, mod wheel (CC 1), channel pressure, slide (CC 74) and poly pressure as instrument events. Channel 1 moves
 * the whole instrument and rests at 0 when the clip ends. A bend, pressure or slide on a member channel moves the notes of
 * that channel, and poly pressure the notes of its pitch and channel. A note starts at the latest value its stream held, and a
 * range that starts inside the clip is seeded with the value the stream holds there.
 */
export const compileClipInstrumentExpression = (input: {
  clip: Pick<Clip, 'startSec' | 'duration' | 'midiOffsetBeats' | 'midi'>
  bpm: number
  notes: readonly ExpressionNote[]
  rangeStartSec: number
  rangeEndSec: number
}): InstrumentExpressionEvent[] => {
  if (!input.clip.midi) return []
  const midi = normalizeLegacyMidiClip(input.clip.midi)
  const secondsPerBeat = 60 / Math.max(1, input.bpm || DEFAULT_BPM)
  const clipStart = input.clip.startSec
  const clipEnd = clipStart + input.clip.duration
  const offset = Math.max(0, input.clip.midiOffsetBeats ?? 0)
  const streams = new Map<string, { expression: PortableExpressionKind; channel?: number; pitch?: number; samples: Sample[] }>()

  const add = (expression: PortableExpressionKind, beat: number, value: number, scope: { channel?: number; pitch?: number }) => {
    const key = `${expression}:${scope.channel ?? ''}:${scope.pitch ?? ''}`
    const stream = streams.get(key) ?? { expression, ...scope, samples: [] }
    const timeSec = clipStart + Math.max(0, beat - offset) * secondsPerBeat

    if (beat >= offset && timeSec >= clipEnd) return

    // An event cut off by the trim still holds: the latest one is the value the clip starts with.
    if (beat < offset) {
      const earlier = stream.samples.findIndex((sample) => sample.trimmedBeat !== undefined)

      if (earlier >= 0 && (stream.samples[earlier]?.trimmedBeat ?? 0) > beat) return

      if (earlier >= 0) stream.samples.splice(earlier, 1)
      stream.samples.push({ timeSec, value, trimmedBeat: beat })
    } else stream.samples.push({ timeSec, value })

    streams.set(key, stream)
  }

  for (const event of midi.pitchBends) add('pitch-bend', event.beat, event.value, { channel: event.channel })

  for (const event of midi.channelPressure) add('pressure', event.beat, event.value, { channel: event.channel })

  for (const event of midi.polyPressure) add('pressure', event.beat, event.value, { channel: event.channel, pitch: event.pitch })

  for (const event of midi.cc) {
    if (event.controller === MOD_WHEEL_CC) add('mod-wheel', event.beat, event.value, {})
    else if (event.controller === SLIDE_CC) add('slide', event.beat, event.value, { channel: event.channel })
  }

  const events: InstrumentExpressionEvent[] = []
  const inWindow = (timeSec: number) => timeSec > input.rangeStartSec && timeSec < input.rangeEndSec

  for (const stream of streams.values()) {
    // Stable sort: events at one time keep their clip order, so the later one wins.
    const samples = [...stream.samples].sort((left, right) => left.timeSec - right.timeSec)

    const valueAt = (timeSec: number) => {
      let held: number | undefined

      for (const sample of samples) {
        if (sample.timeSec > timeSec) break
        held = sample.value
      }

      return held
    }

    if (stream.pitch === undefined && !memberChannel(stream.channel)) {
      if (clipEnd < input.rangeStartSec || clipStart >= input.rangeEndSec) continue

      // A window that starts at the clip's end holds only its rest: nothing of the clip sounds there.
      if (clipEnd > input.rangeStartSec) {
        const seed = valueAt(input.rangeStartSec)

        if (seed !== undefined) events.push({ timeSec: input.rangeStartSec, expression: stream.expression, noteId: 0, value: seed })

        for (const sample of samples) {
          if (inWindow(sample.timeSec)) events.push({ timeSec: sample.timeSec, expression: stream.expression, noteId: 0, value: sample.value })
        }
      }

      // The rest belongs to the window that holds its time, [start, end) like every scheduled event, so a clip that ends on a
      // boundary rests once, at the start of the next window.
      if (clipEnd < input.rangeEndSec) events.push({ timeSec: clipEnd, expression: stream.expression, noteId: 0, value: 0, rest: true })

      continue
    }

    for (const note of input.notes) {
      if (stream.pitch === undefined
        ? note.channel !== stream.channel
        : note.pitch !== stream.pitch || note.channel !== stream.channel) continue
      const from = Math.max(note.startSec, input.rangeStartSec)
      const seed = valueAt(from)

      if (seed !== undefined) events.push({ timeSec: from, expression: stream.expression, noteId: note.noteId, value: seed })

      for (const sample of samples) {
        if (sample.timeSec > from && sample.timeSec < note.endSec) {
          events.push({ timeSec: sample.timeSec, expression: stream.expression, noteId: note.noteId, value: sample.value })
        }
      }
    }
  }

  return events.sort((left, right) => left.timeSec - right.timeSec)
}
