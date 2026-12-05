import type { MidiCcEvent, MidiChannelPressureEvent, MidiClip, MidiNote, MidiPitchBendEvent, MidiPolyPressureEvent } from '@daw-browser/shared'
import type { Clip } from './types'

type ConsolidateSource = Pick<Clip, 'startSec' | 'duration' | 'midiOffsetBeats'> & { midi: MidiClip }

export type ConsolidatedMidiClip = {
  startSec: number
  duration: number
  midi: MidiClip
}

type Window = { source: ConsolidateSource; startSec: number; endSec: number }

const EPSILON = 1e-9

// Events carry beats on the clip's own timeline; midiOffsetBeats hides the first beats of it.
// The window is the part of the clip that survives (the whole clip, or the part inside a time range).
const windowsOf = (clips: readonly ConsolidateSource[], range: { startSec: number; endSec: number } | undefined) => (
  clips.flatMap((source): Window[] => {
    const startSec = Math.max(source.startSec, range?.startSec ?? source.startSec)
    const endSec = Math.min(source.startSec + source.duration, range?.endSec ?? source.startSec + source.duration)

    return endSec - startSec > EPSILON ? [{ source, startSec, endSec }] : []
  })
)

// One id may exist once in a clip; a duplicated clip brings the same ids a second time.
const uniqueId = (id: string | undefined, seen: Set<string>) => {
  if (id === undefined || seen.has(id)) return undefined
  seen.add(id)

  return id
}

// Merges MIDI clips into the one clip spanning their windows. A note keeps the part of it that plays inside its clip's window;
// a note or event that begins or ends exactly on a window edge adds no sound there and is dropped.
export const consolidateMidiClips = (input: {
  clips: readonly ConsolidateSource[]
  bpm: number
  range?: { startSec: number; endSec: number }
}): ConsolidatedMidiClip | null => {
  const windows = windowsOf(input.clips, input.range).sort((left, right) => left.startSec - right.startSec)
  const [first] = windows

  if (!first) return null
  const startSec = first.startSec
  const endSec = Math.max(...windows.map((window) => window.endSec))
  const beatsPerSec = input.bpm / 60
  const seen = new Set<string>()
  const notes: MidiNote[] = []
  const cc: MidiCcEvent[] = []
  const pitchBends: MidiPitchBendEvent[] = []
  const channelPressure: MidiChannelPressureEvent[] = []
  const polyPressure: MidiPolyPressureEvent[] = []

  for (const window of windows) {
    const { source } = window
    const offset = source.midiOffsetBeats ?? 0
    const fromBeat = (window.startSec - source.startSec) * beatsPerSec
    const toBeat = (window.endSec - source.startSec) * beatsPerSec
    // Where beat 0 of this clip sits in the new clip.
    const base = (source.startSec - startSec) * beatsPerSec

    for (const entry of source.midi.notes) {
      const playStart = Math.max(0, entry.beat - offset)
      const from = Math.max(playStart, fromBeat)
      const to = Math.min(entry.beat - offset + entry.length, toBeat)

      if (to - from > EPSILON) notes.push({ ...entry, id: uniqueId(entry.id, seen), beat: base + from, length: to - from })
    }

    const rebase = <Event extends { id?: string; beat: number }>(events: readonly Event[] | undefined, into: Event[]) => {
      for (const event of events ?? []) {
        const beat = event.beat - offset

        if (beat >= Math.max(0, fromBeat) && beat < toBeat) into.push({ ...event, id: uniqueId(event.id, seen), beat: base + beat })
      }
    }

    rebase(source.midi.cc, cc)
    rebase(source.midi.pitchBends, pitchBends)
    rebase(source.midi.channelPressure, channelPressure)
    rebase(source.midi.polyPressure, polyPressure)
  }

  const { wave, gain, inputChannel, mappings } = first.source.midi

  return {
    startSec,
    duration: endSec - startSec,
    midi: {
      wave,
      gain,
      inputChannel,
      mappings,
      notes,
      cc: cc.length > 0 ? cc : undefined,
      pitchBends: pitchBends.length > 0 ? pitchBends : undefined,
      channelPressure: channelPressure.length > 0 ? channelPressure : undefined,
      polyPressure: polyPressure.length > 0 ? polyPressure : undefined,
    },
  }
}
