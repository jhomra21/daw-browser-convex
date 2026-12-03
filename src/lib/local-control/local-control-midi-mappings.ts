import type { ProjectMidiMapping } from '@daw-browser/shared'
import type { LocalProjectStateRow } from '~/lib/local-project-db'

// Project MIDI mappings are one project-wide record, stored beside bpm and loop in the local project state.
export const LOCAL_MIDI_MAPPINGS_KEY = 'midi-mappings'

export const localMidiMappingsRow = (
  mappings: readonly ProjectMidiMapping[],
  updatedAt: number,
): LocalProjectStateRow => ({ key: LOCAL_MIDI_MAPPINGS_KEY, value: mappings, updatedAt })

// A request can map a track or processor it creates itself; those mappings store the real IDs once they exist.
export const materializeMidiMappingIds = (
  mappings: readonly ProjectMidiMapping[],
  ids: ReadonlyMap<string, string>,
  instanceIds: ReadonlyMap<string, string>,
): ProjectMidiMapping[] => mappings.map((mapping) => {
  const target = { ...mapping.target }

  if ('trackId' in target) target.trackId = ids.get(target.trackId) ?? target.trackId

  if (target.processorInstanceId !== undefined) {
    target.processorInstanceId = instanceIds.get(target.processorInstanceId) ?? target.processorInstanceId
  }

  return { ...mapping, target }
})
