export {
  controlApprovalRequirementV1,
  defaultControlPlannerCapabilities,
  destructiveControlActionKindsV1,
  planControlRequestV1,
  rebaseRecoveryAutomationParameterIdV1,
} from './planner'

export type { ControlPlanError } from './plan-error'

export type {
  ControlPlannerCapabilities,
  ControlPlanV1,
  PlannedControlActionV1,
} from './planner'

export { projectMidiMappingFromDraft } from './midi-mappings'

export { planLegacyMidiMappingMigration } from './midi-mapping-migration'

export {
  normalizeControlMidiActionV1,
  resolveControlMidiActionV1,
} from './midi'

export { buildTimelineRangeDeletePatchV1 } from './timeline-range-delete'

export { rangeRecoveryAtTempo, rangeRecoveryAutomationDigest, rangeRecoveryClipDigest } from './range-recovery-tempo'

export { classifyFrozenEdit, frozenEditRefusalMessages } from './frozen-edit-guard'

export type { FrozenClipTimingPatch, FrozenEdit, FrozenEditVerdict } from './frozen-edit-guard'

export { clipsFingerprint, LOCKED_INPUTS_CHANGED_MESSAGE, lockedInputsFingerprint } from './track-freeze-fingerprint'

export type { LockedInputsFingerprintInput } from './track-freeze-fingerprint'

export type { TimelineRangeDeletePatchV1 } from './timeline-range-delete'

export {
  collectDeletedTrackIdsV1,
  collectTrackDeletionAffectedIdsV1,
  deriveTrackDeletionAfterStatesV1,
  deriveTrackUngroupAfterStatesV1,
} from './trackDeletion'

export type { NormalizedTrackControlStateV1 } from './trackDeletion'

export { mergeRecoveryTrackOrderV1 } from './recovery-track-order'

export {
  compareControlSnapshotText,
  projectTrackFreezeRow,
  projectControlSnapshotCoreV1,
  projectControlSnapshotCoreV2,
} from './projection'

export type { ControlProjectSnapshotInput, ProjectedTrackFreezeRow } from './projection'

import {
  projectControlSnapshotCoreV1,
  projectControlSnapshotCoreV2,
  type ControlProjectSnapshotInput,
} from './projection'
import {
  projectSnapshotSchemaV1,
  projectSnapshotSchemaV2,
} from '@daw-browser/control'

export const projectControlSnapshotV1 = (input: ControlProjectSnapshotInput) => (
  projectControlSnapshotCoreV1(input, projectSnapshotSchemaV1)
)

export const projectControlSnapshotV2 = (input: ControlProjectSnapshotInput) => (
  projectControlSnapshotCoreV2(input, projectSnapshotSchemaV2)
)
