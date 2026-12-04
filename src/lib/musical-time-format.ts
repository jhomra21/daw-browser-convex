import { secondsToBeats } from '~/lib/timeline-range-selection'
import type { TimeSignature } from '@daw-browser/timeline-core/types'

export const BEATS_PER_BAR = 4
export const SIXTEENTHS_PER_BEAT = 4
export const SIXTEENTHS_PER_BAR = BEATS_PER_BAR * SIXTEENTHS_PER_BEAT
export const DEFAULT_TIME_SIGNATURE: TimeSignature = { numerator: 4, denominator: 4 }

const SUPPORTED_DENOMINATORS = new Set([1, 2, 4, 8, 16])

export const normalizedTimeSignature = (timeSignature: TimeSignature = DEFAULT_TIME_SIGNATURE): TimeSignature => (
  SUPPORTED_DENOMINATORS.has(timeSignature.denominator) ? timeSignature : DEFAULT_TIME_SIGNATURE
)

export const sixteenthsPerBeat = (timeSignature: TimeSignature = DEFAULT_TIME_SIGNATURE) => (
  16 / normalizedTimeSignature(timeSignature).denominator
)

export const barSeconds = (
  bpm: number,
  timeSignature: TimeSignature = DEFAULT_TIME_SIGNATURE,
) => {
  const signature = normalizedTimeSignature(timeSignature)

  return signature.numerator * 60 / Math.max(1e-6, bpm) * 4 / signature.denominator
}

// Keeps an exact boundary (e.g. bar 5) from flooring one sixteenth early on float error.
const SIXTEENTH_EPSILON = 1e-9

// Non-finite time or non-positive bpm is treated as the project start.
export const sixteenthsAtTime = (
  timeSec: number,
  bpm: number,
  _timeSignature: TimeSignature = DEFAULT_TIME_SIGNATURE,
) => {
  const validInput = Number.isFinite(timeSec) && Number.isFinite(bpm) && bpm > 0
  const safeSec = validInput ? Math.max(0, timeSec) : 0

  return Math.floor(secondsToBeats(safeSec, bpm) * SIXTEENTHS_PER_BEAT + SIXTEENTH_EPSILON)
}

// Inverse of sixteenthsAtTime: BPM remains quarter-note based in every signature.
export const timeAtSixteenths = (
  sixteenths: number,
  bpm: number,
  _timeSignature: TimeSignature = DEFAULT_TIME_SIGNATURE,
) => sixteenths / SIXTEENTHS_PER_BEAT * 60 / Math.max(1e-6, bpm)

// Zero-based bar index. The ruler label and the playhead share this bar boundary.
export const barIndexAtTime = (
  timeSec: number,
  bpm: number,
  timeSignature: TimeSignature = DEFAULT_TIME_SIGNATURE,
) => {
  const signature = normalizedTimeSignature(timeSignature)

  return Math.floor(sixteenthsAtTime(timeSec, bpm, signature) / (signature.numerator * sixteenthsPerBeat(signature)))
}

export const barsBeatsSixteenthsParts = (
  sixteenths: number,
  timeSignature: TimeSignature = DEFAULT_TIME_SIGNATURE,
) => {
  const signature = normalizedTimeSignature(timeSignature)
  const perBeat = sixteenthsPerBeat(signature)
  const perBar = signature.numerator * perBeat

  return {
    bar: Math.floor(sixteenths / perBar),
    beat: Math.floor(sixteenths / perBeat) % signature.numerator,
    sixteenth: sixteenths % perBeat,
  }
}

export const formatBarsBeatsSixteenths = (
  timeSec: number,
  bpm: number,
  timeSignature: TimeSignature = DEFAULT_TIME_SIGNATURE,
) => {
  const { bar, beat, sixteenth } = barsBeatsSixteenthsParts(sixteenthsAtTime(timeSec, bpm, timeSignature), timeSignature)

  return `${bar + 1}.${beat + 1}.${sixteenth + 1}`
}

// A length measured from a clip edge, so it is zero-based: 1 beat reads 0.1.0 and 0 reads 0.0.0.
export const formatBarsBeatsSixteenthsDuration = (
  durationSec: number,
  bpm: number,
  timeSignature: TimeSignature = DEFAULT_TIME_SIGNATURE,
) => {
  const { bar, beat, sixteenth } = barsBeatsSixteenthsParts(sixteenthsAtTime(durationSec, bpm, timeSignature), timeSignature)

  return `${bar}.${beat}.${sixteenth}`
}
