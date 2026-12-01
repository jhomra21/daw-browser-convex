import { expect, test } from 'bun:test'
import 'fake-indexeddb/auto'
import { createHash } from 'node:crypto'
import { renderPortableMixdownChunks, type ExportFx } from '@daw-browser/audio-engine/export-mixdown'
import { createPreparedStretchArtifactRepository } from '@daw-browser/audio-engine/prepared-stretch-store'
import { createDefaultArpeggiatorParams, createDefaultSynthParams } from '@daw-browser/shared'
import { compileExportNoteEvents } from '~/lib/export/export-note-events'
import type { RuntimeTrack } from '~/lib/timeline-runtime-types'
import { installPortableExportBrowserEnvironment } from '~/test-support/portable-export-browser-environment'
import { browserEvidenceUrl } from '~/test-support/browser-evidence-path'

const sampleRateHz = 48_000
const bpm = 120
const blockFrames = 1024
const artifactUrl = browserEvidenceUrl('acceptance-reports/instruments-research-2026-11-27/arp-export/arp-export.json')

const synth = createDefaultSynthParams()

// A flat, short-release voice, so every arp step starts from silence and its onset can be read off the render.
const fx = (arpEnabled: boolean): ExportFx => ({
  masterFxInstances: [],
  masterVolume: 1,
  trackFx: {
    lead: {
      instances: [],
      arp: { ...createDefaultArpeggiatorParams(), enabled: arpEnabled, pattern: 'up', rate: '1/16', gate: 0.5 },
      instrument: {
        kind: 'synth',
        instanceId: 'synth:lead',
        params: {
          ...synth,
          ampEnvelope: { attackSec: 0.001, decaySec: 0.01, sustain: 1, releaseSec: 0.001 },
          filter: { ...synth.filter, enabled: false },
        },
      },
    },
  },
})

// Moved off the grid origin (0.6 s is beat 1.2) and trimmed by a MIDI offset; the chord holds three notes.
const tracks: RuntimeTrack[] = [{
  id: 'lead',
  name: 'Lead',
  kind: 'instrument',
  volume: 1,
  clips: [{
    id: 'clip-lead',
    name: 'Lead',
    color: '#fff',
    startSec: 0.6,
    duration: 2,
    midiOffsetBeats: 0.25,
    midi: {
      wave: 'sine',
      notes: [
        { id: 'c', beat: 0, length: 4, pitch: 60, velocity: 1 },
        { id: 'e', beat: 0, length: 4, pitch: 64, velocity: 1 },
        { id: 'g', beat: 0, length: 4, pitch: 67, velocity: 1 },
      ],
    },
  }],
}]

const renderExport = async (arpEnabled: boolean) => {
  const exportFx = fx(arpEnabled)
  const startSec = 0
  const endSec = 3
  const instrumentNotes = compileExportNoteEvents({ tracks, fx: exportFx, bpm, sampleRateHz, startSec, endSec })
  const chunks: { startFrame: number; left: Float32Array }[] = []

  const rendered = await renderPortableMixdownChunks({
    tracks,
    bpm,
    range: { mode: 'custom', startSec, endSec },
    sourceEndSec: endSec,
    sampleRate: sampleRateHz,
    numberOfChannels: 2,
    fx: exportFx,
    instrumentNotes,
    preparedStretchRepository: createPreparedStretchArtifactRepository(),
  }, (_index, startFrame, pcm) => {
    chunks.push({ startFrame, left: pcm.planes[0] ?? new Float32Array() })
  })

  if (!rendered) throw new Error('The portable export entry did not select the portable core.')
  const samples = new Float32Array(rendered.frameCount)

  for (const chunk of chunks) samples.set(chunk.left, chunk.startFrame)
  await rendered.cleanup()

  // The export job drops the graph latency pre-roll so the file starts on the range start.
  return { left: samples.subarray(rendered.latencyFrames), noteOns: instrumentNotes.filter((note) => note.type === 'note-on') }
}

// An onset is the first frame above a quarter of the render's peak after at least a 2 ms silence.
const onsets = (samples: Float32Array) => {
  const peak = samples.reduce((max, value) => Math.max(max, Math.abs(value)), 0)
  const quiet = Math.round(0.002 * sampleRateHz)
  const found: number[] = []
  let silent = quiet

  for (const [frame, value] of samples.entries()) {
    if (Math.abs(value) > peak * 0.25) {
      if (silent >= quiet) found.push(frame)
      silent = 0
    } else if (Math.abs(value) < peak * 0.02) {
      silent += 1
    }
  }

  return found
}

test('an arpeggiated track exported through the portable export entry renders at the playback step times', async () => {
  const restoreBrowserEnvironment = await installPortableExportBrowserEnvironment()
  const arped = await renderExport(true).finally(restoreBrowserEnvironment)
  const expected = arped.noteOns.map((note) => note.frame)
  const detected = onsets(arped.left)

  // 1/16 steps are 0.25 beat = 0.125 s = 6000 frames apart, on the song rate grid.
  expect(expected.length).toBeGreaterThan(10)
  expect(expected.every((frame, index) => index === 0 || frame - (expected[index - 1] ?? 0) === 6000)).toBe(true)
  expect(detected).toHaveLength(expected.length)

  const errorFrames = detected.map((frame, index) => frame - (expected[index] ?? 0))
  const maxErrorFrames = Math.max(...errorFrames.map(Math.abs))

  expect(maxErrorFrames).toBeLessThan(blockFrames)
  // Without the arp the held chord is three simultaneous notes, so the steps above came from the arp alone.
  expect(compileExportNoteEvents({ tracks, fx: fx(false), bpm, sampleRateHz, startSec: 0, endSec: 3 }).filter((note) => note.type === 'note-on')).toHaveLength(3)

  await Bun.write(artifactUrl, `${JSON.stringify({
    description: 'An arpeggiated synth clip exported through renderPortableMixdownChunks (the shipped export Worker and Wasm core): the rendered onsets against the playback step frames.',
    sampleRateHz,
    bpm,
    blockFrames,
    pattern: 'up, 1/16, gate 0.5, three-note chord, clip at 0.6 s with a 0.25 beat MIDI offset',
    expectedStepFrames: expected,
    renderedOnsetFrames: detected,
    errorFrames,
    maxErrorFrames,
    notePitches: arped.noteOns.map((note) => note.pitch),
    renderSha256: createHash('sha256').update(Buffer.from(arped.left.buffer, arped.left.byteOffset, arped.left.byteLength)).digest('hex'),
  }, null, 2)}\n`)
}, 120_000)
