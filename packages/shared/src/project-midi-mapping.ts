import { z } from 'zod'
import { midiMappingSourceSchema, midiNoteSchema } from './midi'

export const MAX_PROJECT_MIDI_MAPPINGS = 1_000

const identifierSchema = z.string().min(1).max(256)

export const projectMidiMappingSourceSchema = z.discriminatedUnion('kind', [
  ...midiMappingSourceSchema.options,
  z.object({
    kind: z.literal('note'),
    pitch: midiNoteSchema.shape.pitch,
    channel: midiNoteSchema.shape.channel,
  }).strict(),
])

const targetFields = {
  processorInstanceId: identifierSchema.optional(),
  parameterId: identifierSchema,
}

/** `parameterId` is the automation parameter ID; a VST3 parameter is `vst3:<instance>:<id>`. */
export const projectMidiMappingTargetSchema = z.union([
  z.object({ trackId: identifierSchema, ...targetFields }).strict(),
  z.object({ master: z.literal(true), ...targetFields }).strict(),
])

/** Outputs may be inverted (`outputMin > outputMax`); any number of mappings may share a source or a target. */
export const projectMidiMappingSchema = z.object({
  id: identifierSchema,
  source: projectMidiMappingSourceSchema,
  target: projectMidiMappingTargetSchema,
  outputMin: z.number().finite(),
  outputMax: z.number().finite(),
}).strict()

export const projectMidiMappingsSchema = z.array(projectMidiMappingSchema)
  .max(MAX_PROJECT_MIDI_MAPPINGS)
  .refine(
    (mappings) => new Set(mappings.map((mapping) => mapping.id)).size === mappings.length,
    'Project MIDI mapping IDs must be unique.',
  )

export type ProjectMidiMappingSource = z.infer<typeof projectMidiMappingSourceSchema>

export type ProjectMidiMappingTarget = z.infer<typeof projectMidiMappingTargetSchema>

export type ProjectMidiMapping = z.infer<typeof projectMidiMappingSchema>
