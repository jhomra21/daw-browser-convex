import { expect, test } from 'bun:test'
import { createAudioPcmSourceDescriptor } from './media-pages'
import { createAudioStretchReadPlan } from './audio-stretch-read-plan'

// A clip that reads the end of its file at a slower project tempo: the margin before the clip start is kept, the one after the
// file end cannot be, so rounding must not push the trim past the stretched frames.
test('a stretched clip that reaches the end of its file keeps its trim inside the stretched frames', () => {
  const sampleRate = 48_000
  const frameCount = 2.5 * sampleRate

  const source = createAudioPcmSourceDescriptor({
    identity: 'file', durationSec: 2.5, frameCount, sampleRate, channelCount: 1,
    source: { length: frameCount, sampleRate, numberOfChannels: 1, copyFromChannel: () => undefined },
  })

  const plan = createAudioStretchReadPlan({
    clip: {
      id: 'tail', startSec: 2.5, duration: 0.5 / 0.9, bufferOffsetSec: 2, sourceAssetKey: 'file', sourceDurationSec: 2.5,
      audioWarp: { enabled: true, mode: 'stretch', sourceBpm: 120 },
    },
    source,
    projectBpm: 108,
  })

  for (const segment of plan.segments) expect(segment.trimEndFrame).toBeLessThanOrEqual(segment.targetFrameCount)
})
