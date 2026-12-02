import type { ProjectSnapshotV2 } from '@daw-browser/control'
import { automationRatioToValue, getAutomationParameterDescriptor, MAX_PROJECT_MIDI_MAPPINGS, type ProjectMidiMapping } from '@daw-browser/shared'
import { same } from './canonical'
import { byId } from './midi-mappings'

type MigrationInput = {
  clips: ReadonlyArray<Pick<ProjectSnapshotV2['clips'][number], 'id' | 'trackId'> & { midi?: { mappings?: ReadonlyArray<LegacyMapping> } }>
  midiMappings: readonly ProjectMidiMapping[]
}

type LegacyMapping = {
  id: string
  source: ProjectMidiMapping['source']
  target: { parameterId: string; effectInstanceId?: string }
  outputMin: number
  outputMax: number
}

/**
 * Converts each clip mapping's output ratios to parameter units and copies it into the project list, resolving its clip track as the target.
 * Clips are visited by ID so the result never depends on storage order. An identical record is kept once;
 * a record that reuses an ID with different content gets `<id>~<clipId>` (then `~2`, `~3`, ...), which a retry
 * resolves to the same ID and so finds already stored.
 */
export const planLegacyMidiMappingMigration = ({ clips, midiMappings }: MigrationInput) => {
  const byMappingId = new Map(midiMappings.map((mapping) => [mapping.id, mapping]))
  const migrating = clips.filter((clip) => (clip.midi?.mappings?.length ?? 0) > 0).sort(byId)

  for (const clip of migrating) {
    for (const legacy of clip.midi?.mappings ?? []) {
      const target = legacy.target.effectInstanceId === undefined
        ? { trackId: clip.trackId, parameterId: legacy.target.parameterId }
        : { trackId: clip.trackId, parameterId: legacy.target.parameterId, processorInstanceId: legacy.target.effectInstanceId }

      const descriptor = getAutomationParameterDescriptor(legacy.target.parameterId)

      const record: ProjectMidiMapping = {
        id: legacy.id,
        source: legacy.source,
        target,
        outputMin: descriptor ? automationRatioToValue(descriptor, legacy.outputMin) : legacy.outputMin,
        outputMax: descriptor ? automationRatioToValue(descriptor, legacy.outputMax) : legacy.outputMax,
      }

      for (let attempt = 0; ; attempt++) {
        const id = attempt === 0 ? legacy.id : `${legacy.id}~${clip.id}${attempt === 1 ? '' : `~${attempt}`}`
        const existing = byMappingId.get(id)

        if (existing === undefined) {
          byMappingId.set(id, { ...record, id })
          break
        }

        if (same(existing, { ...record, id })) break
      }
    }
  }

  if (byMappingId.size > MAX_PROJECT_MIDI_MAPPINGS) {
    throw new Error(`Migrating clip MIDI mappings would exceed the project limit of ${MAX_PROJECT_MIDI_MAPPINGS}.`)
  }

  return {
    midiMappings: Array.from(byMappingId.values()).sort(byId),
    migratedClipIds: migrating.map((clip) => clip.id),
  }
}
