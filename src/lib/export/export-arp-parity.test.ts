import { expect, test } from 'bun:test'
import { compilePortableExportSnapshot } from '@daw-browser/audio-engine/portable-export-snapshot'
import type { ExportFx } from '@daw-browser/audio-engine/export-mixdown'
import type { PortableFrameScheduleEvent } from '@daw-browser/audio-engine/portable-frame-scheduling'
import { instrumentIdentities } from '@daw-browser/audio-engine/instrument-automation'
import { createDefaultArpeggiatorParams, createDefaultSynthParams } from '@daw-browser/shared'
import type { ExportRange } from '@daw-browser/audio-engine/export-range'
import { compileNativeOfflineRenderPlan } from '~/lib/export/native-offline-render-plan'
import { compileExportNoteEvents } from '~/lib/export/export-note-events'
import { compilePortableFrameSchedule } from '~/lib/portable-frame-schedule'
import type { RuntimeTrack } from '~/lib/timeline-runtime-types'

const sampleRateHz = 48_000
const bpm = 120

type PlayedNote = { type: 'note-on' | 'note-off'; frame: number; pitch: number; velocity: number }

const arpFx: ExportFx = {
  masterFxInstances: [],
  masterVolume: 1,
  trackFx: {
    lead: {
      instances: [],
      arp: { ...createDefaultArpeggiatorParams(), pattern: 'updown', gate: 0.5 },
      instrument: { kind: 'synth', instanceId: 'synth:lead', params: createDefaultSynthParams() },
    },
  },
}

// Off the grid origin (1.3 s is beat 2.6), trimmed by a MIDI offset, with a chord held across a second chord.
const lead = (): RuntimeTrack => ({
  id: 'lead',
  name: 'Lead',
  kind: 'instrument',
  volume: 1,
  clips: [{
    id: 'clip-lead',
    name: 'Lead',
    color: '#fff',
    startSec: 1.3,
    duration: 3,
    midiOffsetBeats: 0.5,
    midi: {
      wave: 'sine',
      notes: [
        { id: 'c', beat: 0, length: 4, pitch: 60, velocity: 0.9 },
        { id: 'e', beat: 0, length: 4, pitch: 64, velocity: 0.6 },
        { id: 'g', beat: 1, length: 3, pitch: 67, velocity: 0.8 },
        { id: 'high', beat: 4.5, length: 1.5, pitch: 72, velocity: 0.7 },
      ],
    },
  }],
})

const ranges: readonly { name: string; range: ExportRange }[] = [
  { name: 'whole project', range: { mode: 'whole' } },
  { name: 'loop region off the clip start', range: { mode: 'loop', startSec: 2, endSec: 4 } },
]

const played = (events: readonly PortableFrameScheduleEvent[], originFrame = 0): PlayedNote[] => events.flatMap((event): PlayedNote[] => (
  event.type === 'note-on'
    ? [{ type: event.type, frame: event.frame - originFrame, pitch: event.pitch, velocity: Math.fround(event.velocity) }]
    : event.type === 'note-off'
      ? [{ type: event.type, frame: event.frame - originFrame, pitch: event.pitch, velocity: 0 }]
      : []
)).sort((left, right) => left.frame - right.frame || left.type.localeCompare(right.type) || left.pitch - right.pitch)

// What playback compiles from the song start, cut to the exported range.
const playbackNotes = (tracks: RuntimeTrack[], startSec: number, endSec: number) => {
  const schedule = compilePortableFrameSchedule({
    revision: 1,
    transportEpoch: 1,
    sampleRateHz,
    bpm,
    timeOrigin: { timelineSec: 0, frame: 0 },
    rangeEndSec: endSec,
    tracks,
    automationEnvelopes: [],
    instruments: instrumentIdentities(arpFx.trackFx),
    noteTrackIds: new Set(instrumentIdentities(arpFx.trackFx).keys()),
    arpeggiators: new Map(Object.entries(arpFx.trackFx ?? {}).map(([trackId, entry]) => [trackId, entry.arp])),
  })

  const startFrame = Math.round(startSec * sampleRateHz)

  return played(schedule.events.filter((event) => event.frame >= startFrame), startFrame)
}

const nativeNotes = (tracks: RuntimeTrack[], range: ExportRange): PlayedNote[] => {
  const { plan } = compileNativeOfflineRenderPlan({
    tracks,
    fx: arpFx,
    automationEnvelopes: [],
    sidechainRoutes: [],
    bpm,
    range,
    sampleRateHz,
    channelCount: 2,
    tailFrames: 0,
    projectGeneration: 1,
  })

  return [plan.schedule, ...(plan.scheduleWindows ?? [])].filter((window, index, all) => all.indexOf(window) === index).flatMap((window) => {
    const view = new DataView(window.buffer, window.byteOffset, window.byteLength)
    const windowStart = Number(view.getBigUint64(16, true))

    return Array.from({ length: view.getUint32(44, true) }, (_, index): PlayedNote => {
      const offset = 72 + index * 48
      const type = view.getUint32(offset + 32, true) === 1 ? 'note-on' : 'note-off'

      return {
        type,
        frame: windowStart + view.getUint32(offset + 28, true),
        pitch: view.getUint32(offset + 40, true),
        velocity: view.getFloat32(offset + 44, true),
      }
    })
  }).sort((left, right) => left.frame - right.frame || left.type.localeCompare(right.type) || left.pitch - right.pitch)
}

const browserNotes = (tracks: RuntimeTrack[], range: ExportRange): PlayedNote[] => {
  const bounds = range.mode === 'whole' ? { startSec: 0, endSec: 4.3 } : range

  const snapshot = compilePortableExportSnapshot({
    tracks,
    bpm,
    range,
    sampleRateHz,
    revision: 1,
    epoch: 1,
    firstSequence: 1,
    fx: arpFx,
    allowInstruments: true,
    instrumentNotes: compileExportNoteEvents({ tracks, fx: arpFx, bpm, sampleRateHz, startSec: bounds.startSec, endSec: bounds.endSec }),
  })

  if (!snapshot.supported) throw new Error(snapshot.reasons.join(' '))

  return played(snapshot.automation)
}

for (const { name, range } of ranges) {
  test(`every export path sends playback's arpeggiated notes: ${name}`, () => {
    const tracks = [lead()]
    const startSec = range.mode === 'whole' ? 0 : range.startSec
    const endSec = range.mode === 'whole' ? 4.3 : range.endSec
    const expected = playbackNotes(tracks, startSec, endSec)

    // The arp must really have expanded the clip: more steps than the four source notes, on the 1/16 grid.
    expect(expected.filter((note) => note.type === 'note-on').length).toBeGreaterThan(8)
    expect(nativeNotes(tracks, range)).toEqual(expected)
    expect(browserNotes(tracks, range)).toEqual(expected)
  })
}
