import { createMemo, type Accessor } from 'solid-js'
import type { ProjectLocator } from '@daw-browser/shared'
import { useProjectLocators } from '~/hooks/useProjectLocators'
import type { TransportControlsProps } from '~/hooks/transport-types'
import { locatorAtSec, nextLocatorSec, previousLocatorSec } from '~/lib/locator-navigation'
import type { ProjectControlClient } from '~/lib/project-control-client'
import { commitProjectAction } from '~/lib/project-control-commit'
import { buildLocatorHistoryEntry } from '~/lib/undo/builders'
import type { HistoryEntry } from '~/lib/undo/types'

type Options = {
  projectId: Accessor<string>
  control: Accessor<ProjectControlClient>
  // A cloud project's locators from its timeline view.
  cloudLocators: Accessor<readonly ProjectLocator[] | undefined>
  canEdit: Accessor<boolean>
  pushHistory: (entry: HistoryEntry) => void
  playheadSec: Accessor<number>
  endSec: Accessor<number>
  locate: (sec: number) => void
  notify: (title: string, message: string) => void
}

// What the ruler needs of the locators. Each edit resolves true when it changed the project.
export type LocatorRulerModel = {
  locators: Accessor<readonly ProjectLocator[]>
  canEdit: Accessor<boolean>
  add: (timeSec: number) => Promise<boolean>
  move: (locator: ProjectLocator, timeSec: number) => Promise<boolean>
  rename: (locator: ProjectLocator, name: string) => Promise<boolean>
  remove: (locator: ProjectLocator) => Promise<boolean>
}

const withName = ({ id, timeSec }: ProjectLocator, name: string): ProjectLocator => (
  name === '' ? { id, timeSec } : { id, timeSec, name }
)

// The timeline's locators: the list, its edits through project control with their undo entries, and the transport's buttons.
export const createTimelineLocators = (options: Options) => {
  const locators = useProjectLocators(options.projectId, options.cloudLocators)

  // What undo restores is the stored record from before the edit, read when the action is built.
  const commit = async (id: string, build: (stored: ProjectLocator | undefined) => ProjectLocator | null | undefined) => {
    if (!options.canEdit()) return false
    const projectId = options.projectId()
    let before: ProjectLocator | null = null

    try {
      const snapshot = await commitProjectAction(options.control(), projectId, (fresh) => {
        before = fresh.locators.find((locator) => locator.id === id) ?? null
        const next = build(before ?? undefined)

        if (next === undefined) return undefined

        if (next === null) return before ? { kind: 'locator.remove', locatorId: id } : undefined

        return before ? { kind: 'locator.update', locator: next } : { kind: 'locator.add', locator: next }
      })

      const after = snapshot.locators.find((locator) => locator.id === id) ?? null

      if (JSON.stringify(before) === JSON.stringify(after)) return false
      options.pushHistory(buildLocatorHistoryEntry({ projectId, before, after }))

      return true
    } catch (cause) {
      options.notify('Locators', cause instanceof Error ? cause.message : 'The locator could not be saved.')

      return false
    }
  }

  const add = (timeSec: number) => {
    const id = crypto.randomUUID()

    return commit(id, (stored) => stored ? undefined : { id, timeSec: Math.max(0, timeSec) })
  }

  const remove = (locator: ProjectLocator) => commit(locator.id, () => null)

  const ruler: LocatorRulerModel = {
    locators,
    canEdit: options.canEdit,
    add,
    move: (locator, timeSec) => commit(locator.id, (stored) => stored && { ...stored, timeSec: Math.max(0, timeSec) }),
    rename: (locator, name) => commit(locator.id, (stored) => stored && withName(stored, name.trim())),
    remove,
  }

  const transport = createMemo((): TransportControlsProps['locators'] => {
    const atPlayhead = locatorAtSec(locators(), options.playheadSec())

    return {
      atPlayhead,
      canEdit: options.canEdit(),
      onSet: () => void add(options.playheadSec()),
      onDelete: () => { if (atPlayhead) void remove(atPlayhead) },
      onPrevious: () => options.locate(previousLocatorSec(locators(), options.playheadSec())),
      onNext: () => options.locate(nextLocatorSec(locators(), options.playheadSec(), options.endSec())),
    }
  })

  return { ruler, transport }
}
