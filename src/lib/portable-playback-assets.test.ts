import { expect, test } from 'bun:test'
import { createAudioPcmSourceDescriptor } from '@daw-browser/audio-engine/media-pages'
import { compileLivePlaybackSnapshot } from '~/lib/live-playback-snapshot'
import type { RuntimeClip, RuntimeTrack } from '~/lib/timeline-runtime-types'
import { resolveOrdinaryDescriptors } from '~/lib/portable-playback-assets'
import type { AudioPcmSourceResolver } from '~/lib/audio-pcm-source-resolver'

const clip = (id: string, sourceAssetKey: string): RuntimeClip => ({
  id,
  name: id,
  color: '#fff',
  startSec: 0,
  duration: 1,
  sourceAssetKey,
  sourceKind: 'upload',
  sourceDurationSec: 1,
  sourceSampleRate: 48_000,
  sourceChannelCount: 2,
})

const track: RuntimeTrack = { id: 'track-a', name: 'Audio', volume: 1, clips: [clip('clip-a', 'asset-a'), clip('clip-b', 'asset-b')] }

const compiled = compileLivePlaybackSnapshot({
  revision: 1,
  bpm: 120,
  transport: { state: 'paused', playheadSec: 0, loopEnabled: false, loopStartSec: 0, loopEndSec: 0 },
  tracks: [track],
  renderState: { fx: { masterVolume: 1, masterFxInstances: [], trackFx: {} }, automationEnvelopes: [] },
  sidechainRoutes: [],
})

if (!compiled.supported) throw new Error('Expected the fixture snapshot to compile.')

const snapshot = compiled.snapshot

const descriptorOf = (frameCount: number, sampleRate = 48_000) => createAudioPcmSourceDescriptor({
  identity: `file:${frameCount}`,
  durationSec: frameCount / sampleRate,
  frameCount,
  sampleRate,
  channelCount: 2,
  source: new Blob([]),
})

test('a file that is shorter than its stored length plays at the length the file has', async () => {
  const resolveSource: AudioPcmSourceResolver = async () => descriptorOf(47_000)
  const result = await resolveOrdinaryDescriptors(snapshot, resolveSource)

  expect(result.unplayable).toEqual([])
  expect(result.descriptors.get('asset-a')?.asset.frameCount).toBe(47_000)
  expect(result.descriptors.get('asset-b')?.asset.frameCount).toBe(47_000)
})

test('an audio file that cannot be read is reported for its clips and the other files still resolve', async () => {
  const resolveSource: AudioPcmSourceResolver = async (candidate) => {
    if (candidate.sourceAssetKey === 'asset-b') throw new Error('Local audio asset "asset-b" is missing.')

    return descriptorOf(48_000)
  }

  const result = await resolveOrdinaryDescriptors(snapshot, resolveSource)

  expect([...result.descriptors.keys()]).toEqual(['asset-a'])
  expect(result.unplayable).toEqual([{ id: 'clip-b', reason: 'Local audio asset "asset-b" is missing.' }])
})

test('a file at another sample rate than the project stored is another file and its clips are reported', async () => {
  const resolveSource: AudioPcmSourceResolver = async () => descriptorOf(44_100, 44_100)
  const result = await resolveOrdinaryDescriptors(snapshot, resolveSource)

  expect(result.descriptors.size).toBe(0)
  expect(result.unplayable.map((item) => item.id)).toEqual(['clip-a', 'clip-b'])
})

test('without a source resolver every file-backed clip is reported instead of the whole session failing', async () => {
  const result = await resolveOrdinaryDescriptors(snapshot, undefined)

  expect(result.descriptors.size).toBe(0)
  expect(result.unplayable.map((item) => item.id)).toEqual(['clip-a', 'clip-b'])
})
