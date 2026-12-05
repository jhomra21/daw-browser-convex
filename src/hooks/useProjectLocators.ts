import { replaceEqualDeep } from '@tanstack/solid-query'
import { createEffect, createMemo, createSignal, type Accessor } from 'solid-js'
import { isLocalId, projectLocatorSchema, sortProjectLocators, type ProjectLocator } from '@daw-browser/shared'
import { subscribeToLocalProjectChanges } from '~/lib/local-project-changes'
import { openLocalProjectDb } from '~/lib/local-project-db'
import { LOCATOR_ROW_KIND } from '~/lib/local-project-rows'

const NO_LOCATORS: readonly ProjectLocator[] = []

const readLocalLocators = async (projectId: string) => sortProjectLocators(
  (await (await openLocalProjectDb(projectId)).getAllFromIndex('entities', 'by-kind', LOCATOR_ROW_KIND))
    .flatMap((row) => {
      const parsed = projectLocatorSchema.safeParse(row.value)

      return parsed.success ? [parsed.data] : []
    }),
)

// The project's locators in playhead order: a cloud project's come from its timeline view, a local project's are re-read from its
// entity rows on every committed local change, so edits and undo show up.
export const useProjectLocators = (
  projectId: Accessor<string>,
  cloudLocators: Accessor<readonly ProjectLocator[] | undefined>,
): Accessor<readonly ProjectLocator[]> => {
  const [local, setLocal] = createSignal<readonly ProjectLocator[]>(NO_LOCATORS)

  createEffect(projectId, (id) => {
    setLocal(NO_LOCATORS)

    if (!isLocalId('project', id)) return
    let active = true
    let latestRead = 0

    const reload = () => {
      const current = ++latestRead

      readLocalLocators(id).then((locators) => {
        if (active && current === latestRead) setLocal(locators)
      }, (error) => {
        console.error('[Timeline] reading the local locators failed', error)
      })
    }

    reload()
    const unsubscribe = subscribeToLocalProjectChanges(id, reload)

    return () => {
      active = false
      unsubscribe()
    }
  })

  // The same list delivered again is not a change: keeping the array lets a consumer skip work.
  return createMemo(
    () => isLocalId('project', projectId()) ? local() : sortProjectLocators(cloudLocators() ?? NO_LOCATORS),
    { equals: (previous, next) => replaceEqualDeep(previous, next) === previous },
  )
}
