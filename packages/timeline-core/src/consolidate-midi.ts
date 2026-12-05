import type { MidiCcEvent, MidiChannelPressureEvent, MidiClip, MidiNote, MidiPitchBendEvent, MidiPolyPressureEvent } from '@daw-browser/shared'
import type { Clip } from './types'

type ConsolidateSource = Pick<Clip, 'startSec' | 'duration' | 'midiOffsetBeats'> & { midi: MidiClip }

export type ConsolidatedMidiClip = {
  startSec: number
  duration: number
  midi: MidiClip
}

type Span = Pick<Clip, 'startSec' | 'duration'>

type Window<Source extends Span> = { source: Source; startSec: number; endSec: number }

const EPSILON = 1e-9

// The refusals the planner and the cloud mutation share, so one text reaches the user whichever side refuses.
export const consolidateRefusals = {
  audio: 'Consolidate of audio clips is not available yet',
  frozen: 'Consolidate creates a new clip, which a frozen track does not allow. Unfreeze the track first.',
  notMidi: 'Consolidate only merges MIDI clips into a MIDI clip.',
  stale: 'The clips changed since Consolidate was planned. Try again.',
  overlap: 'Clips overlap; move them apart before consolidating',
  pressure: 'Consolidate cannot keep this poly pressure and channel pressure on the same notes. Merge the clips separately.',
}

// Events carry beats on the clip's own timeline; midiOffsetBeats hides the first beats of it.
// The window is the part of the clip that survives (the whole clip, or the part inside a time range).
const windowsOf = <Source extends Span>(clips: readonly Source[], range: { startSec: number; endSec: number } | undefined) => (
  clips.flatMap((source): Window<Source>[] => {
    const startSec = Math.max(source.startSec, range?.startSec ?? source.startSec)
    const endSec = Math.min(source.startSec + source.duration, range?.endSec ?? source.startSec + source.duration)

    return endSec - startSec > EPSILON ? [{ source, startSec, endSec }] : []
  })
)

// Live never lays two clips over each other on a track, so windows that share time are not merged.
export const consolidateOverlaps = (clips: readonly Span[], range?: { startSec: number; endSec: number }) => {
  const windows = windowsOf(clips, range).sort((left, right) => left.startSec - right.startSec)

  return windows.some((window, index) => index > 0 && window.startSec < (windows[index - 1]?.endSec ?? -Infinity) - EPSILON)
}

// One id may exist once in a clip; a duplicated clip brings the same ids a second time.
const uniqueId = (id: string | undefined, seen: Set<string>) => {
  if (id === undefined || seen.has(id)) return undefined
  seen.add(id)

  return id
}

// Playback holds the last value of a stream (a bend or pressure per channel, poly pressure per pitch and channel, the mod wheel on CC 1, slide on
// CC 74) into the next window, and rests it to 0 at the end of the clip. These keys follow compileClipInstrumentExpression.
const MOD_WHEEL_CC = 1
const SLIDE_CC = 74

type ValueEvent = { id?: string; beat: number; value: number }

const channelKey = (event: { channel?: number }) => String(event.channel ?? '')

const ccKey = (event: MidiCcEvent) => {
  if (event.controller === MOD_WHEEL_CC) return 'mod-wheel'

  return event.controller === SLIDE_CC ? `slide:${channelKey(event)}` : undefined
}

// The events of one kind in the merged clip. A rest is held back until every window is in, so it never lands on a beat a later window sets itself.
const createStreamKind = <Event extends ValueEvent>(streamKey: (event: Event) => string | undefined) => {
  const merged: Event[] = []
  const rests: Array<{ key: string; event: Event }> = []

  return {
    merged,
    // Moves the events of one source window into the merged clip, opening it with the value its streams carry in.
    addWindow: (events: readonly Event[] | undefined, window: { offset: number; fromBeat: number; toBeat: number; base: number; seen: Set<string> }) => {
      const { offset, toBeat, base, seen } = window
      const windowStart = Math.max(0, window.fromBeat)
      // The value each stream plays with when the window opens, and the value it is left at when the window closes.
      const carried = new Map<string, Event>()
      const open = new Map<string, Event>()
      const setAtStart = new Set<string>()

      for (const event of events ?? []) {
        const key = streamKey(event)
        const beat = event.beat - offset

        if (key === undefined || beat >= toBeat) continue

        // The latest event wins; of events at one beat, the later one in the clip.
        if (!((open.get(key)?.beat ?? -Infinity) > event.beat)) open.set(key, event)

        if (beat < windowStart && !((carried.get(key)?.beat ?? -Infinity) > event.beat)) carried.set(key, event)

        if (Math.abs(beat - windowStart) <= EPSILON) setAtStart.add(key)
      }

      for (const [key, event] of carried) {
        // A carried zero is kept: it can still take a note back from another stream of it.
        if (!setAtStart.has(key)) merged.push({ ...event, id: undefined, beat: base + windowStart })
      }

      for (const event of events ?? []) {
        const beat = event.beat - offset

        if (beat >= windowStart && beat < toBeat) merged.push({ ...event, id: uniqueId(event.id, seen), beat: base + beat })
      }

      for (const [key, event] of open) {
        if (event.value !== 0) rests.push({ key, event: { ...event, id: undefined, beat: base + toBeat, value: 0 } })
      }
    },
    // A rest at the merged clip's own end is the clip ending, which playback already does.
    finish: (lastBeat: number) => {
      const set = new Set(merged.flatMap((event) => {
        const key = streamKey(event)

        return key === undefined ? [] : [`${key}@${Math.round(event.beat * 1e6)}`]
      }))

      for (const { key, event } of rests) {
        if (event.beat < lastBeat - EPSILON && !set.has(`${key}@${Math.round(event.beat * 1e6)}`)) merged.push(event)
      }

      return merged.length > 0 ? merged.sort((left, right) => left.beat - right.beat) : undefined
    },
  }
}

// A pressure set for a note by poly pressure and channel pressure plays the poly value last. Merged, an earlier clip's poly pressure on a
// member channel would reach the notes of a later clip on that pitch, and playing only a channel pressure there, so the merge is refused.
const memberPressure = (window: Window<ConsolidateSource>, bpm: number) => {
  const { source } = window
  const offset = source.midiOffsetBeats ?? 0
  const toBeat = (window.endSec - source.startSec) * bpm / 60
  const played = (event: { beat: number; channel?: number }) => event.beat - offset < toBeat && (event.channel ?? 1) >= 2

  return {
    poly: new Set((source.midi.polyPressure ?? []).filter(played).map((event) => `${event.channel}:${event.pitch}`)),
    channel: new Set((source.midi.channelPressure ?? []).filter(played).map((event) => event.channel)),
    notes: new Set(source.midi.notes.map((note) => `${note.channel ?? 1}:${note.pitch}`)),
  }
}

export const consolidateRefusal = (input: {
  clips: readonly ConsolidateSource[]
  bpm: number
  range?: { startSec: number; endSec: number }
}) => {
  if (consolidateOverlaps(input.clips, input.range)) return consolidateRefusals.overlap
  const windows = windowsOf(input.clips, input.range).sort((left, right) => left.startSec - right.startSec).map((window) => memberPressure(window, input.bpm))

  const leaks = windows.some((earlier, index) => earlier.poly.size > 0 && windows.slice(index + 1).some((later) => (
    [...earlier.poly].some((key) => later.notes.has(key) && later.channel.has(Number(key.split(':')[0])))
  )))

  return leaks ? consolidateRefusals.pressure : undefined
}

// Merges MIDI clips into the one clip spanning their windows. A note keeps the part of it that plays inside its clip's window;
// a note or event that begins or ends exactly on a window edge adds no sound there and is dropped. Each window opens with the
// expression value playback carries into it, and a clip end rests what it left open so it does not reach the next clip.
export const consolidateMidiClips = (input: {
  clips: readonly ConsolidateSource[]
  bpm: number
  range?: { startSec: number; endSec: number }
}): ConsolidatedMidiClip | null => {
  const windows = windowsOf(input.clips, input.range).sort((left, right) => left.startSec - right.startSec)
  const [first] = windows

  if (!first) return null
  // A time range is the clip's bounds, empty space included; without one the clip spans what is merged.
  const startSec = input.range?.startSec ?? first.startSec
  const endSec = input.range?.endSec ?? Math.max(...windows.map((window) => window.endSec))
  const beatsPerSec = input.bpm / 60
  const seen = new Set<string>()
  const notes: MidiNote[] = []
  const cc = createStreamKind<MidiCcEvent>(ccKey)
  const pitchBends = createStreamKind<MidiPitchBendEvent>(channelKey)
  const channelPressure = createStreamKind<MidiChannelPressureEvent>(channelKey)
  const polyPressure = createStreamKind<MidiPolyPressureEvent>((event) => `${channelKey(event)}:${event.pitch}`)

  for (const window of windows) {
    const { source } = window
    const offset = source.midiOffsetBeats ?? 0
    const fromBeat = (window.startSec - source.startSec) * beatsPerSec
    const toBeat = (window.endSec - source.startSec) * beatsPerSec
    // Where beat 0 of this clip sits in the new clip.
    const base = (source.startSec - startSec) * beatsPerSec
    const placement = { offset, fromBeat, toBeat, base, seen }

    for (const entry of source.midi.notes) {
      const playStart = Math.max(0, entry.beat - offset)
      const from = Math.max(playStart, fromBeat)
      const to = Math.min(entry.beat - offset + entry.length, toBeat)

      if (to - from > EPSILON) notes.push({ ...entry, id: uniqueId(entry.id, seen), beat: base + from, length: to - from })
    }

    cc.addWindow(source.midi.cc, placement)
    pitchBends.addWindow(source.midi.pitchBends, placement)
    channelPressure.addWindow(source.midi.channelPressure, placement)
    polyPressure.addWindow(source.midi.polyPressure, placement)
  }

  const lastBeat = (endSec - startSec) * beatsPerSec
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
      cc: cc.finish(lastBeat),
      pitchBends: pitchBends.finish(lastBeat),
      channelPressure: channelPressure.finish(lastBeat),
      polyPressure: polyPressure.finish(lastBeat),
    },
  }
}
