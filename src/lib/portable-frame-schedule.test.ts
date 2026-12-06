import { expect, test } from 'bun:test'
import { getAutomationEnvelopeSchedulePlan } from '@daw-browser/audio-engine/automation'
import { getScheduledMidiEvents } from '@daw-browser/audio-engine/audio-scheduling'
import type { InstrumentIdentity } from '@daw-browser/audio-engine/instrument-automation'
import { eventsForPortableFrameBlock, isPortableFrameScheduleCurrent, portableFrameAtTimelineTime } from '@daw-browser/audio-engine/portable-frame-scheduling'
import { synthAutomationKey, type AutomationEnvelope } from '@daw-browser/shared'
import type { RuntimeTrack } from '~/lib/timeline-runtime-types'
import { compilePortableFrameSchedule, compilePortableFrameScheduleWindow, createPortableFrameScheduleWindowCompiler } from '~/lib/portable-frame-schedule'

const automation: AutomationEnvelope = {
  id: 'automation-a',
  projectId: 'project-a',
  target: { kind: 'track', trackId: 'track-a' },
  targetKey: 'automation-a',
  parameterId: 'volume',
  enabled: true,
  points: [
    { id: 'start', timeSec: 0, value: 0.5, interpolation: 'linear' },
    { id: 'end', timeSec: 2, value: 1, interpolation: 'linear' },
  ],
  updatedAt: 1,
}

const track: RuntimeTrack = {
  id: 'track-a',
  name: 'Instrument',
  volume: 0.8,
  clips: [{
    id: 'clip-a',
    name: 'MIDI',
    color: '#fff',
    startSec: 0,
    duration: 2,
    midiOffsetBeats: 0,
    midi: {
      wave: 'sine',
      notes: [{ id: 'note-a', beat: 0, length: 1, pitch: 60, velocity: 0.7 }],
      cc: [{ id: 'cc-a', beat: 1, controller: 1, value: 0.5 }],
      mappings: [{
        id: 'mapping-a',
        source: { kind: 'cc', controller: 1 },
        target: { parameterId: 'volume' },
        outputMin: 0,
        outputMax: 1,
      }],
    },
  }],
}

const input = {
  revision: 7,
  transportEpoch: 3,
  sampleRateHz: 48_000,
  bpm: 60,
  timeOrigin: { timelineSec: 0, frame: 0 },
  rangeEndSec: 2,
  tracks: [track],
  automationEnvelopes: [automation],
  instruments: new Map<string, InstrumentIdentity>([['track-a', { kind: 'synth', instanceId: 'synth-a' }]]),
  noteTrackIds: new Set(['track-a']),
  arpeggiators: new Map(),
}

test('a MIDI clip on a track without an instrument produces no instrument events', () => {
  const schedule = compilePortableFrameSchedule({ ...input, instruments: new Map(), noteTrackIds: new Set() })

  expect(schedule.events.filter((event) =>
    event.target.kind === 'instrument' && event.target.trackId === track.id,
  )).toEqual([])
})

test('a native instrument track can receive notes without claiming a Synth identity', () => {
  const synthLane: AutomationEnvelope = {
    ...automation,
    parameterId: synthAutomationKey(track.id, 'native-instance', 'filter.frequency'),
  }

  const schedule = compilePortableFrameSchedule({
    ...input,
    instruments: new Map(),
    noteTrackIds: new Set([track.id]),
    automationEnvelopes: [synthLane],
  })

  expect(schedule.events.some((event) => event.type === 'note-on')).toBe(true)
  expect(schedule.events.filter((event) => event.type === 'instrument-parameter')).toEqual([])
})

// Failure modes: callback-end note-offs, seek seeds,
// overlapping clips, MIDI trim, arp identity, non-integral frames, and loop shifts.
test('prepared native windows exactly match independent portable compilation', () => {
  for (const sampleRateHz of [44_100, 48_000, 96_000]) {
    for (const bpm of [60, 123]) {
      const tracks: RuntimeTrack[] = [{
        ...track,
        clips: [
          ...track.clips,
          { ...track.clips[0]!, id: 'overlap', startSec: 0.213, duration: 3.1, midiOffsetBeats: 0.35 },
        ],
      }]

      const base = { ...input, sampleRateHz, bpm, tracks }
      const compileWindow = createPortableFrameScheduleWindowCompiler(base)

      for (const frame of [0, 1, 511, 512, 9_731, 44_100, 48_000, 96_000, 150_000]) {
        for (const frameCount of [128, 512, 96_000]) {
          for (const shift of [0, 24_001]) {
            const window = {
              timeOrigin: { timelineSec: frame / sampleRateHz, frame: frame + shift },
              rangeStartFrame: frame + shift,
              rangeEndFrame: frame + shift + frameCount,
            }

            expect(compileWindow(window)).toEqual(compilePortableFrameScheduleWindow({
              ...base, ...window,
              eventRangeStartSec: window.timeOrigin.timelineSec,
              stableNoteIds: true,
              noteScheduleStartSec: 0,
              clipSpanningNoteOn: true,
            }))
          }
        }
      }
    }
  }
})

test('prepared compiler owns no cache across replacement snapshots', () => {
  const window = { timeOrigin: input.timeOrigin, rangeStartFrame: 0, rangeEndFrame: 48_000 }
  const before = createPortableFrameScheduleWindowCompiler(input)(window)

  const changed = {
    ...input, revision: input.revision + 1, bpm: 123,
    tracks: [{ ...track, clips: [{ ...track.clips[0]!, midi: { wave: 'sine', notes: [{ beat: 0, length: 1, pitch: 72 }] } }] } satisfies RuntimeTrack],
  }

  const after = createPortableFrameScheduleWindowCompiler(changed)(window)
  expect(after.revision).toBe(changed.revision)
  expect(after.events.filter((event) => event.type === 'note-on').map((event) => event.pitch)).toEqual([72])
  expect(after.events).not.toEqual(before.events)
})

test('clip mappings do not schedule parameter changes; timeline expression and automation stay intact', () => {
  const schedule = compilePortableFrameSchedule(input)
  const frameAt = (timeSec: number) => portableFrameAtTimelineTime(schedule, timeSec)
  const clip = track.clips[0]

  if (!clip) throw new Error('Expected fixture clip.')

  const expectedNotes = getScheduledMidiEvents({
    clip,
    bpm: input.bpm,
    notes: clip.midi?.notes ?? [],
    rangeStartSec: 0,
    rangeEndSec: 2,
  })

  const expectedAutomation = getAutomationEnvelopeSchedulePlan(automation, {
    playheadSec: 0,
    startLimitSec: 0,
    endLimitSec: 2,
  }, 1)

  expect(schedule.events.filter((event) => event.type === 'note-on' || event.type === 'note-off')).toEqual([
    { frame: frameAt(expectedNotes[0]?.startSec ?? 0), sequence: 3, type: 'note-on', target: { kind: 'instrument', trackId: 'track-a' }, noteId: 1, pitch: 60, velocity: 0.7 },
    { frame: frameAt(expectedNotes[0]?.endSec ?? 0), sequence: 4, type: 'note-off', target: { kind: 'instrument', trackId: 'track-a' }, noteId: 1, pitch: 60 },
  ])
  // CC 1 still moves the synth's Modwheel source independently of the clip's legacy mapping field.
  expect(schedule.events.filter((event) => event.type === 'instrument-expression')).toEqual([
    { frame: 48_000, sequence: 5, type: 'instrument-expression', target: { kind: 'instrument', trackId: 'track-a' }, expression: 'mod-wheel', noteId: 0, value: 0.5 },
  ])
  expect(schedule.events.filter((event) => event.type.startsWith('parameter'))).toEqual([
    {
      frame: frameAt(expectedAutomation[0]?.timeSec ?? 0),
      sequence: 1,
      type: 'parameter-set',
      target: { kind: 'parameter', scope: 'track', trackId: 'track-a', parameterId: 'mixer.gain' },
      value: expectedAutomation[0]?.value,
    },
    {
      endFrame: frameAt(expectedAutomation[1]?.timeSec ?? 0),
      endValue: expectedAutomation[1]?.value,
      frame: frameAt(expectedAutomation[0]?.timeSec ?? 0),
      interpolation: 'linear',
      sequence: 2,
      startFrame: frameAt(expectedAutomation[0]?.timeSec ?? 0),
      startValue: expectedAutomation[0]?.value,
      target: { kind: 'parameter', scope: 'track', trackId: 'track-a', parameterId: 'mixer.gain' },
      type: 'parameter-ramp',
    },
  ])
})

test('keeps hold and linear automation exact over ten seconds, one minute, and five minutes', () => {
  for (const durationSec of [10, 60, 300]) {
    const hold: AutomationEnvelope = {
      ...automation,
      id: `hold-${durationSec}`,
      points: [
        { id: 'hold-start', timeSec: 0, value: 0.25, interpolation: 'hold' },
        { id: 'hold-end', timeSec: durationSec, value: 0.75, interpolation: 'hold' },
      ],
    }

    const linear: AutomationEnvelope = {
      ...automation,
      id: `linear-${durationSec}`,
      points: [
        { id: 'linear-start', timeSec: 0, value: 0.25, interpolation: 'linear' },
        { id: 'linear-end', timeSec: durationSec, value: 0.75, interpolation: 'linear' },
      ],
    }

    const schedule = compilePortableFrameSchedule({
      ...input,
      rangeEndSec: durationSec + 1,
      tracks: [],
      automationEnvelopes: [hold, linear],
    })

    const expectedFrame = durationSec * input.sampleRateHz
    const events = schedule.events.filter((event) => event.type.startsWith('parameter'))
    expect(events.some((event) => event.type === 'parameter-set'
      && event.frame === expectedFrame && event.value === 0.75)).toBe(true)
    expect(events.some((event) => event.type === 'parameter-ramp'
      && event.startFrame === 0 && event.endFrame === expectedFrame)).toBe(true)
    expect(events.flatMap((event) => (
      event.type === 'parameter-ramp'
        ? [event.startFrame, event.endFrame]
        : [event.frame]
    )).every(Number.isSafeInteger)).toBe(true)
  }
})

test('keeps same-frame caller order, excludes a block end boundary, and invalidates after a seek epoch', () => {
  const schedule = compilePortableFrameSchedule(input)
  const block = eventsForPortableFrameBlock(schedule, 0, 48_000)

  expect(block.events.map((event) => [event.frameOffset, event.sequence])).toEqual([
    [0, 1],
    [0, 2],
    [0, 3],
  ])
  expect(block.events.some((event) => event.frameOffset === 48_000)).toBe(false)
  expect(isPortableFrameScheduleCurrent(schedule, { revision: 7, transportEpoch: 3 })).toBe(true)
  expect(isPortableFrameScheduleCurrent(schedule, { revision: 7, transportEpoch: 4 })).toBe(false)
})

test('keeps a spanning note identity stable across logical loop windows', () => {
  const spanningTrack: RuntimeTrack = {
    ...track,
    clips: [{
      ...track.clips[0]!,
      duration: 8,
      midi: {
        ...track.clips[0]!.midi!,
        notes: [{ id: 'long-note', beat: 0, length: 8, pitch: 60, velocity: 0.7 }],
      },
    }],
  }

  const first = compilePortableFrameSchedule({
    ...input,
    tracks: [spanningTrack],
    rangeEndSec: 2,
    stableNoteIds: true,
    clipSpanningNoteOn: true,
  })

  const second = compilePortableFrameSchedule({
    ...input,
    timeOrigin: { timelineSec: 2, frame: 96_000 },
    tracks: [spanningTrack],
    rangeEndSec: 4,
    stableNoteIds: true,
    clipSpanningNoteOn: true,
  })

  const firstNote = first.events.find((event) => event.type === 'note-on')
  const secondNote = second.events.find((event) => event.type === 'note-on')
  expect(firstNote?.noteId).toBe(secondNote?.noteId)
  expect(secondNote?.frame).toBe(96_000)
})

test('emits release and retrigger events instead of collapsing adjacent notes', () => {
  const adjacentTrack: RuntimeTrack = {
    ...track,
    clips: [{
      ...track.clips[0]!,
      midi: {
        ...track.clips[0]!.midi!,
        notes: [
          { id: 'first', beat: 0, length: 1, pitch: 60, velocity: 0.5 },
          { id: 'second', beat: 1, length: 1, pitch: 60, velocity: 0.8 },
        ],
      },
    }],
  }

  const events = compilePortableFrameSchedule({
    ...input,
    tracks: [adjacentTrack],
    automationEnvelopes: [],
  }).events.filter((event) => event.type === 'note-on' || event.type === 'note-off')

  expect(events.map((event) => event.type)).toEqual(['note-on', 'note-off', 'note-on', 'note-off'])
  expect(events.map((event) => event.noteId)).toEqual([1, 1, 2, 2])
})

test('releases active voices at a loop boundary before retriggering the next iteration', () => {
  const longTrack: RuntimeTrack = {
    ...track,
    clips: [{
      ...track.clips[0]!,
      midi: {
        ...track.clips[0]!.midi!,
        notes: [{ id: 'boundary-note', beat: 0, length: 2, pitch: 60, velocity: 0.7 }],
      },
    }],
  }

  const events = compilePortableFrameSchedule({
    ...input,
    tracks: [longTrack],
    automationEnvelopes: [],
    rangeEndSec: 2,
    loop: { loopEnabled: true, loopStartSec: 0, loopEndSec: 1 },
  }).events.filter((event) => event.type === 'note-on' || event.type === 'note-off')

  expect(events.map((event) => [event.frame, event.type])).toEqual([
    [0, 'note-on'],
    [48_000, 'note-off'],
    [48_000, 'note-on'],
    [96_000, 'note-off'],
  ])
  expect(events[1]?.noteId).not.toBe(events[2]?.noteId)
})

// A note's id names its loop pass by the raw frame the pass began at, so a compile from a later seam (its loop shifted
// by the passes already played) gives the same note in the same pass the same id. The loop stays in arrangement frames.
test('W-R5 a loop pass keeps its note ids in a compile from a later seam whose raw origin is past its timeline origin', () => {
  const shortTrack: RuntimeTrack = {
    ...track,
    clips: [{ ...track.clips[0]!, midi: { ...track.clips[0]!.midi!, notes: [{ id: 'pass-note', beat: 0, length: 0.75, pitch: 60, velocity: 0.7 }] } }],
  }

  const base = { ...input, tracks: [shortTrack], automationEnvelopes: [], stableNoteIds: true, clipSpanningNoteOn: true }

  const noteOns = (schedule: ReturnType<typeof compilePortableFrameSchedule>) => schedule.events
    .flatMap((event) => event.type === 'note-on' ? [[event.frame, event.noteId] as const] : [])

  const first = noteOns(compilePortableFrameSchedule({ ...base, rangeEndSec: 5, loop: { loopEnabled: true, loopStartSec: 0, loopEndSec: 1 } }))
  // The seam is raw frame 110_000, 14_000 frames into the third pass: the raw loop starts two seconds (two passes) later.
  const arrangement = 14_000 / 48_000

  const later = noteOns(compilePortableFrameSchedule({ ...base, timeOrigin: { timelineSec: arrangement, frame: 110_000 }, rangeEndSec: arrangement + 3,
    loop: { loopEnabled: true, loopStartSec: 0, loopEndSec: 1 } }))

  const idAt = (notes: typeof first, frame: number) => notes.find(([at]) => at === frame)?.[1]
  expect({ spanning: idAt(later, 110_000) === idAt(first, 96_000), fourth: idAt(later, 144_000) === idAt(first, 144_000),
    distinct: new Set(first.map(([, id]) => id)).size === first.length })
    .toEqual({ spanning: true, fourth: true, distinct: true })
})

// A bend held when the loop jumps back must not carry into the next pass (and a pass starting inside the bend starts bent).
const bendTrack: RuntimeTrack = {
  ...track,
  clips: [{
    ...track.clips[0]!,
    duration: 4,
    midi: { wave: 'sine', notes: [{ id: 'held', beat: 0, length: 4, pitch: 60, velocity: 0.7 }], pitchBends: [{ id: 'bend', beat: 0.5, value: 0.75 }] },
  }],
}

const bends = (events: readonly { type: string }[]) => events.flatMap((event) => (
  'expression' in event && 'frame' in event && 'value' in event && 'noteId' in event && event.type === 'instrument-expression'
    ? [[event.frame, event.noteId, event.expression, event.value]] : []
))

test('a loop pass returns the instrument-wide bend to rest at its end, before the next pass bends again', () => {
  const schedule = compilePortableFrameSchedule({
    ...input, tracks: [bendTrack], automationEnvelopes: [], rangeEndSec: 2, loop: { loopEnabled: true, loopStartSec: 0, loopEndSec: 1 },
  })

  expect(bends(schedule.events)).toEqual([
    [24_000, 0, 'pitch-bend', 0.75],
    [48_000, 0, 'pitch-bend', 0],
    [72_000, 0, 'pitch-bend', 0.75],
    [96_000, 0, 'pitch-bend', 0],
  ])
})

test('a window that starts inside a held bend is seeded with it, and a note held into the window gets its own seed', () => {
  const memberTrack: RuntimeTrack = {
    ...bendTrack,
    clips: [{
      ...bendTrack.clips[0]!,
      midi: { ...bendTrack.clips[0]!.midi!, notes: [{ id: 'held', beat: 0, length: 4, pitch: 60, velocity: 0.7, channel: 2 }], pitchBends: [{ id: 'own', beat: 1, value: -0.5, channel: 2 }, { id: 'all', beat: 1, value: 0.75 }] },
    }],
  }

  const compileWindow = createPortableFrameScheduleWindowCompiler({ ...input, tracks: [memberTrack], automationEnvelopes: [] })
  const events = compileWindow({ timeOrigin: { timelineSec: 0, frame: 0 }, rangeStartFrame: 96_000, rangeEndFrame: 144_000 }).events

  const held = events.find((event) => event.type === 'note-on')?.noteId

  expect(events.map((event) => event.type)).toEqual(['note-on', 'instrument-expression', 'instrument-expression'])
  expect(bends(events)).toEqual([[96_000, held, 'pitch-bend', -0.5], [96_000, 0, 'pitch-bend', 0.75]])
})
