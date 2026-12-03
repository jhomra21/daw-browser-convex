import { replaceEqualDeep } from '@tanstack/solid-query'
import { createEffect, createMemo, createSignal, type Accessor } from 'solid-js'
import { isLocalId, projectMidiMappingsSchema, type ProjectMidiMapping } from '@daw-browser/shared'
import { subscribeToLocalProjectChanges } from '~/lib/local-project-changes'
import { loadLocalProjectState } from '~/lib/local-project-state'
import { LOCAL_MIDI_MAPPINGS_KEY } from '~/lib/local-control/local-control-midi-mappings'

const NO_MAPPINGS: readonly ProjectMidiMapping[] = []

// The project's MIDI mappings: a cloud project's come from its timeline view, a local project's are re-read from its project
// state on every committed local change, so edits, undo and track deletion show up.
export const useProjectMidiMappings = (
  projectId: Accessor<string>,
  cloudMappings: Accessor<readonly ProjectMidiMapping[] | undefined>,
): Accessor<readonly ProjectMidiMapping[]> => {
  const [local, setLocal] = createSignal<readonly ProjectMidiMapping[]>(NO_MAPPINGS)

  createEffect(projectId, (id) => {
    setLocal(NO_MAPPINGS)

    if (!isLocalId('project', id)) return
    let active = true
    let latestRead = 0

    const reload = () => {
      const current = ++latestRead

      loadLocalProjectState<unknown>(id, LOCAL_MIDI_MAPPINGS_KEY).then((stored) => {
        if (!active || current !== latestRead) return
        const parsed = projectMidiMappingsSchema.safeParse(stored ?? [])
        setLocal(parsed.success ? parsed.data : NO_MAPPINGS)
      }, (error) => {
        console.error('[Timeline] reading the local MIDI mappings failed', error)
      })
    }

    reload()
    const unsubscribe = subscribeToLocalProjectChanges(id, reload)

    return () => {
      active = false
      unsubscribe()
    }
  })

  // A write elsewhere in the project, or the same list delivered again, is not a change to the mappings: replacing them ends the
  // router's note toggles and the pending saves of mapped moves.
  return createMemo(
    () => isLocalId('project', projectId()) ? local() : cloudMappings() ?? NO_MAPPINGS,
    { equals: (previous, next) => replaceEqualDeep(previous, next) === previous },
  )
}
