import { expect, test } from 'bun:test'
import 'fake-indexeddb/auto'
import { renderPortableMixdownChunks } from '@daw-browser/audio-engine/export-mixdown'
import { createPreparedStretchArtifactRepository } from '@daw-browser/audio-engine/prepared-stretch-store'
import type { RuntimeTrack } from '~/lib/timeline-runtime-types'
import { installPortableExportBrowserEnvironment } from '~/test-support/portable-export-browser-environment'
import { calculateAudioTimelineTrimOffsets } from '~/lib/audio-left-resize-timing'
import { browserEvidenceUrl } from '~/test-support/browser-evidence-path'

const sampleRateHz = 48_000
const bpm = 120
const seconds = 2
const artifactUrl = browserEvidenceUrl('acceptance-reports/export-adjacent-clips/export-adjacent-clips.json')

class TestAudioBuffer implements AudioBuffer {
  readonly duration: number
  readonly length: number

  constructor(private readonly channels: Float32Array<ArrayBuffer>[], readonly sampleRate: number) {
    this.length = channels[0]?.length ?? 0
    this.duration = this.length / sampleRate
  }

  get numberOfChannels() {
    return this.channels.length
  }

  copyFromChannel(destination: Float32Array, channel: number, offset = 0) {
    destination.set(this.getChannelData(channel).subarray(offset, offset + destination.length))
  }

  copyToChannel(source: Float32Array, channel: number, offset = 0) {
    this.getChannelData(channel).set(source, offset)
  }

  getChannelData(channel: number): Float32Array<ArrayBuffer> {
    const data = this.channels[channel]

    if (!data) throw new Error(`No channel ${channel}`)

    return data
  }
}

const tone = (frames: number, hz: number) => Float32Array.from({ length: frames }, (_, frame) => 0.5 * Math.sin(2 * Math.PI * hz * frame / sampleRateHz))
const stereo = (frames: number) => new TestAudioBuffer([tone(frames, 440), tone(frames, 660)], sampleRateHz)
const whole = stereo(seconds * sampleRateHz)
// A rising chirp has a different instantaneous frequency at every moment, so a misplaced read shows up as a large lag.

const chirpFrames = (frames: number) => Float32Array.from({ length: frames }, (_, frame) => 0.5 * Math.sin(2 * Math.PI * (200 * frame / sampleRateHz + 450 * (frame / sampleRateHz) ** 2)))
const chirp = new TestAudioBuffer([chirpFrames(seconds * sampleRateHz), chirpFrames(seconds * sampleRateHz)], sampleRateHz)

const audioClip = (id: string, key: string, buffer: TestAudioBuffer, startSec: number, duration: number, bufferOffsetSec: number, sourceBpm?: number): RuntimeTrack['clips'][number] => ({
  id,
  name: id,
  color: '#fff',
  startSec,
  duration,
  bufferOffsetSec,
  sourceAssetKey: key,
  sourceDurationSec: buffer.duration,
  sourceSampleRate: buffer.sampleRate,
  sourceChannelCount: buffer.numberOfChannels,
  buffer,
  audioWarp: sourceBpm === undefined ? undefined : { enabled: true, mode: 'stretch', sourceBpm },
})

const render = async (clips: RuntimeTrack['clips']) => {
  const restore = await installPortableExportBrowserEnvironment()
  const chunks: { startFrame: number; planes: Float32Array[] }[] = []

  try {
    const rendered = await renderPortableMixdownChunks({
      tracks: [{ id: 'track', name: 'track', volume: 1, clips }],
      bpm,
      range: { mode: 'custom', startSec: 0, endSec: seconds },
      sourceEndSec: seconds,
      sampleRate: sampleRateHz,
      numberOfChannels: 2,
      fx: { masterFxInstances: [], masterVolume: 1 },
      preparedStretchRepository: createPreparedStretchArtifactRepository(),
    }, (_index, startFrame, pcm) => {
      chunks.push({ startFrame, planes: pcm.planes.map((plane) => plane.slice()) })
    })

    if (!rendered) throw new Error('The portable core was not selected.')
    const left = new Float32Array(rendered.frameCount)

    for (const chunk of chunks) left.set(chunk.planes[0] ?? new Float32Array(), chunk.startFrame)
    await rendered.cleanup()

    return left.subarray(rendered.latencyFrames)
  } finally {
    restore()
  }
}

const residualDb = (a: Float32Array, b: Float32Array) => {
  let energy = 0
  let reference = 0

  for (const [index, value] of a.entries()) {
    energy += (value - (b[index] ?? 0)) ** 2
    reference += value ** 2
  }

  return energy === 0 ? -Infinity : 10 * Math.log10(energy / reference)
}

// Where the product's left trim (the split and range-delete operation) puts the second half's source read.
const splitOffsetSec = (buffer: TestAudioBuffer, sourceBpm: number | undefined) => calculateAudioTimelineTrimOffsets({
  clip: audioClip('whole', 'asset:whole', buffer, 0, seconds, 0, sourceBpm),
  bufferDurationSec: buffer.duration,
  timelineTrimSec: seconds / 2,
  projectBpm: bpm,
}).bufferOffsetSec

// Frames the second render must be shifted by to line up best with the first; WSOLA picks its own overlap alignment per render.
const bestLagFrames = (reference: Float32Array, other: Float32Array, fromSec: number, toSec: number) => {
  let best = { lag: 0, db: Infinity }

  for (let lag = -3000; lag <= 3000; lag += 4) {
    const db = residualDb(reference.subarray(fromSec * sampleRateHz, toSec * sampleRateHz), other.subarray(fromSec * sampleRateHz + lag, toSec * sampleRateHz + lag))

    if (db < best.db) best = { lag, db }
  }

  return best
}

const cases = [
  { name: 'split halves, no warp', sourceBpm: undefined, matches: true },
  { name: 'split halves, Stretch warp at the project tempo', sourceBpm: bpm, matches: true },
  // Not a null test: the second half is a separate WSOLA run, so only its source position is asserted below.
  { name: 'split halves, Stretch warp at another tempo', sourceBpm: 150, matches: false },
] as const

test('adjacent clips of one source file export like the unsplit clip', async () => {
  const report: { name: string; residualDb: number | 'identical' }[] = []

  for (const { name, sourceBpm, matches } of cases) {
    const unsplit = await render([audioClip('whole', 'asset:whole', whole, 0, seconds, 0, sourceBpm)])

    const split = await render([
      audioClip('first', 'asset:whole', whole, 0, seconds / 2, 0, sourceBpm),
      audioClip('second', 'asset:whole', whole, seconds / 2, seconds / 2, splitOffsetSec(whole, sourceBpm), sourceBpm),
    ])

    const db = residualDb(unsplit, split)

    report.push({ name, residualDb: Number.isFinite(db) ? db : 'identical' })

    if (matches) expect(db).toBeLessThan(-90)
  }

  const unsplitChirp = await render([audioClip('chirp', 'asset:chirp', chirp, 0, seconds, 0, 150)])
  const splitChirp = (bufferOffsetSec: number) => render([audioClip('first', 'asset:chirp', chirp, 0, seconds / 2, 0, 150), audioClip('second', 'asset:chirp', chirp, seconds / 2, seconds / 2, bufferOffsetSec, 150)])
  const placed = bestLagFrames(unsplitChirp, await splitChirp(splitOffsetSec(chirp, 150)), 1.1, 1.5)
  const misplaced = bestLagFrames(unsplitChirp, await splitChirp(seconds / 2), 1.1, 1.5)

  // The product trims in source seconds (0.8 s here, not the 1 s timeline position).
  expect(splitOffsetSec(chirp, 150)).toBeCloseTo(0.8, 6)
  expect(Math.abs(placed.lag)).toBeLessThanOrEqual(48)
  expect(Math.abs(misplaced.lag)).toBeGreaterThan(1000)

  const half = stereo(sampleRateHz)
  const doubled = new TestAudioBuffer(whole.getChannelData(0).length ? [Float32Array.from([...half.getChannelData(0), ...half.getChannelData(0)]), Float32Array.from([...half.getChannelData(1), ...half.getChannelData(1)])] : [], sampleRateHz)
  const unsplit = await render([audioClip('doubled', 'asset:doubled', doubled, 0, seconds, 0)])

  const copies = await render([
    audioClip('copy-a', 'asset:half', half, 0, seconds / 2, 0),
    audioClip('copy-b', 'asset:half', half, seconds / 2, seconds / 2, 0),
  ])

  const copiesDb = residualDb(unsplit, copies)

  report.push({ name: 'two copies of one file back to back, no warp', residualDb: Number.isFinite(copiesDb) ? copiesDb : 'identical' })
  expect(copiesDb).toBeLessThan(-90)
  await Bun.write(artifactUrl, `${JSON.stringify({ description: 'Adjacent clips of one source file through renderPortableMixdownChunks versus the unsplit render.', sampleRateHz, bpm, report }, null, 2)}\n`)
}, 120_000)
