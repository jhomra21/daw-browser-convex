import { expect, test } from 'bun:test'
import type { Clip } from '@daw-browser/timeline-core/types'
import { preparePortablePagedStretchAssets } from './portable-stretch-paging'
import type { PreparedStretchArtifactRepository } from './prepared-stretch-store'

// A render that is never reached: every source below fails first.
const repository: PreparedStretchArtifactRepository = {
  find: async () => null,
  acquireLease: async () => { throw new Error('no lease') },
  begin: async () => { throw new Error('no write') },
  read: async function* () {},
  cleanupSession: async () => undefined,
}

const stretchClip: Clip<AudioBuffer> = {
  id: 'clip-1',
  name: 'clip-1',
  color: '#fff',
  startSec: 0,
  duration: 1,
  sourceAssetKey: 'source-a',
  audioWarp: { enabled: true, mode: 'stretch', sourceBpm: 100 },
}

const prepare = (signal?: AbortSignal, resolveSource?: () => Promise<never>) => preparePortablePagedStretchAssets({
  tracks: [{ clips: [stretchClip] }],
  projectBpm: 120,
  projectGeneration: 1,
  repository,
  resolveSource,
  signal,
})

// The clip then plays as Re-Pitch from its source asset: a failed render never stops playback or export.
test('a Stretch clip whose render fails is left without an asset', async () => {
  expect(await prepare(undefined, () => Promise.reject(new Error('decode failed')))).toEqual({ supported: true, assets: [] })
})

test('a Stretch clip with no source to render is left without an asset', async () => {
  expect(await prepare()).toEqual({ supported: true, assets: [] })
})

test('an abort is a cancellation, not a failed render', async () => {
  const controller = new AbortController()
  controller.abort()

  expect(await prepare(controller.signal)).toMatchObject({ supported: false })
})
