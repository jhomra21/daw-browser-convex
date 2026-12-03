import { commitProjectAction } from '~/lib/project-control-commit'
import { mappingDraft, mappingEditOf } from '~/lib/midi/midi-mapping-edit'
import type { Deps } from './exec'
import type { MidiMappingHistoryEntry } from './types'

// Replays one mapping edit through the project control path, so history shares the revision, keys and sync of a live edit.
export const applyMidiMappingEntry = async (entry: MidiMappingHistoryEntry, deps: Deps, direction: 'undo' | 'redo') => {
  const control = deps.controlClient

  if (!control) throw new Error('Control client is unavailable for MIDI mapping history.')
  const { before, after } = entry.data
  const [from, to] = direction === 'undo' ? [after, before] : [before, after]

  await commitProjectAction(control, deps.projectId, (snapshot) => {
    if (to === null) return { kind: 'midi.mapping.remove', mappingId: from?.id ?? '' }

    // Putting a record back, whether it was removed or never added yet, restores it as stored: its target may be gone by now.
    if (from === null) return { kind: 'midi.mapping.restore', mapping: to }

    return { kind: 'midi.mapping.update', mapping: mappingDraft(mappingEditOf(to), snapshot) }
  })
}
