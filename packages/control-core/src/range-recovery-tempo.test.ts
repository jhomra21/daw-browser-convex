import { expect, test } from 'bun:test'
import { timelineRangeRecoveryClipDigestV2, type ProjectSnapshotV2 } from '@daw-browser/control'
import { retempoClip } from '@daw-browser/timeline-core/retempo'
import { rangeRecoveryAtTempo, rangeRecoveryClipDigest } from './range-recovery-tempo'

const clip: ProjectSnapshotV2['clips'][number] = {
  id: 'clip-1', trackId: 'track-1', startSec: 1.1234567891, duration: 2.7182818285, name: 'Clip', leftPadSec: 0, bufferOffsetSec: 0, midiOffsetBeats: 0, midi: { wave: 'sine', notes: [] },
}

test('a clip digested as beats is unchanged by a tempo change; seconds digests are not', () => {
  const moved = { ...clip, ...retempoClip(clip, 120, 90) }

  expect(rangeRecoveryClipDigest(moved, 90)).toBe(rangeRecoveryClipDigest(clip, 120))
  expect(rangeRecoveryClipDigest(clip, 120)).not.toBe(rangeRecoveryClipDigest({ ...clip, startSec: clip.startSec + 0.001 }, 120))
  expect(timelineRangeRecoveryClipDigestV2(moved)).not.toBe(timelineRangeRecoveryClipDigestV2(clip))
})

test('a recovery without a recorded tempo hashes seconds and restores as it was', () => {
  expect(rangeRecoveryClipDigest(clip, undefined)).toBe(timelineRangeRecoveryClipDigestV2(clip))

  const legacy = { range: { trackIds: ['track-1'], startSec: 0, endSec: 1 }, deletedClips: [], updatedClips: [], createdClips: [], automation: [] }

  expect(rangeRecoveryAtTempo(legacy, 90)).toBe(legacy)
})
