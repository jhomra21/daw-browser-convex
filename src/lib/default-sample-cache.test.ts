import { expect, test } from 'bun:test'
import { createDefaultSampleMetadataResolver } from './default-sample-cache'

const sample = {
  assetKey: 'asset:default:default/Kick.wav',
  url: 'https://samples.example/default/Kick.wav',
  name: 'Kick.wav',
}

test('lists metadata-free catalog samples and lazily caches only the requested sample metadata', async () => {
  const stored = new Map<string, { durationSec: number; sampleRate: number; channelCount: number }>()
  const downloads: string[] = []
  const catalog = [sample, { ...sample, assetKey: 'asset:default:default/Snare.wav', name: 'Snare.wav', url: 'https://samples.example/default/Snare.wav' }]

  const resolver = createDefaultSampleMetadataResolver({
    load: async (assetKey) => stored.get(assetKey) ?? null,
    save: async (assetKey, metadata) => { stored.set(assetKey, metadata) },
    download: async (url) => {
      downloads.push(url)

      return new Blob(['wav'])
    },
    inspect: async () => ({ durationSec: 1.25, sampleRate: 44_100, channelCount: 2 }),
  })

  expect(catalog.map(({ name }) => name)).toEqual(['Kick.wav', 'Snare.wav'])
  expect(downloads).toEqual([])

  const kick = await resolver.resolve(catalog[0])

  expect(kick).toEqual({ durationSec: 1.25, sampleRate: 44_100, channelCount: 2 })
  expect(downloads).toEqual([sample.url])
  expect(stored.get(sample.assetKey)).toEqual(kick)

  const reopenedResolver = createDefaultSampleMetadataResolver({
    load: async (assetKey) => stored.get(assetKey) ?? null,
    save: async (assetKey, metadata) => { stored.set(assetKey, metadata) },
    download: async (url) => {
      downloads.push(url)

      return new Blob(['wav'])
    },
    inspect: async () => ({ durationSec: 1.25, sampleRate: 44_100, channelCount: 2 }),
  })

  expect(await reopenedResolver.resolve(catalog[0])).toEqual(kick)
  expect(downloads).toEqual([sample.url])
})
