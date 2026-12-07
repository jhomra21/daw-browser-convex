import { createEffect, createMemo, createSignal, deep, onCleanup, onSettled, type Accessor } from 'solid-js'
import type { ControlActionV1 } from '@daw-browser/control'
import { isLocalId, type ProjectMidiMapping } from '@daw-browser/shared'
import { convexApi, convexClient } from '~/lib/convex'
import {
  learnedMappingEdit,
  learnedMappingSource,
  mappingDraft,
  mappingEditOf,
  mappingRows,
  type MapTarget,
  type MappingRow,
} from '~/lib/midi/midi-mapping-edit'
import { subscribeToLocalProjectChanges } from '~/lib/local-project-changes'
import { commitProjectAction } from '~/lib/project-control-commit'
import type { MidiInputEvent } from '~/lib/midi/midi-input'
import { createProjectControlClient } from '~/lib/project-control-client'
import type { ProjectControlClient } from '~/lib/project-control-client'
import { buildMidiMappingHistoryEntry } from '~/lib/undo/builders'
import type { HistoryEntry } from '~/lib/undo/types'
import type { TrackEdit } from './useTimelineHistory'
import { isDesktopRenderer } from '~/lib/runtime'

export type MidiMapMode = {
  active: Accessor<boolean>
  toggle: () => void
  selected: Accessor<MapTarget | undefined>
  // The control element the user picked, so it can show it is the one waiting for a MIDI message.
  anchor: Accessor<Element | undefined>
  setAnchor: (element: Element | undefined) => void
  // Picks a control while Map Mode is on. Returns false when it is off, so the click keeps its normal job.
  select: (target: MapTarget) => boolean
  rows: Accessor<MappingRow[]>
  error: Accessor<string | undefined>
  // Changes the endpoint(s) given on the stored record as it is now; the other endpoint is whatever the project holds.
  setRange: (mapping: ProjectMidiMapping, range: Partial<Pick<ProjectMidiMapping, 'outputMin' | 'outputMax'>>) => Promise<void>
  remove: (mapping: ProjectMidiMapping) => Promise<void>
  refresh: () => Promise<void>
}

// The rows a mapping snapshot reads; the query layer rewrites them in place.
export type CloudMappingView = { midiMappings: unknown; tracks: unknown; effects: unknown }

type Options = {
  projectId: Accessor<string>
  userId: Accessor<string>
  midi: { subscribe: (subscriber: (event: MidiInputEvent) => void) => () => void }
  pushHistory: (entry: HistoryEntry) => void
  trackEdit: TrackEdit
  control?: Accessor<ProjectControlClient>
  // Counts the undos and redos that replayed a mapping edit, so the Mapping Browser reads the stored mappings again.
  replays: Accessor<number>
  // A cloud project's live data: it changes when a collaborator edits a mapping or deletes what one targets.
  cloudView?: Accessor<CloudMappingView | undefined>
}

const retainUnchangedMappingRows = (rows: MappingRow[], previous: MappingRow[]) => {
  const previousById = new Map(previous.map((row) => [row.mapping.id, row]))

  return rows.map((row) => {
    const prior = previousById.get(row.mapping.id)

    return prior
      && prior.path === row.path
      && prior.name === row.name
      && prior.resolved === row.resolved
      && JSON.stringify(prior.mapping) === JSON.stringify(row.mapping)
      ? prior
      : row
  })
}


// Project-wide MIDI Map Mode: pick a control, send the next message, and the mapping is committed through project control.
export const createMidiMapMode = (options: Options): MidiMapMode => {
  const [active, setActive] = createSignal(false)
  const [selected, setSelected] = createSignal<MapTarget>()
  const [anchor, setAnchor] = createSignal<Element>()
  const [rows, setRows] = createSignal<MappingRow[]>([])
  const [error, setError] = createSignal<string>()

  const control = createMemo(() => createProjectControlClient({
    projectId: options.projectId(),
    userId: options.userId(),
    convexClient,
    convexApi,
  }))

  const readControl = () => options.control?.() ?? control()

  const deselect = () => {
    setSelected(undefined)
    setAnchor(undefined)
  }

  const exit = () => {
    setActive(false)
    deselect()
  }

  let latestRefresh = 0

  const refreshRows = async (retainUnchanged: boolean) => {
    const projectId = options.projectId()
    const current = ++latestRefresh

    try {
      const snapshot = await readControl().snapshotV2()

      if (projectId === options.projectId() && current === latestRefresh) {
        const next = mappingRows(snapshot)
        setRows(retainUnchanged ? (previous) => retainUnchangedMappingRows(next, previous) : next)
      }
    } catch (cause) {
      if (projectId === options.projectId() && current === latestRefresh) {
        setError(cause instanceof Error ? cause.message : 'The MIDI mappings could not be read.')
      }
    }
  }

  const refresh = () => refreshRows(false)

  // The edit and its history entry: what undo restores is the stored record from before the edit.
  const commit = (id: string, build: Parameters<typeof commitProjectAction>[2]) => options.trackEdit((async () => {
    const projectId = options.projectId()
    let before: ProjectMidiMapping | null = null
    setError(undefined)

    try {
      const snapshot = await commitProjectAction(readControl(), projectId, (fresh) => {
        before = fresh.midiMappings.find((mapping) => mapping.id === id) ?? null

        return build(fresh)
      })

      const after = snapshot.midiMappings.find((mapping) => mapping.id === id) ?? null

      if (JSON.stringify(before) !== JSON.stringify(after)) {
        options.pushHistory(buildMidiMappingHistoryEntry({ projectId, before, after }))
      }

      if (projectId === options.projectId()) {
        setRows((previous) => retainUnchangedMappingRows(mappingRows(snapshot), previous))
      }
    } catch (cause) {
      if (projectId === options.projectId()) {
        setError(cause instanceof Error ? cause.message : 'The MIDI mapping could not be saved.')
        await refresh()
      }
    }
  })())

  const replace = (mapping: ProjectMidiMapping, range: Parameters<MidiMapMode['setRange']>[1]) => commit(
    mapping.id,
    (snapshot): ControlActionV1 | undefined => {
      const stored = snapshot.midiMappings.find((entry) => entry.id === mapping.id)

      return stored && { kind: 'midi.mapping.update', mapping: mappingDraft(mappingEditOf({ ...stored, ...range }), snapshot) }
    },
  )

  // A local project has no live query: its own committed changes are the signal that its mappings or their targets moved.
  const [localChanges, setLocalChanges] = createSignal(0)

  createEffect(
    () => active() && isLocalId('project', options.projectId()) ? options.projectId() : undefined,
    (id) => id ? subscribeToLocalProjectChanges(id, () => setLocalChanges((count) => count + 1)) : undefined,
  )

  createEffect(
    () => [active(), options.projectId()],
    () => deselect(),
  )

  createEffect(
    () => {
      if (!active()) return undefined

      const cloudView = options.cloudView?.()

      if (cloudView) {
        deep(cloudView.midiMappings)
        deep(cloudView.tracks)
        deep(cloudView.effects)
      }

      return [options.projectId(), options.replays(), localChanges()]
    },
    (key) => {
      if (key) void refreshRows(true)
    },
  )

  // The first source-capable message of a waiting control becomes its mapping; a burst of messages arrives before the selection is cleared.
  const learnFor = (target: MapTarget) => {
    let waiting = true

    return (event: MidiInputEvent) => {
      const source = learnedMappingSource(event)

      if (!waiting || !source) return
      waiting = false
      deselect()
      const id = crypto.randomUUID()
      const edit = learnedMappingEdit(id, source, target)

      if (edit) void commit(id, (snapshot) => ({ kind: 'midi.mapping.add', mapping: mappingDraft(edit, snapshot) }))
      else setError('This control cannot be mapped.')
    }
  }

  createEffect(
    () => active() ? selected() : undefined,
    (target) => target && options.midi.subscribe(learnFor(target)),
  )

  const onKeyDown = (event: KeyboardEvent) => {
    if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.code === 'KeyM') {
      if (isDesktopRenderer()) return
      event.preventDefault()

      if (active()) exit()
      else setActive(true)

      return
    }

    if (event.key === 'Escape' && active() && !(event.target instanceof HTMLInputElement)) exit()
  }

  onSettled(() => window.addEventListener('keydown', onKeyDown, { capture: true }))
  onCleanup(() => window.removeEventListener('keydown', onKeyDown, { capture: true }))

  return {
    active,
    toggle: () => (active() ? exit() : setActive(true)),
    selected,
    anchor,
    setAnchor,
    select: (target) => {
      if (!active()) return false
      setSelected(target)
      setAnchor(undefined)

      return true
    },
    rows,
    error,
    setRange: replace,
    remove: (mapping) => commit(mapping.id, () => ({ kind: 'midi.mapping.remove', mappingId: mapping.id })),
    refresh,
  }
}
