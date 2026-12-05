import { splitClip } from '@daw-browser/timeline-core/split-clip'
import { valueAtAutomationTime } from '@daw-browser/shared'
import type { ProjectSnapshotV2 } from '@daw-browser/control'

type SnapshotClip = ProjectSnapshotV2['clips'][number]

type SnapshotAutomation = ProjectSnapshotV2['automation'][number]

export type TimelineRangeDeletePatchV1 = {
  trackIds: string[]
  clipDeletes: Array<{ clipId: string; before: SnapshotClip }>
  clipUpdates: Array<{ clipId: string; before: SnapshotClip; after: SnapshotClip }>
  clipCreates: Array<{ placeholderId: string; sourceClipId: string; after: SnapshotClip }>
  automationUpdates: Array<{
    identity: { target: SnapshotAutomation['target']; effectInstanceId?: string; parameterId: string }
    before: SnapshotAutomation
    after: SnapshotAutomation
  }>
}

const same = <Value>(left: Value, right: Value) => JSON.stringify(left) === JSON.stringify(right)
const endSec = (clip: SnapshotClip) => clip.startSec + clip.duration

const splitSnapshotClip = (clip: SnapshotClip, atSec: number, tempoBpm: number) => splitClip({
  startSec: clip.startSec,
  duration: clip.duration,
  leftPadSec: clip.leftPadSec,
  bufferOffsetSec: clip.bufferOffsetSec,
  midiOffsetBeats: clip.midiOffsetBeats,
  sourceDurationSec: clip.source?.durationSec,
  bufferDurationSec: clip.source?.durationSec
    ?? Math.max(0, clip.bufferOffsetSec + Math.max(0, clip.duration - clip.leftPadSec)),
  audioWarp: clip.audioWarp,
  fades: clip.fades,
  midi: clip.midi,
}, atSec, tempoBpm, 'trim')

const boundaryPoint = (
  id: string,
  timeSec: number,
  value: number,
  interpolation: SnapshotAutomation['points'][number]['interpolation'],
): SnapshotAutomation['points'][number] => ({ id, timeSec, value, interpolation })

const interpolationAtBoundary = (
  points: readonly SnapshotAutomation['points'][number][],
  timeSec: number,
) => {
  let interpolation: SnapshotAutomation['points'][number]['interpolation'] = 'linear'

  for (const point of points) {
    if (point.timeSec > timeSec) break
    interpolation = point.interpolation
  }

  return interpolation
}

export const buildTimelineRangeDeletePatchV1 = (
  snapshot: Omit<ProjectSnapshotV2, 'version' | 'midiMappings' | 'trackFreezes' | 'locators'>,
  trackIds: readonly string[],
  startSec: number,
  rangeEndSec: number,
  actionIndex: number,
): TimelineRangeDeletePatchV1 => {
  const selected = new Set(trackIds)

  const patch: TimelineRangeDeletePatchV1 = {
    trackIds: [...selected].sort(),
    clipDeletes: [],
    clipUpdates: [],
    clipCreates: [],
    automationUpdates: [],
  }

  let fragmentIndex = 0

  for (const clip of snapshot.clips) {
    if (!selected.has(clip.trackId) || clip.startSec >= rangeEndSec || endSec(clip) <= startSec) continue

    if (clip.startSec >= startSec && endSec(clip) <= rangeEndSec) {
      patch.clipDeletes.push({ clipId: clip.id, before: clip })
    } else if (clip.startSec < startSec && endSec(clip) > rangeEndSec) {
      const left = splitSnapshotClip(clip, startSec, snapshot.project.tempoBpm)?.left
      const right = splitSnapshotClip(clip, rangeEndSec, snapshot.project.tempoBpm)?.right

      if (!left || !right) continue

      patch.clipUpdates.push({ clipId: clip.id, before: clip, after: { ...clip, ...left } })
      patch.clipCreates.push({
        placeholderId: `control:clip:range:${actionIndex}:${fragmentIndex}`,
        sourceClipId: clip.id,
        after: { ...clip, ...right, id: `control:clip:range:${actionIndex}:${fragmentIndex++}` },
      })
    } else if (clip.startSec < startSec) {
      const left = splitSnapshotClip(clip, startSec, snapshot.project.tempoBpm)?.left

      if (!left) continue

      patch.clipUpdates.push({ clipId: clip.id, before: clip, after: { ...clip, ...left } })
    } else {
      const right = splitSnapshotClip(clip, rangeEndSec, snapshot.project.tempoBpm)?.right

      if (!right) continue

      patch.clipUpdates.push({
        clipId: clip.id,
        before: clip,
        after: { ...clip, ...right },
      })
    }
  }

  for (const envelope of snapshot.automation) {
    if (!('trackId' in envelope.target) || !selected.has(envelope.target.trackId)) continue

    if (!envelope.points.some((point) => point.timeSec >= startSec && point.timeSec <= rangeEndSec)) continue

    const after = {
      ...envelope,
      points: [
        ...envelope.points.filter((point) => point.timeSec < startSec || point.timeSec > rangeEndSec),
        boundaryPoint(
          `${envelope.parameterId}:delete-start:${startSec}`,
          startSec,
          valueAtAutomationTime(envelope.points, startSec, envelope.points[0]?.value ?? 0),
          interpolationAtBoundary(envelope.points, startSec),
        ),
        boundaryPoint(
          `${envelope.parameterId}:delete-end:${rangeEndSec}`,
          rangeEndSec,
          valueAtAutomationTime(envelope.points, rangeEndSec, envelope.points[0]?.value ?? 0),
          interpolationAtBoundary(envelope.points, rangeEndSec),
        ),
      ].sort((left, right) => left.timeSec - right.timeSec || left.id.localeCompare(right.id)),
    }

    if (!same(envelope, after)) {
      patch.automationUpdates.push({
        identity: { target: envelope.target, effectInstanceId: envelope.effectInstanceId, parameterId: envelope.parameterId },
        before: envelope,
        after,
      })
    }
  }

  return patch
}
