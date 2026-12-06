import type { ProjectLocator } from '@daw-browser/shared'
import { retempoAutomationPoints, retempoClip, retempoLocators } from '@daw-browser/timeline-core/retempo'
import type { ProjectSnapshotV1, ProjectSnapshotV2 } from '@daw-browser/control'
import { planError } from './plan-error'

type Snapshot = ProjectSnapshotV1 | ProjectSnapshotV2

// A cloud commit writes every moved row in one Convex mutation, which allows 16,000 written documents; this leaves room for the rest of the commit.
export const MAX_TEMPO_CHANGE_ROWS = 8_000

export type TempoChangePatchV1 = {
  clips: Snapshot['clips']
  automation: Snapshot['automation']
  locators: ProjectLocator[]
  loop: { startSec: number; endSec: number }
}

/** Moves the snapshot's clips, automation and locators to keep their beats at `newBpm`, and returns the rows to write. */
export const applyTempoChange = (
  snapshot: Snapshot,
  newBpm: number,
  loop: { startSec: number; endSec: number },
  actionIndex: number,
): TempoChangePatchV1 => {
  const oldBpm = snapshot.project.tempoBpm
  const clips = snapshot.clips.map((clip) => ({ ...clip, ...retempoClip(clip, oldBpm, newBpm) }))
  const automation = snapshot.automation.map((envelope) => ({ ...envelope, points: retempoAutomationPoints(envelope.points, oldBpm, newBpm) }))
  const locators = 'locators' in snapshot ? retempoLocators(snapshot.locators, oldBpm, newBpm) : []
  const rows = clips.length + automation.length + locators.length

  if (rows > MAX_TEMPO_CHANGE_ROWS) {
    planError(actionIndex, 'limit-exceeded', `A tempo change can move at most ${MAX_TEMPO_CHANGE_ROWS} clips, automation lanes and locators; this project has ${rows}.`)
  }

  snapshot.clips = clips
  snapshot.automation = automation

  if ('locators' in snapshot) snapshot.locators = locators

  // Later actions in the same request edit the snapshot in place, so the patch keeps its own copy of what this action wrote.
  return structuredClone({ clips, automation, locators, loop })
}
