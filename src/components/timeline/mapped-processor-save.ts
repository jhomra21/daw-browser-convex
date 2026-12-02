import type { ControlActionV1, ProjectSnapshotV2 } from '@daw-browser/control'
import {
  isAudioEffectKind,
  isJsonObject,
  normalizeTrackInstrumentParams,
  parseExternalAutomationParameterId,
  parseJsonValue,
  type ProjectMidiMapping,
} from '@daw-browser/shared'
import { instrumentLaneOwner } from '@daw-browser/audio-engine/instrument-automation'
import { overlayEffectAutomationValue } from './effect-automation-display'
import type { ProjectControlClient } from '~/lib/project-control-client'
import { commitProjectAction } from '~/lib/project-control-commit'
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
  const external = parseExternalAutomationParameterId(target.parameterId)

  if (external) {
    const row = snapshot.processors.find((entry) => entry.processor.kind === 'external-vst3' && entry.instanceId === external.instanceId && ownedBy(entry, target))

    return row && {
      kind: 'external-plugin.parameters.set',
      target: processorTarget(target),
      processor: { source: 'persisted', id: row.id },
      changes: [{ parameterId: external.parameterId, normalizedValue: value }],
    }
  }

  const owner = instrumentLaneOwner(target.parameterId)

  if (owner) {
    const row = snapshot.processors.find((entry) => entry.processor.kind === 'instrument' && ownedBy(entry, target))
    const instrument = row && normalizeTrackInstrumentParams(parseJsonValue(row.processor.params) ?? null)

    if (!instrument || instrument.kind !== owner.kind || instrument.instanceId !== owner.instanceId) return undefined
    const next = withInstrumentLaneValue(instrument, owner.trackId, target.parameterId, owner.laneId, value)

    return next && { kind: 'instrument.set', target: { kind: 'track', track: { source: 'persisted', id: owner.trackId } }, instrumentKind: next.kind, params: next.params }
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

// Saves a settled mapped value to the processor it was moved on, through project control. It writes no undo entry.
export const saveMappedMove = async (control: ProjectControlClient, projectId: string, move: MappedValue) => {
  await commitProjectAction(control, projectId, (snapshot) => mappedProcessorAction(snapshot, move))
}
