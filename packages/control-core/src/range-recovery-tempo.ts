import { retempoAutomationPoints, retempoClip } from '@daw-browser/timeline-core/retempo'
import {
  timelineRangeRecoveryAutomationDigestV2,
  timelineRangeRecoveryClipDigestV2,
  type ProjectSnapshotV2,
  type RecoveryPayload,
} from '@daw-browser/control'

type RangeRecoveryData = Extract<RecoveryPayload, { kind: 'timeline.range.delete' }>['data']

// A second is a beat at 60 BPM, so a time moved there is the beat it sits on.
const BEAT_BPM = 60

// Drift digests of a range recovery that recorded its tempo hash times as beats, so a tempo change in between moves the
// clip's seconds without changing its digest. `tempoBpm` is the tempo the clip's seconds are at; none hashes the seconds
// as before. Fades are seconds that do not follow tempo, so they stay as they are.
export const rangeRecoveryClipDigest = (clip: ProjectSnapshotV2['clips'][number], tempoBpm: number | undefined) => (
  timelineRangeRecoveryClipDigestV2(
    tempoBpm === undefined ? clip : { ...clip, ...retempoClip({ ...clip, fades: undefined }, tempoBpm, BEAT_BPM) },
  )
)

export const rangeRecoveryAutomationDigest = (automation: ProjectSnapshotV2['automation'][number], tempoBpm: number | undefined) => (
  timelineRangeRecoveryAutomationDigestV2(
    tempoBpm === undefined ? automation : { ...automation, points: retempoAutomationPoints(automation.points, tempoBpm, BEAT_BPM) },
  )
)

// The recovery as the project holds it at `tempoBpm`: restored clips and automation points on the beats they were captured
// at, and unwarped audio at the length it had. A recovery from before the tempo was recorded comes back as it was.
export const rangeRecoveryAtTempo = (data: RangeRecoveryData, tempoBpm: number): RangeRecoveryData => {
  const recordedBpm = data.tempoBpm

  if (recordedBpm === undefined) return data
  const clip = <Before extends RangeRecoveryData['deletedClips'][number]['before']>(before: Before) => ({ ...before, ...retempoClip(before, recordedBpm, tempoBpm) })

  return {
    ...data,
    tempoBpm,
    deletedClips: data.deletedClips.map((entry) => ({ ...entry, before: clip(entry.before) })),
    updatedClips: data.updatedClips.map((entry) => ({ ...entry, before: clip(entry.before) })),
    automation: data.automation.map((entry) => ({
      ...entry,
      before: { ...entry.before, points: retempoAutomationPoints(entry.before.points, recordedBpm, tempoBpm) },
    })),
  }
}
