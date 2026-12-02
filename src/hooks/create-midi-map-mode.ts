import { createEffect, createMemo, createSignal, onCleanup, onSettled, type Accessor } from 'solid-js'
import type { ControlActionV1 } from '@daw-browser/control'
import type { ProjectMidiMapping } from '@daw-browser/shared'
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
import { commitMappingAction } from '~/lib/midi/midi-mapping-commit'
import type { MidiInputEvent } from '~/lib/midi/midi-input'
import { createProjectControlClient } from '~/lib/project-control-client'
import { buildMidiMappingHistoryEntry } from '~/lib/undo/builders'
import type { HistoryEntry } from '~/lib/undo/types'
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
  setRange: (mapping: ProjectMidiMapping, range: Pick<ProjectMidiMapping, 'outputMin' | 'outputMax'>) => Promise<void>
  remove: (mapping: ProjectMidiMapping) => Promise<void>
  refresh: () => Promise<void>
}

type Options = {
  projectId: Accessor<string>
  userId: Accessor<string>
  midi: { subscribe: (subscriber: (event: MidiInputEvent) => void) => () => void }
  pushHistory: (entry: HistoryEntry) => void
  // Counts the undos and redos that replayed a mapping edit, so the Mapping Browser reads the stored mappings again.
  replays: Accessor<number>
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

  const deselect = () => {
    setSelected(undefined)
    setAnchor(undefined)
  }

  const exit = () => {
    setActive(false)
    deselect()
  }

  const refresh = async () => {
    const projectId = options.projectId()

    try {
      const snapshot = await control().snapshotV2()

      if (projectId === options.projectId()) setRows(mappingRows(snapshot))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The MIDI mappings could not be read.')
    }
  }

  // The edit and its history entry: what undo restores is the stored record from before the edit.
  const commit = async (before: ProjectMidiMapping | null, id: string, build: Parameters<typeof commitMappingAction>[2]) => {
    const projectId = options.projectId()
    setError(undefined)

    try {
      const snapshot = await commitMappingAction(control(), projectId, build)
      const after = snapshot.midiMappings.find((mapping) => mapping.id === id) ?? null

      if (JSON.stringify(before) !== JSON.stringify(after)) {
        options.pushHistory(buildMidiMappingHistoryEntry({ projectId, before, after }))
      }

      if (projectId === options.projectId()) setRows(mappingRows(snapshot))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The MIDI mapping could not be saved.')
      await refresh()
    }
  }

  const replace = (mapping: ProjectMidiMapping, next: ProjectMidiMapping) => commit(
    mapping,
    mapping.id,
    (snapshot): ControlActionV1 => ({ kind: 'midi.mapping.update', mapping: mappingDraft(mappingEditOf(next), snapshot) }),
  )

  createEffect(
    () => [active(), options.projectId()],
    () => deselect(),
  )

  createEffect(
    () => active() ? [options.projectId(), options.replays()] : undefined,
    (key) => {
      if (key) void refresh()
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

      if (edit) void commit(null, id, (snapshot) => ({ kind: 'midi.mapping.add', mapping: mappingDraft(edit, snapshot) }))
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
    setRange: (mapping, range) => replace(mapping, { ...mapping, ...range }),
    remove: (mapping) => commit(mapping, mapping.id, () => ({ kind: 'midi.mapping.remove', mappingId: mapping.id })),
    refresh,
  }
}
