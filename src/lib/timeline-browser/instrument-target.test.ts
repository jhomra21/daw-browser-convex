import { expect, test } from 'bun:test'
import type { Track } from '@daw-browser/timeline-core/types'

import type { BrowserDragPayload } from './browser-drag-types'
import { BUILTIN_INSTRUMENT_PRESETS } from '~/lib/instrument-presets'
import { INSTRUMENT_NEEDS_MIDI_TRACK_MESSAGE, instrumentDropRejection, instrumentInsertTarget } from './instrument-target'

const track = (id: string, kind: Track['kind']): Track => ({ id, name: id, volume: 1, clips: [], kind })

const tracks = [track('audio-1', 'audio'), track('midi-1', 'instrument')]

const instrument: BrowserDragPayload = { kind: 'midi-instrument', instrument: 'drum-rack', label: 'Drum Rack' }
const effect: BrowserDragPayload = { kind: 'audio-effect', effect: 'reverb', label: 'Reverb' }

test('double-clicking an instrument with an audio track selected creates a MIDI track', () => {
  expect(instrumentInsertTarget('audio-1', tracks)).toEqual({ kind: 'new-track' })
})

test('double-clicking an instrument with Master selected creates a MIDI track', () => {
  expect(instrumentInsertTarget('master', tracks)).toEqual({ kind: 'new-track' })
})

test('double-clicking an instrument with a MIDI track selected uses that track', () => {
  expect(instrumentInsertTarget('midi-1', tracks)).toEqual({ kind: 'track', trackId: 'midi-1', laneIndex: 1 })
})

test('a selected track that no longer exists adds nothing', () => {
  expect(instrumentInsertTarget('gone', tracks)).toEqual({ kind: 'none' })
})

test('dropping an instrument on an audio track says it needs a MIDI track', () => {
  expect(instrumentDropRejection(instrument, { kind: 'track', trackId: 'audio-1', laneIndex: 0 }, tracks)).toBe(INSTRUMENT_NEEDS_MIDI_TRACK_MESSAGE)
  expect(instrumentDropRejection({ kind: 'instrument-preset', preset: BUILTIN_INSTRUMENT_PRESETS[0], label: 'P' }, { kind: 'track', trackId: 'audio-1', laneIndex: 0 }, tracks)).toBe(INSTRUMENT_NEEDS_MIDI_TRACK_MESSAGE)
})

test('other rejected drops stay quiet', () => {
  expect(instrumentDropRejection(instrument, { kind: 'track', trackId: 'midi-1', laneIndex: 1 }, tracks)).toBeUndefined()
  expect(instrumentDropRejection(instrument, { kind: 'none' }, tracks)).toBeUndefined()
  expect(instrumentDropRejection(effect, { kind: 'track', trackId: 'audio-1', laneIndex: 0 }, tracks)).toBeUndefined()
})
