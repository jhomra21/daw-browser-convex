import 'fake-indexeddb/auto'
import { expect, spyOn, test } from 'bun:test'
import { audioCoreContractVersion, type AudioAssetRef } from '../../audio-core-contract/src/index'
import type { AudioPcmSourceDescriptor } from '@daw-browser/shared'
import type { Clip, Track } from '@daw-browser/timeline-core/types'
import { createAudioStretchCache } from './audio-stretch-cache'
import { prepareNativeStretchArtifacts } from './native-stretch-preparation'
import { projectPortableClipEvents } from './portable-clip-projector'
import { createPreparedStretchArtifactSessionRepository } from './prepared-stretch-store'
import { preparedStretchTestLockManager } from '../test-support/prepared-stretch-test-lock-manager'

const sampleRate = 48_000

const source: AudioPcmSourceDescriptor = {
  identity: 'native-stretch-source',
  contentHash: 'b'.repeat(64),
  contentHashVerified: true,
  persistable: true,
  durationSec: 1,
  frameCount: sampleRate,
  sampleRate,
  channelCount: 1,
  readPages: async function* () {
    for (let startFrame = 0; startFrame < sampleRate; startFrame += 4096) {
      const frameCount = Math.min(4096, sampleRate - startFrame)
      yield { startFrame, frameCount, sampleRate, channelCount: 1, planes: [new Float32Array(frameCount)] }
    }
  },
}

const asset: AudioAssetRef = { version: audioCoreContractVersion, assetId: 'asset:source', frameCount: sampleRate, sampleRateHz: sampleRate, channelCount: 1 }

const stretchClip = (id: string, startSec: number): Clip<AudioBuffer> => ({
  id,
  name: id,
  color: '#fff',
  startSec,
  duration: 1,
  sourceAssetKey: 'source',
  sourceDurationSec: 1,
  sourceSampleRate: sampleRate,
  sourceChannelCount: 1,
  audioWarp: { enabled: true, mode: 'stretch', sourceBpm: 100 },
})

const track: Track<AudioBuffer> = { id: 'track', name: 'track', volume: 1, clips: [stretchClip('good', 0), stretchClip('bad', 4)] }

const prepare = (options: { failClip?: string; signal?: AbortSignal }) => {
  const repository = createPreparedStretchArtifactSessionRepository({ lockManager: preparedStretchTestLockManager })

  const cache = createAudioStretchCache({
    createBuffer: (channels, frames, rate) => new AudioBuffer({ numberOfChannels: channels, length: frames, sampleRate: rate }),
    artifactRepository: repository,
    resolveSource: async () => source,
  })

  return prepareNativeStretchArtifacts({
    tracks: [track],
    projectBpm: 120,
    projectGeneration: 1,
    cache: {
      ...cache,
      renderArtifactNow: async (clip, bpm, signal) => {
        if (clip.id === options.failClip) throw new Error('render failed')

        return cache.renderArtifactNow(clip, bpm, signal)
      },
    },
    repository,
    signal: options.signal,
  })
}

// The failed clip plays as Re-Pitch from its source asset, so the project plays and nothing is reported unplayable.
test('a Stretch clip whose render fails is projected as Re-Pitch and the others stay Stretch', async () => {
  const info = spyOn(console, 'info').mockImplementation(() => undefined)
  const preparation = await prepare({ failClip: 'bad' })
  info.mockRestore()

  if (!preparation.supported) throw new Error('A failed render must not fail the preparation.')

  try {
    expect(preparation.assets.map(({ clipId }) => clipId)).toEqual(['good'])

    const projection = projectPortableClipEvents({
      tracks: [track],
      assets: new Map([['source', asset]]),
      preparedStretchAssets: new Map(preparation.assets.map((prepared) => [prepared.clipId, prepared])),
      projectGeneration: 1,
      bpm: 120,
      sampleRateHz: sampleRate,
      rangeStartSec: 0,
      rangeEndSec: 10,
      epoch: 1,
      firstSequence: 1,
    })

    if (!projection.supported) throw new Error(projection.reasons.join(' '))

    expect(projection.unplayable).toBeUndefined()

    expect(projection.events.map(({ assetId, playbackRate }) => ({ assetId, playbackRate }))).toEqual([
      { assetId: preparation.assets[0]?.asset.assetId, playbackRate: undefined },
      { assetId: 'asset:source', playbackRate: 1.2 },
    ])
  } finally { await preparation.dispose() }
})

test('an abort during preparation cancels it instead of leaving the clip as Re-Pitch', async () => {
  const controller = new AbortController()
  controller.abort()

  await expect(prepare({ signal: controller.signal })).rejects.toThrow()
})
