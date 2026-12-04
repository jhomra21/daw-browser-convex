import { secondsToBeats } from '~/lib/timeline-range-selection'
import type { TimeSignature } from '@daw-browser/timeline-core/types'

export const BEATS_PER_BAR = 4
export const SIXTEENTHS_PER_BEAT = 4
export const SIXTEENTHS_PER_BAR = BEATS_PER_BAR * SIXTEENTHS_PER_BEAT
export const DEFAULT_TIME_SIGNATURE: TimeSignature = { numerator: 4, denominator: 4 }

export const barSeconds = (
  bpm: number,
  timeSignature: TimeSignature = DEFAULT_TIME_SIGNATURE,
) => timeSignature.numerator * 60 / Math.max(1e-6, bpm) * 4 / timeSignature.denominator

// Keeps an exact boundary (e.g. bar 5) from flooring one sixteenth early on float error.
const SIXTEENTH_EPSILON = 1e-9

// Non-finite time or non-positive bpm is treated as the project start.
export const sixteenthsAtTime = (
  timeSec: number,
  bpm: number,
  timeSignature: TimeSignature = DEFAULT_TIME_SIGNATURE,
) => {
  const validInput = Number.isFinite(timeSec) && Number.isFinite(bpm) && bpm > 0
  const safeSec = validInput ? Math.max(0, timeSec) : 0

  return Math.floor(secondsToBeats(safeSec, bpm) * timeSignature.denominator + SIXTEENTH_EPSILON)
}

// Inverse of sixteenthsAtTime: BPM remains quarter-note based in every signature.
export const timeAtSixteenths = (
  sixteenths: number,
  bpm: number,
  timeSignature: TimeSignature = DEFAULT_TIME_SIGNATURE,
) => (
  sixteenths / timeSignature.denominator * 60 / Math.max(1e-6, bpm)
)

// Zero-based bar index. The ruler label and the playhead share this bar boundary.
export const barIndexAtTime = (
  timeSec: number,
  bpm: number,
  timeSignature: TimeSignature = DEFAULT_TIME_SIGNATURE,
) => (
  Math.floor(sixteenthsAtTime(timeSec, bpm, timeSignature) / (timeSignature.numerator * SIXTEENTHS_PER_BEAT))
)

export const barsBeatsSixteenthsParts = (
  sixteenths: number,
  timeSignature: TimeSignature = DEFAULT_TIME_SIGNATURE,
) => ({
  bar: Math.floor(sixteenths / (timeSignature.numerator * SIXTEENTHS_PER_BEAT)),
  beat: Math.floor(sixteenths / SIXTEENTHS_PER_BEAT) % timeSignature.numerator,
  sixteenth: sixteenths % SIXTEENTHS_PER_BEAT,
})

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
