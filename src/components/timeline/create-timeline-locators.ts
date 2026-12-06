import { createMemo, createSignal, type Accessor } from 'solid-js'
import type { ProjectLocator } from '@daw-browser/shared'
import { useProjectLocators } from '~/hooks/useProjectLocators'
import type { TransportControlsProps } from '~/hooks/transport-types'
import { locatorsAtSec, nextLocatorSec, previousLocatorSec } from '~/lib/locator-navigation'
import type { ProjectControlClient } from '~/lib/project-control-client'
import { commitKeyedProjectAction } from '~/lib/project-control-commit'
import type { TrackEdit } from '~/hooks/useTimelineHistory'
import { buildLocatorHistoryEntry } from '~/lib/undo/builders'
import type { HistoryEntry } from '~/lib/undo/types'

type Options = {
  projectId: Accessor<string>
  control: Accessor<ProjectControlClient>
  // A cloud project's locators from its timeline view.
  cloudLocators: Accessor<readonly ProjectLocator[] | undefined>
  canEdit: Accessor<boolean>
  pushHistory: (entry: HistoryEntry) => void
  trackEdit: TrackEdit
  playheadSec: Accessor<number>
  endSec: Accessor<number>
  locate: (sec: number) => void
  notify: (title: string, message: string) => void
}

// What the ruler needs of the locators. Each edit resolves true when it changed the project.
export type LocatorRulerModel = {
  locators: Accessor<readonly ProjectLocator[]>
  // The locator Set/Delete and the marker highlight act on: the clicked one while the playhead sits on it, else the first there.
  selected: Accessor<ProjectLocator | undefined>
  select: (locatorId: string) => void
  canEdit: Accessor<boolean>
  add: (timeSec: number) => Promise<boolean>
  move: (locator: ProjectLocator, timeSec: number) => Promise<boolean>
  rename: (locator: ProjectLocator, name: string) => Promise<boolean>
  remove: (locator: ProjectLocator) => Promise<boolean>
  // The locator whose name is being edited in place.
  renamingId: Accessor<string | undefined>
  setRenamingId: (locatorId: string | undefined) => void
}

const withName = ({ id, timeSec }: ProjectLocator, name: string): ProjectLocator => (
  name === '' ? { id, timeSec } : { id, timeSec, name }
)

// The timeline's locators: the list, its edits through project control with their undo entries, and the transport's buttons.
export const createTimelineLocators = (options: Options) => {
  const locators = useProjectLocators(options.projectId, options.cloudLocators)

  // One edit at a time: each is built from the project as the one before left it, and its history entry is recorded in commit order.
  let queue: Promise<unknown> = Promise.resolve()

  // What undo restores is the stored record the edit was built from; what redo restores is what the committed action set.
  const run = async (id: string, build: (stored: ProjectLocator | undefined) => ProjectLocator | null | undefined) => {
    if (!options.canEdit()) return false
    const projectId = options.projectId()
    let before: ProjectLocator | null = null
    let after: ProjectLocator | null = null

    try {
      const { committed } = await commitKeyedProjectAction(options.control(), projectId, (fresh) => {
        before = fresh.locators.find((locator) => locator.id === id) ?? null
        const next = build(before ?? undefined)
        after = next ?? null

        if (next === undefined) return undefined

        if (next === null) return before ? { kind: 'locator.remove', locatorId: id } : undefined

        return before ? { kind: 'locator.update', locator: next } : { kind: 'locator.add', locator: next }
      })

      if (!committed) return false

      if (JSON.stringify(before) === JSON.stringify(after)) return false
      options.pushHistory(buildLocatorHistoryEntry({ projectId, before, after }))

      return true
    } catch (cause) {
      options.notify('Locators', cause instanceof Error ? cause.message : 'The locator could not be saved.')

      return false
    }
  }

  const commit = (id: string, build: (stored: ProjectLocator | undefined) => ProjectLocator | null | undefined) => {
    const edit = options.trackEdit(queue.then(() => run(id, build)))
    queue = edit

    return edit
  }

  const add = (timeSec: number) => {
    const id = crypto.randomUUID()

    return commit(id, (stored) => stored ? undefined : { id, timeSec: Math.max(0, timeSec) })
  }

  const remove = (locator: ProjectLocator) => commit(locator.id, () => null)

  const [currentId, setCurrentId] = createSignal<string>()
  const [renamingId, setRenamingId] = createSignal<string>()

  // Derived once per playhead or list change: the markers and the transport both read it.
  const selected = createMemo(() => {
    const atPlayhead = locatorsAtSec(locators(), options.playheadSec())

    return atPlayhead.find((locator) => locator.id === currentId()) ?? atPlayhead[0]
  })

  const ruler: LocatorRulerModel = {
    locators,
    selected,
    select: setCurrentId,
    canEdit: options.canEdit,
    add,
    move: (locator, timeSec) => commit(locator.id, (stored) => stored && { ...stored, timeSec: Math.max(0, timeSec) }),
    rename: (locator, name) => commit(locator.id, (stored) => stored && withName(stored, name.trim())),
    remove,
    renamingId,
    setRenamingId,
  }

  const transport = createMemo((): TransportControlsProps['locators'] => {
    return {
      atPlayhead: selected(),
      canEdit: options.canEdit(),
      onSet: () => void add(options.playheadSec()),
      onDelete: () => {
        const target = selected()

        if (target) void remove(target)
      },
      onPrevious: () => options.locate(previousLocatorSec(locators(), options.playheadSec())),
      onNext: () => options.locate(nextLocatorSec(locators(), options.playheadSec(), options.endSec())),
    }
  })

  return { ruler, transport }
}
