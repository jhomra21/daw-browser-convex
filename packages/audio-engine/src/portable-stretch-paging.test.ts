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

test('a preparation aborted by its caller says it was cancelled, not that a clip is bad', async () => {
  const controller = new AbortController()
  controller.abort()

  const result = await preparePortablePagedStretchAssets({
    tracks: [{ clips: [stretchClip('clip-1')] }],
    projectBpm: 120,
    projectGeneration: 1,
    repository: createPreparedStretchArtifactRepository({ sessionId: 'abort-test' }),
    signal: controller.signal,
  })

  expect(result).toMatchObject({ supported: false, cancelled: true })
})

test('a Stretch clip whose source cannot be read is reported by id and does not fail the clips beside it', async () => {
  const result = await preparePortablePagedStretchAssets({
    tracks: [{ clips: [stretchClip('clip-1'), stretchClip('clip-2')] }],
    projectBpm: 120,
    projectGeneration: 1,
    repository: createPreparedStretchArtifactRepository({ sessionId: 'per-clip-test' }),
    resolveSource: async (clip) => { throw new Error(`${clip.id} file is gone`) },
  })

  expect(result).toEqual({
    supported: true,
    assets: [],
    unplayable: [{ id: 'clip-1', reason: 'clip-1 file is gone' }, { id: 'clip-2', reason: 'clip-2 file is gone' }],
  })
})
