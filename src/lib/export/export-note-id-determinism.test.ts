import { expect, test } from 'bun:test'
import type { ExportFx } from '@daw-browser/audio-engine/export-mixdown'
import { createDefaultSynthParams, type AutomationEnvelope } from '@daw-browser/shared'
import { compileNativeOfflineRenderPlan } from '~/lib/export/native-offline-render-plan'
import type { RuntimeTrack } from '~/lib/timeline-runtime-types'

const sampleRateHz = 48_000
const bpm = 120

const project = (trackId: string, clipId: string): RuntimeTrack[] => [{
  id: trackId,
  name: 'Lead',
  kind: 'instrument',
  volume: 1,
  clips: [{
    id: clipId,
    name: 'Lead',
    color: '#fff',
    startSec: 0,
    duration: 2,
    midiOffsetBeats: 0,
    midi: {
      wave: 'sine',
      notes: [
        { id: 'low', beat: 0, length: 2, pitch: 60, velocity: 0.8, channel: 2 },
        { id: 'high', beat: 1, length: 2, pitch: 72, velocity: 0.7, channel: 3 },
      ],
      pitchBends: [{ id: 'bend', beat: 0.5, value: 0.25, channel: 2 }],
    },
  }],
}]

const fxFor = (trackId: string): ExportFx => ({
  masterFxInstances: [],
  masterVolume: 1,
  trackFx: {
    [trackId]: {
      instances: [],
      instrument: { kind: 'synth', instanceId: `synth-${trackId}`, params: createDefaultSynthParams() },
    },
  },
})

const automationFor = (trackId: string): AutomationEnvelope[] => [{
  id: 'filter-frequency',
  projectId: 'project',
  target: { kind: 'track', trackId },
  targetKey: `track:${trackId}:synth-instrument:${trackId}:synth-${trackId}:filter.frequency`,
  parameterId: `synth-instrument:${trackId}:synth-${trackId}:filter.frequency`,
  enabled: true,
  points: [
    { id: 'start', timeSec: 0, value: 8_000, interpolation: 'hold' },
    { id: 'end', timeSec: 0.5, value: 300, interpolation: 'hold' },
  ],
  updatedAt: 1,
}]

type WireEvent = {
  frame: number
  kind: number
  noteId: bigint
  note: number
  value: number
}

const nativeEvents = (trackId: string, clipId: string): WireEvent[] => {
  const { plan } = compileNativeOfflineRenderPlan({
    tracks: project(trackId, clipId),
    fx: fxFor(trackId),
    automationEnvelopes: automationFor(trackId),
    sidechainRoutes: [],
    bpm,
    range: { mode: 'whole' },
    sampleRateHz,
    channelCount: 2,
    tailFrames: 0,
    projectGeneration: 1,
  })

  return [plan.schedule, ...(plan.scheduleWindows ?? [])].flatMap((window) => {
    const view = new DataView(window.buffer, window.byteOffset, window.byteLength)
    const windowStart = Number(view.getBigUint64(16, true))

    return Array.from({ length: view.getUint32(44, true) }, (_, index) => {
      const offset = 72 + index * 48

      return {
        frame: windowStart + view.getUint32(offset + 28, true),
        kind: view.getUint32(offset + 32, true),
        noteId: view.getBigUint64(offset + 8, true),
        note: view.getUint32(offset + 40, true),
        value: view.getFloat32(offset + 44, true),
      }
    })
  })
}

test('native offline exports use deterministic per-track note IDs', () => {
  const first = nativeEvents('track-first', 'clip-first')
  const second = nativeEvents('track-second', 'clip-second')
  const notes = first.filter((event) => event.kind === 1 || event.kind === 2)
  const expressions = first.filter((event) => event.kind >= 6 && event.kind <= 9)
  const parameters = first.filter((event) => event.kind === 5)

  expect(second).toEqual(first)
  expect(notes.filter((event) => event.kind === 1).map((event) => event.noteId)).toEqual([1n, 2n])
  expect(notes.filter((event) => event.kind === 2).map((event) => event.noteId)).toEqual([1n, 2n])
  expect(expressions).toEqual([expect.objectContaining({ kind: 6, noteId: 1n })])
  expect(parameters.length).toBeGreaterThan(0)
  expect(parameters.every((event) => event.noteId === 0n)).toBe(true)
})
