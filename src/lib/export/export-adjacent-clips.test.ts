import { expect, test } from 'bun:test'
import 'fake-indexeddb/auto'
import { renderPortableMixdownChunks } from '@daw-browser/audio-engine/export-mixdown'
import { createPreparedStretchArtifactRepository } from '@daw-browser/audio-engine/prepared-stretch-store'
import type { RuntimeTrack } from '~/lib/timeline-runtime-types'
import { installPortableExportBrowserEnvironment } from '~/test-support/portable-export-browser-environment'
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

const cases = [
  { name: 'split halves, no warp', sourceBpm: undefined, matches: true },
  { name: 'split halves, Stretch warp at the project tempo', sourceBpm: bpm, matches: true },
  // Only completion is asserted: a Stretch render of the second half is not required to equal the unsplit render.
  { name: 'split halves, Stretch warp at another tempo', sourceBpm: 150, matches: false },
] as const

test('adjacent clips of one source file export like the unsplit clip', async () => {
  const report: { name: string; residualDb: number | 'identical' }[] = []

  for (const { name, sourceBpm, matches } of cases) {
    const unsplit = await render([audioClip('whole', 'asset:whole', whole, 0, seconds, 0, sourceBpm)])

    const split = await render([
      audioClip('first', 'asset:whole', whole, 0, seconds / 2, 0, sourceBpm),
      audioClip('second', 'asset:whole', whole, seconds / 2, seconds / 2, seconds / 2, sourceBpm),
    ])

    const db = residualDb(unsplit, split)

    report.push({ name, residualDb: Number.isFinite(db) ? db : 'identical' })

    if (matches) expect(db).toBeLessThan(-90)
  }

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
