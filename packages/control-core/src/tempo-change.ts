import type { ProjectLocator } from '@daw-browser/shared'
import { retempoAutomationPoints, retempoClip, retempoLocators, retempoLoopRange } from '@daw-browser/timeline-core/retempo'
import { recoveryLimitsV1 } from '@daw-browser/control/recovery-limits'
import type { ProjectSnapshotV1, ProjectSnapshotV2 } from '@daw-browser/control'
import { planError } from './plan-error'

type Snapshot = ProjectSnapshotV1 | ProjectSnapshotV2

type SnapshotClip = Snapshot['clips'][number]

type SnapshotAutomation = Snapshot['automation'][number]

export type TempoChangePatchV1 = {
  clips: SnapshotClip[]
  automation: SnapshotAutomation[]
  locators: ProjectLocator[]
  loop: Snapshot['project']['loop']
}

export const applyTempoChange = (
  snapshot: Snapshot,
  newBpm: number,
  explicitLoop: { startSec: number; endSec: number },
  actionIndex: number,
): TempoChangePatchV1 | undefined => {
  const oldBpm = snapshot.project.tempoBpm

  if (oldBpm === newBpm) return undefined

  const clips = snapshot.clips.map((clip) => ({
    ...clip,
    ...retempoClip(clip, oldBpm, newBpm),
  }))

  const automation = snapshot.automation.map((envelope) => ({
    ...envelope,
    points: retempoAutomationPoints(envelope.points, oldBpm, newBpm),
  }))

  const locators = 'locators' in snapshot
    ? retempoLocators(snapshot.locators, oldBpm, newBpm)
    : []

  const loop = {
    ...retempoLoopRange(snapshot.project.loop, oldBpm, newBpm),
    startSec: explicitLoop.startSec,
    endSec: explicitLoop.endSec,
  }

  const changedEntities = clips.length + automation.length + locators.length

  if (changedEntities > recoveryLimitsV1.maxEntities) {
    planError(actionIndex, 'limit-exceeded', `Tempo change would rewrite ${changedEntities} timeline entities; the limit is ${recoveryLimitsV1.maxEntities}.`)
  }

  snapshot.clips = clips
  snapshot.automation = automation

  if ('locators' in snapshot) snapshot.locators = locators

  snapshot.project.tempoBpm = newBpm
  snapshot.project.loop = { ...snapshot.project.loop, ...loop }

  return {
    clips: clips.map((clip) => ({ ...clip })),
    automation: automation.map((envelope) => ({ ...envelope, points: envelope.points.map((point) => ({ ...point })) })),
    locators: locators.map((locator) => ({ ...locator })),
    loop: { ...snapshot.project.loop },
  }
}
