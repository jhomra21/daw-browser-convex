import 'fake-indexeddb/auto'
import { expect, test } from 'bun:test'
import type { Clip } from '@daw-browser/timeline-core/types'
import { createPreparedStretchArtifactRepository } from './prepared-stretch-store'
import { preparePortablePagedStretchAssets } from './portable-stretch-paging'

const stretchClip = (id: string): Clip<AudioBuffer> => ({
  id,
  name: id,
  color: '#fff',
  startSec: 0,
  duration: 1,
  sourceAssetKey: `asset-${id}`,
  sourceDurationSec: 1,
  sourceSampleRate: 48_000,
  sourceChannelCount: 1,
  audioWarp: { enabled: true, sourceBpm: 120, mode: 'stretch' },
})

const prepare = (clips: Clip<AudioBuffer>[], options: { signal?: AbortSignal, resolveSource?: () => Promise<never> } = {}) =>
  preparePortablePagedStretchAssets({
    tracks: [{ clips }],
    projectBpm: 120,
    projectGeneration: 1,
    repository: createPreparedStretchArtifactRepository({ sessionId: 'paging-test' }),
    ...options,
  })

test('an abort is a cancellation, not a failed render', async () => {
  const controller = new AbortController()
  controller.abort()

  expect(await prepare([stretchClip('clip-1')], { signal: controller.signal })).toMatchObject({ supported: false, cancelled: true })
})

// The clips then play as Re-Pitch from their source assets: a failed render never stops playback or export and is not reported as silent.
test('Stretch clips whose render fails are left without an asset and are not unplayable', async () => {
  const result = await prepare([stretchClip('clip-1'), stretchClip('clip-2')], {
    resolveSource: async () => { throw new Error('file is gone') },
  })

  expect(result).toEqual({ supported: true, assets: [] })
})

test('a Stretch clip with no source to render is left without an asset', async () => {
  expect(await prepare([stretchClip('clip-1')])).toEqual({ supported: true, assets: [] })
})
