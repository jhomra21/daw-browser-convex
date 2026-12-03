import type { ProjectMidiMapping } from '@daw-browser/shared'
import { MAX_PROJECT_MIDI_MAPPINGS, processorHasParameter } from '@daw-browser/shared'
import { validateAutomationTarget, type PlannerProcessor } from './automation-target'
import { same } from './canonical'
import { planError } from './plan-error'

type MappingSnapshot = { midiMappings?: ProjectMidiMapping[] }

type MappingDraft = {
  id: string
  source: ProjectMidiMapping['source']
  parameterId: string
  outputMin: number
  outputMax: number
}

type ResolvedMappingTarget = {
  draft: MappingDraft
  target: { master: true } | { trackId: string }
  effect: PlannerProcessor | undefined
}

// The stored record for a draft whose track and processor references are already resolved to IDs.
export const projectMidiMappingFromDraft = (
  draft: MappingDraft,
  target: { master: true } | { trackId: string },
  processorInstanceId: string | undefined,
): ProjectMidiMapping => {
  const next: ProjectMidiMapping = {
    id: draft.id,
    source: draft.source,
    target: { ...target, parameterId: draft.parameterId },
    outputMin: draft.outputMin,
    outputMax: draft.outputMax,
  }

  if (processorInstanceId !== undefined) next.target.processorInstanceId = processorInstanceId

  return next
}

const mappingsOf = (snapshot: MappingSnapshot, actionIndex: number) => (
  snapshot.midiMappings ?? planError(actionIndex, 'validation', 'MIDI mappings require a V2 project snapshot.')
)

export const byId = (left: { id: string }, right: { id: string }) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0

// Adds or fully replaces one project mapping. Returns whether the stored list changed.
export const setProjectMidiMapping = (
  snapshot: MappingSnapshot,
  mode: 'add' | 'update',
  { draft, target, effect }: ResolvedMappingTarget,
  processors: Map<string, PlannerProcessor>,
  actionIndex: number,
) => {
  const mappings = mappingsOf(snapshot, actionIndex)
  const index = mappings.findIndex((mapping) => mapping.id === draft.id)

  if (mode === 'add' && index >= 0) planError(actionIndex, 'validation', `MIDI mapping "${draft.id}" already exists.`)

  if (mode === 'update' && index < 0) planError(actionIndex, 'not-found', `MIDI mapping "${draft.id}" was not found.`)

  if (mode === 'add' && mappings.length >= MAX_PROJECT_MIDI_MAPPINGS) {
    planError(actionIndex, 'limit-exceeded', `A project holds at most ${MAX_PROJECT_MIDI_MAPPINGS} MIDI mappings.`)
  }

  const descriptor = validateAutomationTarget(draft, target, effect, processors, actionIndex)

  if (effect && !processorHasParameter(effect.processor, draft.parameterId)) {
    planError(actionIndex, 'validation', 'MIDI mapping parameter does not exist on its effect.')
  }

  if (Math.min(draft.outputMin, draft.outputMax) < descriptor.min || Math.max(draft.outputMin, draft.outputMax) > descriptor.max) {
    planError(actionIndex, 'validation', 'MIDI mapping output range is outside the parameter range.')
  }

  const next = projectMidiMappingFromDraft(draft, target, effect?.instanceId)

  if (index >= 0) {
    const changed = !same(mappings[index], next)
    mappings[index] = next

    return changed
  }

  mappings.push(next)
  mappings.sort(byId)

  return true
}

// Puts a stored record back unchanged for history replay. Its target is not checked: the record was valid when it was stored,
// and a track or processor deleted since leaves it unresolved, as the project keeps every mapping of a deleted target.
export const restoreProjectMidiMapping = (snapshot: MappingSnapshot, record: ProjectMidiMapping, actionIndex: number) => {
  const mappings = mappingsOf(snapshot, actionIndex)

  if (mappings.some((mapping) => mapping.id === record.id)) planError(actionIndex, 'validation', `MIDI mapping "${record.id}" already exists.`)

  if (mappings.length >= MAX_PROJECT_MIDI_MAPPINGS) {
    planError(actionIndex, 'limit-exceeded', `A project holds at most ${MAX_PROJECT_MIDI_MAPPINGS} MIDI mappings.`)
  }

  mappings.push(structuredClone(record))
  mappings.sort(byId)

  return true
}

export const removeProjectMidiMapping = (snapshot: MappingSnapshot, mappingId: string, actionIndex: number) => {
  const mappings = mappingsOf(snapshot, actionIndex)
  const index = mappings.findIndex((mapping) => mapping.id === mappingId)

  if (index < 0) planError(actionIndex, 'not-found', `MIDI mapping "${mappingId}" was not found.`)
  mappings.splice(index, 1)

  return true
}
