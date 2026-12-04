import {
  BEATS_PER_BAR,
  SIXTEENTHS_PER_BEAT,
  barsBeatsSixteenthsParts,
  normalizedTimeSignature,
  sixteenthsAtTime,
  sixteenthsPerBeat,
  timeAtSixteenths,
} from '~/lib/musical-time-format'
import type { TimeSignature } from '@daw-browser/timeline-core/types'

export type PositionField = 'bar' | 'beat' | 'sixteenth'

export const positionFieldMax: Record<PositionField, number> = {
  bar: 9999,
  beat: BEATS_PER_BAR,
  sixteenth: SIXTEENTHS_PER_BEAT,
}

export const positionFieldMaximum = (field: PositionField, timeSignature: TimeSignature) => {
  const signature = normalizedTimeSignature(timeSignature)

  if (field === 'beat') return signature.numerator

  if (field === 'sixteenth') return sixteenthsPerBeat(signature)

  return positionFieldMax[field]
}

// 1-based, matching formatBarsBeatsSixteenths.
export const arrangementPositionFields = (
  timeSec: number,
  bpm: number,
  timeSignature?: TimeSignature,
): Record<PositionField, number> => {
  const { bar, beat, sixteenth } = barsBeatsSixteenthsParts(sixteenthsAtTime(timeSec, bpm, timeSignature), timeSignature)

  return { bar: bar + 1, beat: beat + 1, sixteenth: sixteenth + 1 }
}

// Replaces one field of the current position, clamped to its range; the other fields keep their value.
export const timeAfterFieldChange = (
  timeSec: number,
  bpm: number,
  field: PositionField,
  value: number,
  timeSignature: TimeSignature = { numerator: 4, denominator: 4 },
) => {
  const current = arrangementPositionFields(timeSec, bpm, timeSignature)
  const clamped = Math.max(1, Math.min(positionFieldMaximum(field, timeSignature), Math.round(value)))
  const next = { ...current, [field]: clamped }

  const signature = normalizedTimeSignature(timeSignature)
  const perBeat = sixteenthsPerBeat(signature)
  const sixteenthsPerBar = signature.numerator * perBeat
  const sixteenths = (next.bar - 1) * sixteenthsPerBar + (next.beat - 1) * perBeat + next.sixteenth - 1

  return timeAtSixteenths(sixteenths, bpm, signature)
}

export const parsePositionDraft = (draft: string) => {
  const text = draft.trim()

  return /^\d+$/.test(text) ? Number(text) : null
}
