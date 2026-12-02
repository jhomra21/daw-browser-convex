import type { ControlActionV1, ControlPreviewRequestV1, ProjectSnapshotV2 } from '@daw-browser/control'
import {
  isAudioEffectKind,
  isJsonObject,
  normalizeTrackInstrumentParams,
  parseJsonValue,
  type ProjectMidiMapping,
} from '@daw-browser/shared'
import { instrumentLaneOwner } from '@daw-browser/audio-engine/instrument-automation'
import { overlayEffectAutomationValue } from './effect-automation-display'
import { isProjectControlRevisionConflict, type ProjectControlClient } from '~/lib/project-control-client'
import { withInstrumentLaneValue } from './mapped-instrument-params'

type MappedValue = { target: ProjectMidiMapping['target']; value: number }

const processorTarget = (target: ProjectMidiMapping['target']) => (
  'master' in target
    ? { kind: 'master' } as const
    : { kind: 'track', track: { source: 'persisted', id: target.trackId } } as const
)

const ownedBy = (row: ProjectSnapshotV2['processors'][number], target: ProjectMidiMapping['target']) => (
  'master' in target ? 'master' in row.target : 'trackId' in row.target && row.target.trackId === target.trackId
)

// The action that holds the processor's current parameters with the one a controller moved, or undefined when the processor
// the mapping names is gone or keeps no such parameter.
const mappedProcessorAction = (snapshot: ProjectSnapshotV2, { target, value }: MappedValue): ControlActionV1 | undefined => {
  const owner = instrumentLaneOwner(target.parameterId)

  if (owner) {
    const row = snapshot.processors.find((entry) => entry.processor.kind === 'instrument' && ownedBy(entry, target))
    const instrument = row && normalizeTrackInstrumentParams(parseJsonValue(row.processor.params) ?? null)

    if (!instrument || instrument.kind !== owner.kind || instrument.instanceId !== owner.instanceId) return undefined
    const params = withInstrumentLaneValue(instrument, owner.trackId, target.parameterId, owner.laneId, value)

    return params && { kind: 'instrument.set', target: { kind: 'track', track: { source: 'persisted', id: owner.trackId } }, instrumentKind: instrument.kind, params }
  }

  const row = snapshot.processors.find((entry) => entry.instanceId === target.processorInstanceId && ownedBy(entry, target))
  const params = row && parseJsonValue(row.processor.params)
  const kind = row?.processor.kind

  if (!row || !isJsonObject(params) || !isAudioEffectKind(kind)) return undefined

  return {
    kind: 'effect.upsert',
    target: processorTarget(target),
    effect: { source: 'persisted', id: row.id },
    effectKind: kind,
    params: overlayEffectAutomationValue(params, target.parameterId, value),
  }
}

// Saves a settled mapped value to the processor it was moved on, through project control: fresh snapshot, preview, commit. It
// writes no undo entry. A revision conflict rebuilds from a fresh snapshot once; the stale request is never retried unchanged.
export const saveMappedMove = async (control: ProjectControlClient, projectId: string, move: MappedValue) => {
  for (let attempt = 0; ; attempt++) {
    const snapshot = await control.snapshotV2()
    const action = mappedProcessorAction(snapshot, move)

    if (!action) return
    const request: ControlPreviewRequestV1 = { version: 'v1', projectId, expectedRevision: snapshot.project.revision, actions: [action] }

    if (!(await control.previewV1(request)).applied) return

    try {
      await control.commitV1({ ...request, idempotencyKey: crypto.randomUUID() })

      return
    } catch (error) {
      if (attempt > 0 || !isProjectControlRevisionConflict(error)) throw error
    }
  }
}
