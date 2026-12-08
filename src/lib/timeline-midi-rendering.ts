export const getVisibleMidiBarIndices = (input: {
  clipDurationSec: number
  windowStartSec: number
  windowEndSec: number
  barDurationSec: number
}) => {
  if (!Number.isFinite(input.clipDurationSec)
    || !Number.isFinite(input.windowStartSec)
    || !Number.isFinite(input.windowEndSec)
    || !Number.isFinite(input.barDurationSec)
    || input.clipDurationSec <= 0
    || input.windowEndSec <= input.windowStartSec
    || input.barDurationSec <= 0) return null
  const firstBar = Math.max(1, Math.ceil(input.windowStartSec / input.barDurationSec - 1e-9))

  const lastBar = Math.min(
    Math.floor(input.clipDurationSec / input.barDurationSec + 1e-9),
    Math.floor(input.windowEndSec / input.barDurationSec + 1e-9),
  )

  return lastBar >= firstBar ? { firstBar, lastBar } : null
}

export const getVisibleMidiNoteProjection = (input: {
  noteBeat: number
  noteLength: number
  midiOffsetBeats: number
  secondsPerBeat: number
  windowStartSec: number
  windowEndSec: number
}) => {
  const trimmedBeats = Math.max(0, input.midiOffsetBeats - input.noteBeat)
  const effectiveLength = Math.max(0, input.noteLength - trimmedBeats)

  if (effectiveLength <= 0) return null
  const startSec = Math.max(0, input.noteBeat - input.midiOffsetBeats) * input.secondsPerBeat
  const endSec = startSec + effectiveLength * input.secondsPerBeat

  if (endSec <= input.windowStartSec || startSec >= input.windowEndSec) return null

  return { startSec, endSec }
}

const PREVIEW_REFERENCE_SEMITONES = 12

// Notes keep the height one note has in a 12-semitone clip, so a sparse clip gets thin notes instead of one tall block. Pitch rows
// spread over the full height once the range passes 11 semitones; a smaller range keeps the same row pitch and is centred.
export const getMidiPreviewNoteLayout = (input: { minPitch: number; maxPitch: number; innerHeightPx: number }) => {
  const noteHeightPx = Math.max(2, Math.floor(input.innerHeightPx / PREVIEW_REFERENCE_SEMITONES))
  const rangeSemitones = Math.max(0, input.maxPitch - input.minPitch)
  const rowPitchPx = Math.max(0, input.innerHeightPx - noteHeightPx) / Math.max(PREVIEW_REFERENCE_SEMITONES - 1, rangeSemitones)
  const offsetPx = (Math.max(0, input.innerHeightPx - noteHeightPx) - rangeSemitones * rowPitchPx) / 2

  return {
    noteHeightPx,
    noteTopPx: (pitch: number) => offsetPx + (input.maxPitch - pitch) * rowPitchPx,
  }
}
