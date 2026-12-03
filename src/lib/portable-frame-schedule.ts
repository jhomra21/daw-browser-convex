import {
  assertPortableFrameSchedule,
  portableEventWithFrame,
  portableFrameAtTimelineTime,
  type PortableFrameSchedule,
  type PortableFrameScheduleEvent,
  type PortableParameterTarget,
  type PortableSchedulePayload,
} from '@daw-browser/audio-engine/portable-frame-scheduling'
import { compilePortableAutomationEvents } from '@daw-browser/audio-engine/portable-automation-schedule'
import type { InstrumentIdentity } from '@daw-browser/audio-engine/instrument-automation'
import { getScheduledMidiEvents } from '@daw-browser/audio-engine/audio-scheduling'
import { resolveTrackMidiExpressionSchedule } from '@daw-browser/audio-engine/midi-expression-scheduling'
import { compileClipInstrumentExpression, type ExpressionNote, type InstrumentExpressionEvent } from '@daw-browser/audio-engine/midi-instrument-expression'
import { normalizeLegacyMidiClip, type ArpParams, type AutomationEnvelope } from '@daw-browser/shared'
import type { RuntimeTrack } from '~/lib/timeline-runtime-types'
import {
  loopFramesForTransport, splitLoopScheduleRange, type LoopTransport,
} from '@daw-browser/audio-engine/loop-frame-schedule'

export type PortableFrameScheduleAdapterInput = {
  revision: number
  transportEpoch: number
  sampleRateHz: number
  bpm: number
  timeOrigin: {
    timelineSec: number
    frame: number
  }
  rangeEndSec: number
  tracks: readonly RuntimeTrack[]
  automationEnvelopes: readonly AutomationEnvelope[]
  /** The instrument each track plays now: an instrument lane reaches the core only while its track still plays its instrument. */
  instruments: ReadonlyMap<string, InstrumentIdentity>
  arpeggiators: ReadonlyMap<string, ArpParams | undefined>
  stableNoteIds?: boolean
  eventRangeStartSec?: number
  noteScheduleStartSec?: number
  clipSpanningNoteOn?: boolean
  loop?: LoopTransport
  // The raw frame the loop pass began at: the same in every compile of a run, whatever its origin or its shifted loop.
  loopPassFrame?: number
}

type PendingEvent = {
  timelineSec: number
  ordinal: number
  event: PortableSchedulePayload
}

const stableNoteId = (trackId: string, clipId: string, identity: string) => {
  let hash = 0x811c9dc5

  for (const character of `${trackId}:${clipId}:${identity}`) {
    hash ^= character.charCodeAt(0)
    hash = Math.imul(hash, 0x01000193)
  }

  return (hash >>> 0) || 1
}

const noteIdentity = (input: PortableFrameScheduleAdapterInput, identity: string) => (
  input.loopPassFrame === undefined ? identity : `${identity}:loop:${input.loopPassFrame}`
)

const midiExpressionTarget = (
  trackId: string,
  parameterId: string,
  effectInstanceId: string | undefined,
): PortableParameterTarget => ({
  kind: 'parameter',
  scope: 'track',
  trackId,
  effectInstanceId,
  parameterId: parameterId === 'volume' ? 'mixer.gain' : parameterId,
})

export const eventPriorityAtFrame = (event: PortableFrameScheduleEvent) => (
  event.type === 'note-off' ? 0 : event.type === 'note-on' ? 1 : 2
)

const noteChannel = (note: { channel?: number }) => note.channel ?? 1

type PreparedMidiClip = {
  notes: Array<ReturnType<typeof getScheduledMidiEvents>[number] & { noteId: number }>
}

type ScheduledMidiNote = ReturnType<typeof getScheduledMidiEvents>[number] & { noteId?: number }

type PreparedMidiSchedule = {
  clips: ReadonlyMap<RuntimeTrack['clips'][number], PreparedMidiClip>
  expressionTracks: ReadonlySet<RuntimeTrack>
}

/**
 * App-owned projection from the hydrated timeline snapshot to the engine's
 * frame contract. Timing and interpolation remain delegated to engine
 * authorities; this layer only provides browser-owned identities and data.
 */
const compileSinglePortableFrameSchedule = (
  input: PortableFrameScheduleAdapterInput,
  prepared?: PreparedMidiSchedule,
): PortableFrameSchedule => {
  const pending: PendingEvent[] = []
  let ordinal = 0
  let nextNoteId = 1

  const append = (timelineSec: number, event: PendingEvent['event']) => {
    pending.push({ timelineSec, ordinal, event })
    ordinal += 1
  }

  const window = {
    playheadSec: input.timeOrigin.timelineSec,
    startLimitSec: input.eventRangeStartSec ?? input.timeOrigin.timelineSec,
    endLimitSec: input.rangeEndSec,
    sampleRateHz: input.sampleRateHz,
  }

  for (const { timelineSec, payload } of compilePortableAutomationEvents(input.automationEnvelopes, window, input.instruments)) {
    append(timelineSec, payload)
  }

  for (const track of input.tracks) {
    const instrumentExpression: InstrumentExpressionEvent[] = []

    const expressions = prepared && !prepared.expressionTracks.has(track) ? [] : resolveTrackMidiExpressionSchedule({
      clips: track.clips,
      trackId: track.id,
      trackVolume: track.volume,
      automationEnvelopes: input.automationEnvelopes,
      bpm: input.bpm,
      rangeStartSec: input.eventRangeStartSec ?? input.timeOrigin.timelineSec,
      rangeEndSec: input.rangeEndSec,
    })

    for (const expression of expressions) {
      append(expression.timeSec, {
        type: expression.phase === 'restore' ? 'parameter-restore' : 'parameter-set',
        target: midiExpressionTarget(track.id, expression.target.parameterId, expression.target.effectInstanceId),
        value: expression.value,
      })
    }

    for (const clip of track.clips) {
      if (!clip.midi) continue
      const preparedClip = prepared?.clips.get(clip)

      const notes: ScheduledMidiNote[] = preparedClip
        ? preparedClip.notes
          .filter((note) => note.startSec < input.rangeEndSec
            && note.endSec >= input.timeOrigin.timelineSec - 0.5 / input.sampleRateHz)
          .map((note) => ({ ...note, endSec: Math.min(note.endSec, input.rangeEndSec) }))
        : getScheduledMidiEvents({
          clip,
          bpm: input.bpm,
          notes: clip.midi.notes,
          rangeStartSec: input.noteScheduleStartSec ?? input.eventRangeStartSec ?? input.timeOrigin.timelineSec,
          rangeEndSec: input.rangeEndSec,
          arp: input.arpeggiators.get(track.id),
        })

      const expressionNotes: ExpressionNote[] = []

      for (const note of notes) {
        const noteId = input.stableNoteIds
          ? note.noteId ?? stableNoteId(track.id, clip.id, noteIdentity(input, note.identity))
          : nextNoteId

        if (
          input.clipSpanningNoteOn === true
          && note.startSec < input.timeOrigin.timelineSec
          && note.endSec > input.timeOrigin.timelineSec
        ) {
          append(input.timeOrigin.timelineSec, {
            type: 'note-on',
            target: { kind: 'instrument', trackId: track.id },
            noteId,
            pitch: note.pitch,
            velocity: note.velocity ?? 1,
          })
        }

        nextNoteId += 1
        expressionNotes.push({ noteId, pitch: note.pitch, channel: noteChannel(note), startSec: note.startSec, endSec: note.endSec })
        append(note.startSec, {
          type: 'note-on',
          target: { kind: 'instrument', trackId: track.id },
          noteId,
          pitch: note.pitch,
          velocity: note.velocity ?? 1,
        })
        append(note.endSec, {
          type: 'note-off',
          target: { kind: 'instrument', trackId: track.id },
          noteId,
          pitch: note.pitch,
        })
      }

      // A note's own events follow its note-on, so a bend sent before the note starts it bent.
      for (const event of compileClipInstrumentExpression({
        clip,
        bpm: input.bpm,
        notes: expressionNotes,
        rangeStartSec: input.eventRangeStartSec ?? input.timeOrigin.timelineSec,
        rangeEndSec: input.rangeEndSec,
      })) {
        if (event.noteId === 0) instrumentExpression.push(event)
        else append(event.timeSec, { type: 'instrument-expression', target: { kind: 'instrument', trackId: track.id }, expression: event.expression, noteId: event.noteId, value: event.value })
      }
    }

    // One clip's end returns the instrument to rest, but never over the value a following clip sets at the same time.
    for (const event of instrumentExpression.sort((left, right) => left.timeSec - right.timeSec || Number(right.rest === true) - Number(left.rest === true))) {
      append(event.timeSec, { type: 'instrument-expression', target: { kind: 'instrument', trackId: track.id }, expression: event.expression, noteId: 0, value: event.value })
    }
  }

  const identity = {
    revision: input.revision,
    transportEpoch: input.transportEpoch,
    sampleRateHz: input.sampleRateHz,
    bpm: input.bpm,
    timeOrigin: input.timeOrigin,
  }

  const events = pending
    .flatMap((pendingEvent) => {
      const event = portableEventWithFrame(pendingEvent.event, pendingEvent.timelineSec, identity)

      return input.eventRangeStartSec === undefined
        || event.frame >= input.timeOrigin.frame
        && event.frame < portableFrameAtTimelineTime(identity, input.rangeEndSec)
        ? [{ event, ordinal: pendingEvent.ordinal }] : []
    })
    .sort((left, right) => left.event.frame - right.event.frame || left.ordinal - right.ordinal)
    .map(({ event }, index) => ({ ...event, sequence: index + 1 }))

  return assertPortableFrameSchedule({ ...identity, events })
}

export const compilePortableFrameSchedule = (
  input: PortableFrameScheduleAdapterInput,
): PortableFrameSchedule => {
  const loop = loopFramesForTransport(input.loop ?? {
    loopEnabled: false,
    loopStartSec: 0,
    loopEndSec: 0,
  }, input.sampleRateHz)

  if (!loop) return compileSinglePortableFrameSchedule(input)
  const startFrame = input.timeOrigin.frame

  const endFrame = portableFrameAtTimelineTime(
    { sampleRateHz: input.sampleRateHz, timeOrigin: input.timeOrigin },
    input.rangeEndSec,
  )

  const slices = splitLoopScheduleRange(startFrame, endFrame, loop)
  const passEndRests = new Set<PortableFrameScheduleEvent>()

  const schedules = slices.map((slice) => {
    const schedule = compileSinglePortableFrameSchedule({
    ...input,
    loop: undefined,
    loopPassFrame: slice.iteration === 0 ? 0 : slice.nativeStartFrame - (slice.arrangementStartFrame - loop.startFrame),
    timeOrigin: {
      timelineSec: input.timeOrigin.timelineSec
        + (slice.arrangementStartFrame - startFrame) / input.sampleRateHz,
      frame: slice.nativeStartFrame,
    },
    rangeEndSec: input.timeOrigin.timelineSec
      + (slice.arrangementEndFrame - startFrame) / input.sampleRateHz,
    eventRangeStartSec: input.timeOrigin.timelineSec
      + (slice.arrangementStartFrame - startFrame) / input.sampleRateHz,
    stableNoteIds: true,
    })

    const activeNotes = new Map<number, Extract<PortableFrameScheduleEvent, { type: 'note-on' }>>()
    const heldExpression = new Map<string, Extract<PortableFrameScheduleEvent, { type: 'instrument-expression' }>>()

    for (const event of schedule.events) {
      if (event.type === 'note-on') activeNotes.set(event.noteId, event)

      if (event.type === 'note-off') activeNotes.delete(event.noteId)

      if (event.type === 'instrument-expression' && event.noteId === 0) {
        heldExpression.set(`${event.target.trackId}\u0000${event.expression}`, event)
      }
    }

    // The loop jumps back, so a note ends and the instrument-wide expression the pass left held returns to rest.
    const boundaryEvents: PortableFrameScheduleEvent[] = [
      ...[...activeNotes.values()].map((event): PortableFrameScheduleEvent => ({
        type: 'note-off',
        target: event.target,
        noteId: event.noteId,
        pitch: event.pitch,
        frame: slice.nativeEndFrame,
        sequence: 0,
      })),
      ...[...heldExpression.values()].flatMap((event): PortableFrameScheduleEvent[] => event.value === 0 ? [] : [{
        ...event, value: 0, frame: slice.nativeEndFrame, sequence: 0,
      }]),
    ].map((event, index) => ({ ...event, sequence: schedule.events.length + index + 1 }))

    if (boundaryEvents.length === 0) return schedule

    for (const event of boundaryEvents) if (event.type === 'instrument-expression') passEndRests.add(event)

    return assertPortableFrameSchedule({
      ...schedule,
      events: [...schedule.events, ...boundaryEvents],
    })
  })

  const events = schedules.flatMap((schedule) => schedule.events)
    .sort((left, right) => left.frame - right.frame
      || eventPriorityAtFrame(left) - eventPriorityAtFrame(right)
      // The next pass sets its own value at its first frame, after this pass's rest.
      || Number(!passEndRests.has(left)) - Number(!passEndRests.has(right))
      || left.sequence - right.sequence)
    .map((event, index) => ({ ...event, sequence: index + 1 }))

  const base = schedules[0] ?? compileSinglePortableFrameSchedule(input)

  return assertPortableFrameSchedule({
    ...base,
    events,
  })
}

export const compilePortableFrameScheduleWindow = (
  input: PortableFrameScheduleAdapterInput & {
    rangeStartFrame: number
    rangeEndFrame: number
  },
): PortableFrameSchedule => {
  if (!Number.isSafeInteger(input.rangeStartFrame) || input.rangeStartFrame < 0
    || !Number.isSafeInteger(input.rangeEndFrame) || input.rangeEndFrame <= input.rangeStartFrame) {
    throw new Error('Portable frame schedule window bounds are invalid.')
  }

  const startSec = input.timeOrigin.timelineSec
    + (input.rangeStartFrame - input.timeOrigin.frame) / input.sampleRateHz

  const endSec = startSec + (input.rangeEndFrame - input.rangeStartFrame) / input.sampleRateHz

  return compilePortableFrameSchedule({
    ...input,
    timeOrigin: {
      timelineSec: startSec,
      frame: input.rangeStartFrame,
    },
    eventRangeStartSec: input.eventRangeStartSec ?? input.timeOrigin.timelineSec,
    rangeEndSec: endSec,
  })
}

/**
 * Native coordinators own an immutable snapshot. Prepare range-independent MIDI
 * once per coordinator, not once per callback. Mapped-expression tracks retain
 * the authority's window-specific restore/seed semantics; no global cache can
 * survive a snapshot, tempo, arp, or transport replacement.
 */
export const createPortableFrameScheduleWindowCompiler = (
  input: Pick<PortableFrameScheduleAdapterInput,
    'revision' | 'transportEpoch' | 'sampleRateHz' | 'bpm' | 'tracks' | 'automationEnvelopes' | 'instruments' | 'arpeggiators'>,
) => {
  const clips = new Map<RuntimeTrack['clips'][number], PreparedMidiClip>()
  const expressionTracks = new Set<RuntimeTrack>()

  for (const track of input.tracks) {
    for (const clip of track.clips) {
      if (!clip.midi) continue

      // Preserve MIDI schema validation even on tracks without mappings.
      if (normalizeLegacyMidiClip(clip.midi).mappings.length > 0) expressionTracks.add(track)
      clips.set(clip, {
        notes: getScheduledMidiEvents({
          clip, bpm: input.bpm, notes: clip.midi.notes, rangeStartSec: 0,
          arp: input.arpeggiators.get(track.id),
        }).map((note) => ({ ...note, noteId: stableNoteId(track.id, clip.id, note.identity) })),
      })
    }
  }

  return (window: {
    timeOrigin: PortableFrameScheduleAdapterInput['timeOrigin']
    rangeStartFrame: number
    rangeEndFrame: number
  }) => {
    if (!Number.isSafeInteger(window.rangeStartFrame) || window.rangeStartFrame < 0
      || !Number.isSafeInteger(window.rangeEndFrame) || window.rangeEndFrame <= window.rangeStartFrame) {
      throw new Error('Portable frame schedule window bounds are invalid.')
    }

    const startSec = window.timeOrigin.timelineSec
      + (window.rangeStartFrame - window.timeOrigin.frame) / input.sampleRateHz

    const endSec = startSec + (window.rangeEndFrame - window.rangeStartFrame) / input.sampleRateHz

    return compileSinglePortableFrameSchedule({
      ...input, timeOrigin: { timelineSec: startSec, frame: window.rangeStartFrame },
      rangeEndSec: endSec, eventRangeStartSec: startSec, noteScheduleStartSec: 0,
      stableNoteIds: true, clipSpanningNoteOn: true,
    }, { clips, expressionTracks })
  }
}
