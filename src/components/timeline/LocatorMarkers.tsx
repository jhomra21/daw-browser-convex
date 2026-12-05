import { createEffect, createSignal, onCleanup, onSettled, Show, type Component } from 'solid-js'
import type { ProjectLocator } from '@daw-browser/shared'
import type { LocatorRulerModel } from './create-timeline-locators'
import type { TimelineContextMenuItem } from './context-menu/timeline-context-menu'

type MenuTarget = { sec: number; locatorId: string | undefined }

// The scrub area's context menu: Add Locator where it was opened, or Rename and Delete on a locator.
export const locatorMenuItems = (
  model: LocatorRulerModel,
  target: MenuTarget | undefined,
  snap: (sec: number) => number,
  rename: (locatorId: string) => void,
): TimelineContextMenuItem[] => {
  const disabled = !model.canEdit()
  const locator = model.locators().find((entry) => entry.id === target?.locatorId)

  if (locator) {
    return [
      { kind: 'item', label: 'Rename', disabled, onSelect: () => rename(locator.id) },
      { kind: 'item', label: 'Delete', disabled, onSelect: () => void model.remove(locator) },
    ]
  }

  if (!target) return []

  return [{ kind: 'item', label: 'Add Locator', disabled, onSelect: () => void model.add(snap(target.sec)) }]
}

const LocatorNameInput: Component<{ name: string; onDone: (name: string | undefined) => void }> = (props) => {
  let input: HTMLInputElement | undefined
  let finished = false

  const finish = (name: string | undefined) => {
    if (finished) return
    finished = true
    props.onDone(name)
  }

  // The name seeds the draft once; a stored change to the locator must not overwrite what is being typed.
  onSettled(() => {
    if (input) input.value = props.name
    input?.focus()
    input?.select()
  })

  return (
    <input
      ref={(element) => { input = element }}
      type="text"
      aria-label="Locator name"
      class="h-4 w-24 border border-primary bg-timeline-surface px-1 text-2xs text-foreground outline-none"
      onPointerDown={(event) => event.stopPropagation()}
      onDblClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation()

        if (event.key === 'Enter') {
          event.preventDefault()
          finish(event.currentTarget.value)
        } else if (event.key === 'Escape') {
          event.preventDefault()
          finish(undefined)
        }
      }}
      onBlur={(event) => finish(event.currentTarget.value)}
    />
  )
}

type LocatorMarkerProps = {
  locator: ProjectLocator
  model: LocatorRulerModel
  timeToX: (sec: number) => number
  selected: boolean
  renaming: boolean
  // The change of time a drag of this many client pixels is.
  deltaSec: (fromClientX: number, toClientX: number) => number
  snap: (sec: number) => number
  onLocate: (sec: number) => void
  onRename: (renaming: boolean) => void
}

const DRAG_THRESHOLD_PX = 3

// A locator in the scrub area. A click locates the playhead; a drag moves it, committing once on release.
export const LocatorMarker: Component<LocatorMarkerProps> = (props) => {
  const [previewSec, setPreviewSec] = createSignal<number>()
  let startClientX = 0
  let moved = false
  let listening = false

  // The marker is kept across edits to its locator, so a drag's preview ends when the stored time arrives; a refused or unchanged edit ends it below.
  createEffect(() => props.locator.timeSec, () => { if (!listening) setPreviewSec(undefined) })

  const activate = () => {
    props.model.select(props.locator.id)
    props.onLocate(props.locator.timeSec)
  }

  const stopListening = () => {
    if (!listening) return
    listening = false
    window.removeEventListener('pointermove', onPointerMove)
    window.removeEventListener('pointerup', onPointerUp)
    window.removeEventListener('pointercancel', cancel)
    window.removeEventListener('keydown', onKeyDown, true)
  }

  const cancel = () => {
    stopListening()
    setPreviewSec(undefined)
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    cancel()
  }

  const onPointerMove = (event: PointerEvent) => {
    if (!props.model.canEdit()) return

    if (!moved && Math.abs(event.clientX - startClientX) < DRAG_THRESHOLD_PX) return
    moved = true
    setPreviewSec(Math.max(0, props.snap(props.locator.timeSec + props.deltaSec(startClientX, event.clientX))))
  }

  const onPointerUp = () => {
    stopListening()
    const target = previewSec()

    if (!moved || target === undefined) {
      activate()

      return
    }

    void props.model.move(props.locator, target).then((changed) => { if (!changed) setPreviewSec(undefined) })
  }

  const onPointerDown = (event: PointerEvent) => {
    event.stopPropagation()

    if (event.button !== 0 || props.renaming) return
    startClientX = event.clientX
    moved = false
    listening = true
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', cancel)
    window.addEventListener('keydown', onKeyDown, true)
  }

  onCleanup(stopListening)

  return (
    <div
      data-locator-id={props.locator.id}
      data-selected={props.selected ? '' : undefined}
      role="button"
      tabindex={0}
      data-timeline-keyboard-local="true"
      data-timeline-keyboard-space="local"
      aria-label={`Locator ${props.locator.name ?? ''}`.trim()}
      class={[
        'absolute bottom-0 z-10 flex h-4 min-w-3 cursor-pointer items-center border-l-2 border-primary pl-1 text-2xs text-foreground select-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary',
        props.selected ? 'bg-primary/25' : 'bg-timeline-surface/80',
      ]}
      style={{ left: `${props.timeToX(previewSec() ?? props.locator.timeSec)}px` }}
      onPointerDown={onPointerDown}
      onDblClick={() => { if (props.model.canEdit()) props.onRename(true) }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') activate()
        else if ((event.key === 'Delete' || event.key === 'Backspace') && props.model.canEdit()) void props.model.remove(props.locator)
        else return
        event.preventDefault()
        event.stopPropagation()
      }}
    >
      <Show
        when={props.renaming}
        fallback={<span class="max-w-32 truncate pr-1">{props.locator.name}</span>}
      >
        <LocatorNameInput
          name={props.locator.name ?? ''}
          onDone={(name) => {
            props.onRename(false)

            if (name !== undefined) void props.model.rename(props.locator, name)
          }}
        />
      </Show>
    </div>
  )
}
