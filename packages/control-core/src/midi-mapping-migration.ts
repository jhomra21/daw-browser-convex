import type { ProjectSnapshotV2 } from '@daw-browser/control'
import { automationRatioToValue, getAutomationParameterDescriptor, MAX_PROJECT_MIDI_MAPPINGS, projectMidiMappingsSchema, type ProjectMidiMapping } from '@daw-browser/shared'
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

const MAX_IDENTIFIER_LENGTH = 256

// 32-bit FNV-1a, base 36: a short, stable stand-in for the clip a colliding record came from.
const shortHash = (text: string) => {
  let hash = 0x811c9dc5

  for (let index = 0; index < text.length; index++) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193)

  return (hash >>> 0).toString(36)
}

const collisionId = (legacyId: string, clipId: string, attempt: number) => {
  const suffix = `~${shortHash(`${legacyId}\u0000${clipId}\u0000${attempt}`)}`

  return `${legacyId.slice(0, MAX_IDENTIFIER_LENGTH - suffix.length)}${suffix}`
}

/**
 * Converts each clip mapping's output ratios to parameter units and copies it into the project list, resolving its clip track as the target.
 * Clips are visited by ID so the result never depends on storage order. An identical record is kept once;
 * a record that reuses an ID with different content gets the ID plus a short hash of its clip (rehashed with the attempt
 * if that is taken too), cut to fit the schema's identifier limit; a retry resolves to the same ID and so finds it stored.
 * The whole result is validated against the project schema, so a collection no writer could store throws before any write.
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
        const id = attempt === 0 ? legacy.id : collisionId(legacy.id, clip.id, attempt)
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

  const migrated = Array.from(byMappingId.values()).sort(byId)
  const valid = projectMidiMappingsSchema.safeParse(migrated)

  if (!valid.success) throw new Error(`Migrating clip MIDI mappings would produce invalid project mappings: ${valid.error.message}`)

  return {
    midiMappings: migrated,
    migratedClipIds: migrating.map((clip) => clip.id),
  }
}
