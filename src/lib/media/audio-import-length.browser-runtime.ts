import { decodeAudioData } from '../../../packages/audio-engine/src/audio-runtime'
import { createAudioPcmSourceDescriptor, inspectAudioSourceMetadata } from '@daw-browser/audio-engine/media-pages'
import { compileLivePlaybackSnapshot } from '~/lib/live-playback-snapshot'
import { readAudioFileMetadata } from '~/lib/media/audio-file-metadata'
import mp3Cbr from './fixtures/mp3-cbr-44k.mp3?inline'
import mp3Vbr from './fixtures/mp3-vbr-48k.mp3?inline'
import mp3NoXing from './fixtures/mp3-no-xing.mp3?inline'
import flac from './fixtures/flac-44k.flac?inline'
import vorbis from './fixtures/ogg-vorbis-44k.ogg?inline'
import opus from './fixtures/ogg-opus-48k.ogg?inline'

// Each fixture is one second of silence with a short click at 0.5 s (see fixtures/README.md).
const fixtures = { mp3Cbr, mp3Vbr, mp3NoXing, flac, vorbis, opus }
const clickToleranceFrames = 3

const peakFrame = (plane: Float32Array, startFrame = 0) => {
  let best = 0
  let frame = -1

  plane.forEach((value, index) => {
    if (Math.abs(value) > best) {
      best = Math.abs(value)
      frame = startFrame + index
    }
  })

  return { best, frame }
}

// Reads the whole source the way the engine does: through a descriptor that holds the stored frame count.
const decodeByPages = async (file: File, source: { durationSec: number; sampleRate: number; channelCount: number }) => {
  let frames = 0
  let click = { best: 0, frame: -1 }

  const descriptor = createAudioPcmSourceDescriptor({
    identity: file.name,
    durationSec: source.durationSec,
    frameCount: Math.round(source.durationSec * source.sampleRate),
    sampleRate: source.sampleRate,
    channelCount: source.channelCount,
    source: file,
  })

  for await (const page of descriptor.readPages()) {
    const peak = peakFrame(page.planes[0], page.startFrame)

    if (peak.best > click.best) click = peak
    frames += page.frameCount
  }

  return { frames, clickFrame: click.frame }
}

const run = async () => {
  const results: Record<string, boolean> = {}
  const data: Record<string, { metadataFrames: number; encodedFrames: number | null; bufferFrames: number; pagesFrames: number; bufferClick: number; pagesClick: number; reasons: readonly string[] }> = {}

  for (const [name, url] of Object.entries(fixtures)) {
    const bytes = await (await fetch(url)).arrayBuffer()
    const file = new File([bytes], name)
    const source = await readAudioFileMetadata(file)
    const encoded = await inspectAudioSourceMetadata(file)
    const buffer = await decodeAudioData(null, bytes.slice(0), source.sampleRate)
    const pages = await decodeByPages(file, source)
    const bufferClick = peakFrame(buffer.getChannelData(0)).frame

    const compiled = compileLivePlaybackSnapshot({
      revision: 1,
      bpm: 120,
      transport: { state: 'paused', playheadSec: 0, loopEnabled: false, loopStartSec: 0, loopEndSec: 0 },
      tracks: [{
        id: 'track',
        name: 'Audio',
        volume: 1,
        clips: [{
          id: 'clip',
          name: name,
          color: '#fff',
          startSec: 0,
          duration: source.durationSec,
          sourceAssetKey: 'asset:import',
          sourceDurationSec: source.durationSec,
          sourceSampleRate: source.sampleRate,
          sourceChannelCount: source.channelCount,
          buffer,
        }],
      }],
      renderState: { fx: { masterVolume: 1, masterFxInstances: [], trackFx: {} }, automationEnvelopes: [] },
      sidechainRoutes: [],
    })

    data[name] = {
      metadataFrames: Math.round(source.durationSec * source.sampleRate),
      encodedFrames: encoded.durationSec === undefined ? null : Math.round(encoded.durationSec * encoded.sampleRate),
      bufferFrames: buffer.length,
      pagesFrames: pages.frames,
      bufferClick,
      pagesClick: pages.clickFrame,
      reasons: compiled.supported ? [] : compiled.reasons,
    }

    results[`${name}: playback snapshot accepts the imported clip`] = compiled.supported
    results[`${name}: imported length equals the decoded buffer`] = Math.round(source.durationSec * source.sampleRate) === buffer.length
    results[`${name}: inspected length equals the decoded buffer`] = encoded.durationSec === undefined
      || Math.round(encoded.durationSec * encoded.sampleRate) === buffer.length
    results[`${name}: page decode covers the same frames as the decoded buffer`] = pages.frames === buffer.length
    results[`${name}: page decode puts the click where the decoded buffer does`] = Math.abs(pages.clickFrame - bufferClick) <= clickToleranceFrames

    // Without a LAME tag nothing says how much decoder delay to drop, so that file keeps it in every decoder.
    if (name !== 'mp3NoXing') results[`${name}: click sits at half a second`] = Math.abs(bufferClick - source.sampleRate / 2) <= clickToleranceFrames
  }

  Object.assign(window, { __browserFixtureResults: results, __browserFixtureData: data })
}

run().catch((error) => { Object.assign(window, { __browserFixtureError: String(error?.stack ?? error) }) })
