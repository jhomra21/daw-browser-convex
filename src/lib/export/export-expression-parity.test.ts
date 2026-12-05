import { expect, test } from 'bun:test'
import type { ExportFx } from '@daw-browser/audio-engine/export-mixdown'
import type { InstrumentScheduleEvent, PortableFrameScheduleEvent } from '@daw-browser/audio-engine/portable-frame-scheduling'
import { instrumentIdentities } from '@daw-browser/audio-engine/instrument-automation'
import { createDefaultSynthParams, type SynthParamsUpdate } from '@daw-browser/shared'
import { peakFrequencyHz } from '../../../tools/effects-harness/instrument-dsp'
import { instruments } from '../../../tools/effects-harness/instruments'
import { renderInstrument } from '../../../tools/effects-harness/render-instrument'
import { compileNativeOfflineRenderPlan } from '~/lib/export/native-offline-render-plan'
import { compileExportNoteEvents } from '~/lib/export/export-note-events'
import { compilePortableFrameSchedule } from '~/lib/portable-frame-schedule'
import type { RuntimeTrack } from '~/lib/timeline-runtime-types'

const sampleRateHz = 48_000
const bpm = 120 // a beat is half a second

const fx: ExportFx = {
  masterFxInstances: [],
  masterVolume: 1,
  trackFx: { track: { instances: [], instrument: { kind: 'synth', instanceId: 'synth:track', params: createDefaultSynthParams() } } },
}

const trackWith = (midi: Partial<NonNullable<RuntimeTrack['clips'][number]['midi']>>, startSec = 0): RuntimeTrack => ({
  id: 'track',
  name: 'Lead',
  kind: 'instrument',
  volume: 1,
  clips: [{ id: 'clip', name: 'Lead', color: '#fff', startSec, duration: 2, midiOffsetBeats: 0, midi: { wave: 'sine', notes: [], ...midi } }],
})

const sine: SynthParamsUpdate = { filter: { enabled: false }, ampEnvelope: { attackSec: 0, decaySec: 0, sustain: 1, releaseSec: 0.05 }, oscillators: [{ wave: 'sine', level: 1, detuneCents: 0 }, { enabled: false }] }

const playback = (tracks: RuntimeTrack[], endSec: number, originSec = 0) => compilePortableFrameSchedule({
  revision: 1, transportEpoch: 1, sampleRateHz, bpm,
  timeOrigin: { timelineSec: originSec, frame: Math.round(originSec * sampleRateHz) },
  rangeEndSec: endSec, tracks, automationEnvelopes: [], instruments: instrumentIdentities(fx.trackFx),
  noteTrackIds: new Set(instrumentIdentities(fx.trackFx).keys()), arpeggiators: new Map(), stableNoteIds: true,
}).events

const exported = (tracks: RuntimeTrack[], startSec: number, endSec: number) => compileExportNoteEvents({ tracks, fx, bpm, sampleRateHz, startSec, endSec })

const expression = (events: readonly PortableFrameScheduleEvent[], originFrame = 0) => events.flatMap((event) => (
  event.type === 'instrument-expression' ? [{ frame: event.frame - originFrame, kind: event.expression, noteId: event.noteId, value: event.value }] : []
))

const noteIdOf = (events: readonly InstrumentScheduleEvent[], pitch: number) => {
  const note = events.find((event) => event.type === 'note-on' && event.pitch === pitch)

  if (!note || note.type !== 'note-on') throw new Error('The note is not scheduled.')

  return note.noteId
}

const render = (schedule: readonly InstrumentScheduleEvent[], update = sine) => renderInstrument(instruments.synth(update), sampleRateHz, { frames: 2 * sampleRateHz, notes: [], schedule })

const bendClip = trackWith({
  notes: [{ id: 'a', beat: 0, length: 4, pitch: 69, velocity: 1 }],
  pitchBends: [{ id: 'bend', beat: 1, value: 1 }],
})

test('export compiles the clip pitch bend as playback does, and the rendered sine bends the same 200 ct', async () => {
  const played = playback([bendClip], 2)
  const sent = exported([bendClip], 0, 2)

  expect(expression(sent)).toEqual(expression(played))
  expect(expression(sent)).toEqual([{ frame: 24_000, kind: 'pitch-bend', noteId: 0, value: 1 }])

  const [fromExport, fromPlayback] = await Promise.all([render(sent), render(played.filter((event): event is InstrumentScheduleEvent => event.type !== 'parameter-set' && event.type !== 'parameter-restore' && event.type !== 'parameter-ramp'))])
  expect(fromExport[0]).toEqual(fromPlayback[0])

  const [before, after] = [peakFrequencyHz(fromExport[0], sampleRateHz, 4_800, 16_384), peakFrequencyHz(fromExport[0], sampleRateHz, 40_000, 16_384)]
  expect(1200 * Math.log2(after / before)).toBeCloseTo(200, 0)
  expect(before).toBeCloseTo(440, 0)
})

test('an export that starts inside the bend starts bent, like playback seeked there', () => {
  const played = playback([bendClip], 2, 1)
  const sent = exported([bendClip], 1, 2)

  expect(expression(sent)).toEqual(expression(played, 48_000))
  expect(expression(sent)).toEqual([{ frame: 0, kind: 'pitch-bend', noteId: 0, value: 1 }])
})

test('a member channel bends its own note only, in export and in playback', async () => {
  const track = trackWith({
    notes: [{ id: 'low', beat: 0, length: 4, pitch: 60, velocity: 1, channel: 2 }, { id: 'high', beat: 0, length: 4, pitch: 72, velocity: 1, channel: 3 }],
    pitchBends: [{ id: 'bend', beat: 1, value: 1, channel: 2 }],
  })

  const sent = exported([track], 0, 2)
  const lowNote = noteIdOf(sent, 60)

  expect(expression(sent)).toEqual([{ frame: 24_000, kind: 'pitch-bend', noteId: lowNote, value: 1 }])
  expect(expression(sent)).toEqual(expression(playback([track], 2)))
  expect(lowNote).toBeGreaterThan(0)
})

test('an empty clip schedules no expression, so an old project plays as it did', () => {
  const plain = trackWith({ notes: [{ id: 'a', beat: 0, length: 1, pitch: 60 }] })

  expect(expression(exported([plain], 0, 2))).toEqual([])
})

test('the native offline plan carries the same expression to the core as event kinds 6 to 9', () => {
  const { plan } = compileNativeOfflineRenderPlan({
    tracks: [bendClip], fx, automationEnvelopes: [], sidechainRoutes: [], bpm, range: { mode: 'whole' }, sampleRateHz, channelCount: 2, tailFrames: 0, projectGeneration: 1,
  })

  const wire = [plan.schedule, ...(plan.scheduleWindows ?? [])].flatMap((window) => {
    const view = new DataView(window.buffer, window.byteOffset, window.byteLength)
    const windowStart = Number(view.getBigUint64(16, true))

    return Array.from({ length: view.getUint32(44, true) }, (_, index) => {
      const offset = 72 + index * 48

      return { frame: windowStart + view.getUint32(offset + 28, true), kind: view.getUint32(offset + 32, true), noteId: Number(view.getBigUint64(offset + 8, true)), value: view.getFloat32(offset + 44, true) }
    })
  }).filter((event) => event.kind >= 6)

  expect(wire).toEqual([{ frame: 24_000, kind: 6, noteId: 0, value: 1 }])
})
