import { expect, test } from 'bun:test'
import 'fake-indexeddb/auto'
import { createHash } from 'node:crypto'
import { renderPortableMixdownChunks, type ExportFx } from '@daw-browser/audio-engine/export-mixdown'
import { createPreparedStretchArtifactRepository } from '@daw-browser/audio-engine/prepared-stretch-store'
import {
  createDefaultDrumRackParams,
  createDefaultSamplerParams,
  type DrumRackPadSample,
  type SamplerZone,
} from '@daw-browser/shared'
import { compileExportNoteEvents } from '~/lib/export/export-note-events'
import type { RuntimeTrack } from '~/lib/timeline-runtime-types'
import { installPortableExportBrowserEnvironment } from '~/test-support/portable-export-browser-environment'
import { browserEvidenceUrl } from '~/test-support/browser-evidence-path'

const sampleRateHz = 48_000
const bpm = 120
const blockFrames = 1024
const endSec = 4
const artifactUrl = browserEvidenceUrl('acceptance-reports/instruments-research-2026-11-27/sampled-export/sampled-export.json')

class TestAudioBuffer implements AudioBuffer {
  readonly duration: number
  readonly length: number
  readonly numberOfChannels = 1

  constructor(private readonly channel: Float32Array<ArrayBuffer>, readonly sampleRate: number) {
    this.length = channel.length
    this.duration = channel.length / sampleRate
  }

  copyFromChannel(destination: Float32Array, _channel: number, offset = 0) {
    destination.set(this.channel.subarray(offset, offset + destination.length))
  }

  copyToChannel(source: Float32Array, _channel: number, offset = 0) {
    this.channel.set(source, offset)
  }

  getChannelData(): Float32Array<ArrayBuffer> {
    return this.channel
  }
}

// A decaying sine burst at a known frequency, generated in memory.
const burst = (frequencyHz: number) => new TestAudioBuffer(
  Float32Array.from({ length: 24_000 }, (_, frame) => 0.8 * Math.sin(2 * Math.PI * frequencyHz * frame / sampleRateHz) * Math.exp(-frame / sampleRateHz / 0.2)),
  sampleRateHz,
)

const sampleOf = (assetKey: string, buffer: TestAudioBuffer): DrumRackPadSample => ({
  assetKey,
  url: `https://samples.example/${assetKey}.wav`,
  sourceKind: 'url',
  source: { durationSec: buffer.duration, sampleRate: buffer.sampleRate, channelCount: 1 },
})

const rootHz = 440
const rootBuffer = burst(rootHz)
const rootSample = sampleOf('sampler-root', rootBuffer)
const kickBuffer = burst(rootHz)
const snareBuffer = burst(660)

const zone: SamplerZone = {
  id: 'zone-root',
  sample: rootSample,
  keyLow: 0,
  keyHigh: 127,
  velocityLow: 1,
  velocityHigh: 127,
  rootNote: 60,
  tuneCents: 0,
  gain: 1,
  pan: 0,
  roundRobinGroup: 0,
  roundRobinIndex: 0,
  playbackMode: 'one-shot',
  startSec: 0,
  crossfadeSec: 0,
  chokeGroup: 0, envelopeMode: 'gate' as const,
}

const samplerParams = (zones: readonly SamplerZone[]) => {
  const defaults = createDefaultSamplerParams()

  return {
    ...defaults,
    zones,
    ampEnvelope: { attackSec: 0.001, decaySec: 0.01, sustain: 1, releaseSec: 0.01, amount: 1 },
  }
}

const drumParams = (withSamples: boolean) => {
  const defaults = createDefaultDrumRackParams()

  return {
    ...defaults,
    pads: defaults.pads.map((pad) => {
      if (!withSamples) return pad

      if (pad.note === 36) return { ...pad, sample: sampleOf('drum-kick', kickBuffer) }

      if (pad.note === 38) return { ...pad, sample: sampleOf('drum-snare', snareBuffer) }

      return pad
    }),
  }
}

const noteTrack = (kind: 'sampler' | 'drum-rack', notes: { beat: number; pitch: number }[]): RuntimeTrack => ({
  id: kind,
  name: kind,
  kind: 'instrument',
  volume: 1,
  clips: [{
    id: `clip-${kind}`,
    name: kind,
    color: '#fff',
    // Off the grid origin: 0.5 s is beat 1, so the first note below at beat 0 of the clip lands at 0.5 s.
    startSec: 0.5,
    // Beat 6 of the clip is 3 s in: a clip shorter than that would clip the last note away.
    duration: 4,
    midi: { wave: 'sine', notes: notes.map((note, index) => ({ id: `n${index}`, beat: note.beat, length: 1, pitch: note.pitch, velocity: 1 })) },
  }],
})

type TrackFx = NonNullable<ExportFx['trackFx']>[string]

const renderTrack = async (track: RuntimeTrack, trackFx: Omit<TrackFx, 'instances'>) => {
  const fx: ExportFx = { masterFxInstances: [], masterVolume: 1, trackFx: { [track.id]: { instances: [], ...trackFx } } }
  const instrumentNotes = compileExportNoteEvents({ tracks: [track], fx, bpm, sampleRateHz, startSec: 0, endSec })
  const chunks: { startFrame: number; left: Float32Array }[] = []

  const rendered = await renderPortableMixdownChunks({
    tracks: [track],
    bpm,
    range: { mode: 'custom', startSec: 0, endSec },
    sourceEndSec: endSec,
    sampleRate: sampleRateHz,
    numberOfChannels: 2,
    fx,
    instrumentNotes,
    preparedStretchRepository: createPreparedStretchArtifactRepository(),
  }, (_index, startFrame, pcm) => {
    chunks.push({ startFrame, left: pcm.planes[0] ?? new Float32Array() })
  })

  // The browser export falls back to the legacy engine when the portable core is not selected.
  if (!rendered) return undefined
  const samples = new Float32Array(rendered.frameCount)

  for (const chunk of chunks) samples.set(chunk.left, chunk.startFrame)
  await rendered.cleanup()

  // The export job drops the graph latency pre-roll so the file starts on the range start.
  return {
    left: samples.subarray(rendered.latencyFrames),
    latencyFrames: rendered.latencyFrames,
    noteFrames: instrumentNotes.filter((note) => note.type === 'note-on').map((note) => note.frame),
  }
}

const renderWithBrowserEnvironment = async (track: RuntimeTrack, trackFx: Omit<TrackFx, 'instances'>) => {
  const restore = await installPortableExportBrowserEnvironment()

  return renderTrack(track, trackFx).finally(restore)
}

const peakOf = (samples: Float32Array) => samples.reduce((max, value) => Math.max(max, Math.abs(value)), 0)

// An onset is the first frame above 0.05 after at least a 2 ms silence.
const onsets = (samples: Float32Array) => {
  const quiet = Math.round(0.002 * sampleRateHz)
  const found: number[] = []
  let silent = quiet

  for (const [frame, value] of samples.entries()) {
    if (Math.abs(value) > 0.05) {
      if (silent >= quiet) found.push(frame)
      silent = 0
    } else if (Math.abs(value) < 0.005) {
      silent += 1
    }
  }

  return found
}

// Frequency from interpolated rising zero crossings, 20 ms to 120 ms after the onset.
const frequencyAfter = (samples: Float32Array, onset: number) => {
  const crossings: number[] = []

  for (let frame = onset + Math.round(0.02 * sampleRateHz); frame < onset + Math.round(0.12 * sampleRateHz); frame += 1) {
    const before = samples[frame] ?? 0
    const after = samples[frame + 1] ?? 0

    if (before < 0 && after >= 0) crossings.push(frame + -before / (after - before))
  }

  const first = crossings[0] ?? 0
  const last = crossings[crossings.length - 1] ?? 0

  return (crossings.length - 1) * sampleRateHz / (last - first)
}

const errorFrames = (detected: readonly number[], expected: readonly number[]) => detected.map((frame, index) => frame - (expected[index] ?? 0))

const windowPeak = (samples: Float32Array, startFrame: number, lengthFrames: number) => peakOf(samples.subarray(startFrame, startFrame + lengthFrames))

test('sampler and drum rack tracks exported through the portable export entry sound at their note times and stay silent otherwise', async () => {
  const samplerNotes = [{ beat: 0, pitch: 60 }, { beat: 2, pitch: 72 }]
  const drumNotes = [{ beat: 0, pitch: 36 }, { beat: 2, pitch: 38 }, { beat: 4, pitch: 37 }, { beat: 6, pitch: 60 }]
  const samplerFx = { instrument: { kind: 'sampler', instanceId: 'sampler:1', params: samplerParams([zone]) }, samplerBuffers: new Map([[zone.id, { buffer: rootBuffer, sourceStartFrame: 0 }]]) } as const

  const drumFx = {
    instrument: { kind: 'drum-rack', instanceId: 'drums:1', params: drumParams(true) },
    drumRackBuffers: new Map([['pad-36', { buffer: kickBuffer, sourceStartFrame: 0 }], ['pad-38', { buffer: snareBuffer, sourceStartFrame: 0 }]]),
  } as const

  const sampler = await renderWithBrowserEnvironment(noteTrack('sampler', samplerNotes), samplerFx)
  const drums = await renderWithBrowserEnvironment(noteTrack('drum-rack', drumNotes), drumFx)

  if (!sampler || !drums) throw new Error('The portable export entry did not select the portable core for a sampled instrument.')

  // Sampler: two notes, an octave apart, each starting at its note frame at the right pitch.
  const samplerOnsets = onsets(sampler.left)
  const samplerHz = samplerOnsets.map((onset) => frequencyAfter(sampler.left, onset))

  expect(sampler.noteFrames).toEqual([24_000, 72_000])
  expect(samplerOnsets).toHaveLength(2)
  expect(Math.max(...errorFrames(samplerOnsets, sampler.noteFrames).map(Math.abs))).toBeLessThan(blockFrames)
  expect(samplerHz[0]).toBeCloseTo(rootHz, -1)
  expect(samplerHz[1] ?? 0).toBeGreaterThan(rootHz * 2 * 0.99)
  expect(samplerHz[1] ?? 0).toBeLessThan(rootHz * 2 * 1.01)
  expect(Math.abs((samplerHz[0] ?? 0) - rootHz)).toBeLessThan(rootHz * 0.01)

  // Drum rack: the two sampled pads sound their own sample at their note frames, unpitched; a pad without a sample and a note without a pad are silent.
  const drumOnsets = onsets(drums.left)
  const drumHz = drumOnsets.map((onset) => frequencyAfter(drums.left, onset))
  const [kickFrame = 0, snareFrame = 0, emptyPadFrame = 0, noPadFrame = 0] = drums.noteFrames

  expect(drums.noteFrames).toHaveLength(4)
  expect(drumOnsets).toHaveLength(2)
  expect(Math.max(...errorFrames(drumOnsets, [kickFrame, snareFrame]).map(Math.abs))).toBeLessThan(blockFrames)
  expect(Math.abs((drumHz[0] ?? 0) - rootHz)).toBeLessThan(rootHz * 0.01)
  expect(Math.abs((drumHz[1] ?? 0) - 660)).toBeLessThan(660 * 0.01)
  expect(windowPeak(drums.left, emptyPadFrame, 24_000)).toBeLessThan(1e-4)
  expect(windowPeak(drums.left, noPadFrame, 24_000)).toBeLessThan(1e-4)

  // Silence: no notes in the clip, and instruments with no sample, still render through the portable core.
  const noNotes = await renderWithBrowserEnvironment(noteTrack('sampler', []), samplerFx)
  const emptySampler = await renderWithBrowserEnvironment(noteTrack('sampler', samplerNotes), { instrument: { kind: 'sampler', instanceId: 'sampler:2', params: samplerParams([]) } })
  const emptyDrums = await renderWithBrowserEnvironment(noteTrack('drum-rack', drumNotes), { instrument: { kind: 'drum-rack', instanceId: 'drums:2', params: drumParams(false) } })

  expect(noNotes && peakOf(noNotes.left)).toBe(0)
  expect(emptySampler && peakOf(emptySampler.left)).toBe(0)
  expect(emptyDrums && peakOf(emptyDrums.left)).toBe(0)
  expect(noNotes?.noteFrames).toEqual([])
  expect(emptySampler?.noteFrames).toEqual(sampler.noteFrames)

  // A sample whose decoded buffer never reached the export does not render silence: the portable core is declined, so the legacy engine renders it.
  // The export snapshot reads only the buffers, so a sample flagged unavailable without a buffer is declined the same way.
  const cacheMiss = await renderWithBrowserEnvironment(noteTrack('sampler', samplerNotes), { instrument: samplerFx.instrument })

  const unavailable = await renderWithBrowserEnvironment(noteTrack('sampler', samplerNotes), {
    instrument: samplerFx.instrument,
    unavailableSampleAssetKeys: [rootSample.assetKey],
  })

  expect(cacheMiss).toBeUndefined()
  expect(unavailable).toBeUndefined()

  await Bun.write(artifactUrl, `${JSON.stringify({
    description: 'Sampler and Drum Rack clips exported through renderPortableMixdownChunks (the shipped export Worker and Wasm core): rendered onsets and pitches against the note frames.',
    sampleRateHz,
    bpm,
    blockFrames,
    sample: 'in-memory 0.5 s sine burst, exp(-t/0.2) decay, mono 48 kHz',
    latencyFrames: sampler.latencyFrames,
    sampler: {
      rootNote: 60,
      rootHz,
      notePitches: samplerNotes.map((note) => note.pitch),
      expectedFrames: sampler.noteFrames,
      renderedOnsetFrames: samplerOnsets,
      errorFrames: errorFrames(samplerOnsets, sampler.noteFrames),
      measuredHz: samplerHz,
      measuredRatio: (samplerHz[1] ?? 0) / (samplerHz[0] ?? 1),
      renderSha256: createHash('sha256').update(Buffer.from(sampler.left.buffer, sampler.left.byteOffset, sampler.left.byteLength)).digest('hex'),
    },
    drumRack: {
      notePitches: drumNotes.map((note) => note.pitch),
      expectedFrames: drums.noteFrames,
      renderedOnsetFrames: drumOnsets,
      errorFrames: errorFrames(drumOnsets, [kickFrame, snareFrame]),
      measuredHz: drumHz,
      expectedHz: [rootHz, 660],
      peakInEmptyPadWindow: windowPeak(drums.left, emptyPadFrame, 24_000),
      peakInNoPadWindow: windowPeak(drums.left, noPadFrame, 24_000),
      renderSha256: createHash('sha256').update(Buffer.from(drums.left.buffer, drums.left.byteOffset, drums.left.byteLength)).digest('hex'),
    },
    silence: {
      noNotesPeak: noNotes ? peakOf(noNotes.left) : null,
      emptySamplerPeak: emptySampler ? peakOf(emptySampler.left) : null,
      emptyDrumRackPeak: emptyDrums ? peakOf(emptyDrums.left) : null,
      missingBufferSelectsPortableCore: cacheMiss !== undefined,
      unavailableSampleSelectsPortableCore: unavailable !== undefined,
    },
  }, null, 2)}\n`)
}, 120_000)

// Instruments Phase 2 step 2c, through the shipped export entry (the product compiler and the Wasm core): a rack with a distinct pad on
// each of the 128 notes answers a clip note outside C1 to D#2 with its own pad.
test('a 128-pad drum rack exported through the portable export entry plays the pad of every clip note, including those outside C1 to D#2', async () => {
  const padHz = (note: number) => 200 + 10 * note
  const buffers = Array.from({ length: 128 }, (_, note) => burst(padHz(note)))
  const defaults = createDefaultDrumRackParams()
  const pitches = [0, 20, 52, 100, 127]

  const fx = {
    instrument: { kind: 'drum-rack', instanceId: 'drums:128', params: { ...defaults, pads: defaults.pads.map((pad) => ({ ...pad, sample: sampleOf(`pad-${pad.note}`, buffers[pad.note] ?? rootBuffer) })) } },
    drumRackBuffers: new Map(buffers.map((buffer, note) => [`pad-${note}`, { buffer, sourceStartFrame: 0 }])),
  } as const

  const render = await renderWithBrowserEnvironment(noteTrack('drum-rack', pitches.map((pitch, index) => ({ beat: 1.5 * index, pitch }))), fx)

  if (!render) throw new Error('The portable export entry did not select the portable core for a 128-pad drum rack.')

  const found = onsets(render.left)

  expect(found).toHaveLength(pitches.length)
  expect(Math.max(...errorFrames(found, render.noteFrames).map(Math.abs))).toBeLessThan(blockFrames)
  pitches.forEach((pitch, index) => {
    expect(Math.abs(frequencyAfter(render.left, found[index] ?? 0) - padHz(pitch))).toBeLessThan(padHz(pitch) * 0.01)
  })
}, 120_000)
