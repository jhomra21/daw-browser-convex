import { createMemo, createSignal, type Component, For, Show, onCleanup } from 'solid-js'
import { ARRANGEMENT_OVERVIEW_HEIGHT, RULER_HEIGHT, gridStepSec, quantizeSecToGrid } from '~/lib/timeline-utils'
import { formatBarsBeatsSixteenths } from '~/lib/musical-time-format'
import { nudgeLoopRegion, resizeLoopRegionEnd, stepPlayheadSec } from '~/lib/timeline-keyboard-navigation'
import { musicalBarLabelAtTime, selectTimelineGridIntervals } from '~/lib/timeline-view'
import { timelineGridPhasePx } from '~/lib/timeline-grid-phase'
import { isKeyboardEventOwnedByOverlay } from '~/lib/keyboard-event-target'
import { collectTimelineMarkerIndices } from '~/lib/timeline-marker-indices'
import { locatorAtSec } from '~/lib/locator-navigation'
import type { TimeSignature } from '@daw-browser/timeline-core/types'
import TimelineContextMenu from './context-menu/timeline-context-menu'
import type { LocatorRulerModel } from './create-timeline-locators'
import { LocatorMarker, locatorMenuItems } from './LocatorMarkers'

type TimelineRulerProps = {
  durationSec: number
  bpm: number
  denom: number
  timeSignature: TimeSignature
  gridEnabled: boolean
  pixelsPerSecond: number
  visibleRange: { startSec: number; endSec: number }
  viewportWidthPx: number
  timeToX: (timeSec: number) => number
  xToTime: (x: number) => number
  onPointerDown: (e: PointerEvent) => void
  loopEnabled?: boolean
  loopStartSec?: number
  loopEndSec?: number
  onSetLoopRegion?: (startSec: number, endSec: number) => void
  playheadSec?: number
  onLocatePlayhead?: (sec: number) => void
  locators?: LocatorRulerModel
}

const formatTimeInterval = (seconds: number) => {
  if (seconds < 0.001) return `${Math.round(seconds * 1_000_000)}µs`

  if (seconds < 1) return `${Math.round(seconds * 1_000)}ms`

  return `${seconds}s`
}

const TimelineRuler: Component<TimelineRulerProps> = (props) => {
  const intervals = createMemo(() => selectTimelineGridIntervals(
    props.pixelsPerSecond,
    props.bpm,
    props.denom,
    props.gridEnabled,
    props.timeSignature,
  ))

  const barStepPx = () => Math.max(0.5, intervals().majorSec * props.pixelsPerSecond)

  const rulerWidthPx = () => Math.max(0, props.viewportWidthPx)
  const [loopPreview, setLoopPreview] = createSignal<{ startSec: number; endSec: number }>()
  const loopStartPx = () => Math.max(0, props.timeToX(loopPreview()?.startSec ?? props.loopStartSec ?? 0))
  const loopEndPx = () => Math.min(rulerWidthPx(), Math.max(loopStartPx(), props.timeToX(loopPreview()?.endSec ?? props.loopEndSec ?? 0)))
  const loopWidthPx = () => Math.max(0, loopEndPx() - loopStartPx())
  const showLoop = () => props.loopEnabled && loopWidthPx() > 1

  let rootEl: HTMLDivElement | null = null
  let dragging = false
  let dragMode: 'none' | 'resize-start' | 'resize-end' | 'create' | 'move' = 'none'
  let dragStartSec = 0
  let dragLoopLen = 0
  let dragOffsetFromStart = 0
  let listenersAttached = false

  const detachPointerListeners = () => {
    if (!listenersAttached) return
    window.removeEventListener('pointermove', onPointerMove)
    window.removeEventListener('pointerup', onPointerUp)
    window.removeEventListener('pointercancel', onPointerCancel)
    window.removeEventListener('keydown', onKeyDown, true)
    window.removeEventListener('blur', onBlur)
    listenersAttached = false
  }

  const finishGesture = () => {
    dragging = false
    dragMode = 'none'
    setLoopPreview(undefined)
    detachPointerListeners()
  }

  const cancelGesture = () => {
    if (!dragging) return
    finishGesture()
  }

  const onPointerCancel = () => cancelGesture()

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return

    if (isKeyboardEventOwnedByOverlay(event)) return
    event.preventDefault()
    event.stopPropagation()
    cancelGesture()
  }

  const onBlur = () => cancelGesture()

  const attachPointerListeners = () => {
    if (listenersAttached) return
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerCancel)
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('blur', onBlur)
    listenersAttached = true
  }

  const clientXToSecLocal = (clientX: number) => {
    const rect = rootEl?.getBoundingClientRect()

    if (!rect) return 0
    const x = clientX - rect.left

    return props.xToTime(x)
  }

  const onPointerMove = (e: PointerEvent) => {
    if (!dragging || dragMode === 'none') return

    if (!props.loopEnabled) {
      cancelGesture()

      return
    }

    const sec = clientXToSecLocal(e.clientX)

    if (!props.onSetLoopRegion) return

    if (dragMode === 'create') {
      let s = Math.min(dragStartSec, sec)
      let ed = Math.max(dragStartSec, sec)

      if (props.gridEnabled) {
        s = quantizeSecToGrid(s, props.bpm, props.denom, 'round')
        ed = quantizeSecToGrid(ed, props.bpm, props.denom, 'round')
      }

      setLoopPreview({ startSec: s, endSec: Math.max(s + 0.05, ed) })

      return
    }

    const curStart = props.loopStartSec ?? 0
    const curEnd = props.loopEndSec ?? 0

    if (dragMode === 'resize-start') {
      let nextStart = Math.min(sec, curEnd - 0.05)

      if (props.gridEnabled) nextStart = quantizeSecToGrid(nextStart, props.bpm, props.denom, 'round')
      setLoopPreview({ startSec: nextStart, endSec: curEnd })
    } else if (dragMode === 'resize-end') {
      let nextEnd = Math.max(sec, curStart + 0.05)

      if (props.gridEnabled) nextEnd = quantizeSecToGrid(nextEnd, props.bpm, props.denom, 'round')
      setLoopPreview({ startSec: curStart, endSec: nextEnd })
    } else if (dragMode === 'move') {
      const length = dragLoopLen > 0 ? dragLoopLen : Math.max(0.05, (props.loopEndSec ?? 0) - (props.loopStartSec ?? 0))
      let nextStart = sec - dragOffsetFromStart

      if (props.gridEnabled) nextStart = quantizeSecToGrid(nextStart, props.bpm, props.denom, 'round')
      nextStart = Math.max(0, Math.min(nextStart, (props.durationSec || 0) - length))
      const nextEnd = nextStart + length
      setLoopPreview({ startSec: nextStart, endSec: nextEnd })
    }
  }

  const onPointerUp = () => {
    if (!dragging) return
    const committed = loopPreview()

    // Only the released brace reaches persistence and the playback observer.
    if (committed) props.onSetLoopRegion?.(committed.startSec, committed.endSec)
    finishGesture()
  }

  const onLocalPointerDown = (e: PointerEvent) => {
    // A secondary press opens the locator menu; it must not also scrub.
    if (props.locators && e.button !== 0) return

    // Defer to scrub handler if we lack a loop setter or click is in lower half
    const rect = rootEl?.getBoundingClientRect()
    const inTopHalf = rect ? (e.clientY - rect.top) <= (RULER_HEIGHT / 2) : true

    if (!props.onSetLoopRegion || !inTopHalf || !props.loopEnabled) { props.onPointerDown?.(e);

 return }

    if (e.button !== 0) { props.onPointerDown?.(e);

 return }

    const sec = clientXToSecLocal(e.clientX)
    const startPx = loopStartPx()
    const endPx = loopEndPx()
    const xPx = props.timeToX(sec)
    const near = 6 // px threshold for grabbing edges
    const hasLoop = props.loopEnabled && (props.loopEndSec ?? 0) - (props.loopStartSec ?? 0) > 0.05

    if (hasLoop && Math.abs(xPx - startPx) <= near) {
      dragging = true; dragMode = 'resize-start'; e.preventDefault(); e.stopPropagation()
    } else if (hasLoop && Math.abs(xPx - endPx) <= near) {
      dragging = true; dragMode = 'resize-end'; e.preventDefault(); e.stopPropagation()
    } else if (hasLoop && xPx > startPx && xPx < endPx) {
      dragging = true; dragMode = 'move'; e.preventDefault(); e.stopPropagation()
      dragLoopLen = (props.loopEndSec ?? 0) - (props.loopStartSec ?? 0)
      dragOffsetFromStart = sec - (props.loopStartSec ?? 0)
    } else {
      dragging = true; dragMode = 'create'; dragStartSec = sec; e.preventDefault(); e.stopPropagation()
      // Initialize a minimal loop so feedback is visible immediately
      setLoopPreview({ startSec: sec, endSec: sec + 0.1 })
    }

    attachPointerListeners()
  }

  // Cursor feedback for edges and move area in top half
  const onLocalPointerMove = (e: PointerEvent) => {
    if (!rootEl) return
    const rect = rootEl.getBoundingClientRect()
    const inTopHalf = (e.clientY - rect.top) <= (RULER_HEIGHT / 2)

    if (!inTopHalf || !props.loopEnabled) { rootEl.style.cursor = '' ;

 return }

    const sec = clientXToSecLocal(e.clientX)
    const xPx = props.timeToX(sec)
    const startPx = loopStartPx()
    const endPx = loopEndPx()
    const near = 6
    const hasLoop = props.loopEnabled && (props.loopEndSec ?? 0) - (props.loopStartSec ?? 0) > 0.05

    if (hasLoop && (Math.abs(xPx - startPx) <= near || Math.abs(xPx - endPx) <= near)) {
      rootEl.style.cursor = 'ew-resize'
    } else if (hasLoop && xPx > startPx && xPx < endPx) {
      rootEl.style.cursor = 'move'
    } else {
      rootEl.style.cursor = ''
    }
  }

  const onLocalPointerLeave = () => {
    if (rootEl) rootEl.style.cursor = ''
  }

  const playheadSec = () => props.playheadSec ?? 0
  // The handle follows the playhead but stays inside the ruler, so focusing it never scrolls the arrangement.
  const playheadHandleLeftPx = () => Math.min(Math.max(0, props.timeToX(playheadSec()) - 6), Math.max(0, rulerWidthPx() - 12))

  const keyDirection = (event: KeyboardEvent) => (
    event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : undefined
  )

  const onPlayheadKeyDown = (event: KeyboardEvent, locate: (sec: number) => void) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    const direction = keyDirection(event)

    if (event.key === 'Home') locate(0)
    else if (direction) locate(stepPlayheadSec(playheadSec(), gridStepSec(props.bpm, props.denom), direction, props.durationSec))
    else return
    event.preventDefault()
    event.stopPropagation()
  }

  // Arrows nudge the brace and Cmd/Ctrl+arrows resize its end, committing like a released pointer drag.
  const onLoopKeyDown = (event: KeyboardEvent) => {
    const direction = keyDirection(event)

    if (!direction || event.altKey || event.shiftKey || dragging || !props.onSetLoopRegion) return
    const region = { startSec: props.loopStartSec ?? 0, endSec: props.loopEndSec ?? 0 }
    const stepSec = gridStepSec(props.bpm, props.denom)

    const next = event.ctrlKey || event.metaKey
      ? resizeLoopRegionEnd(region, stepSec, direction)
      : nudgeLoopRegion(region, stepSec, direction, Math.max(props.durationSec, region.endSec))

    props.onSetLoopRegion(next.startSec, next.endSec)
    event.preventDefault()
    event.stopPropagation()
  }

  onCleanup(() => {
    cancelGesture()
  })

  const backgroundStyle = () => {
    if (props.gridEnabled) {
      const major = barStepPx()

      return {
        background: `
          /* Major bar lines */
          repeating-linear-gradient(
            to right,
            var(--timeline-grid-major) 0px,
            var(--timeline-grid-major) 2px,
            transparent 2px,
            transparent ${major}px
          ),
          var(--timeline-surface)`
      } as const
    }

    return {
      background: `
        /* Adaptive major lines */
        repeating-linear-gradient(
          to right,
          var(--timeline-grid-major) 0px,
          var(--timeline-grid-major) 2px,
          transparent 2px,
          transparent ${barStepPx()}px
        ),
        var(--timeline-surface)`
    } as const
  }

  const majorMarkerIndices = createMemo<number[]>(() => {
    if (props.gridEnabled) {
      const step = intervals().majorSec

      if (!(Number.isFinite(step) && step > 0)) return []
      const first = Math.max(0, Math.floor(props.visibleRange.startSec / step) - 1)
      const last = Math.min(Math.ceil(props.durationSec / step), Math.ceil(props.visibleRange.endSec / step) + 1)

      return collectTimelineMarkerIndices(first, last, step, rulerWidthPx(), props.timeToX)
    }

    const step = intervals().majorSec
    const first = Math.max(0, Math.floor(props.visibleRange.startSec / step) - 1)
    const last = Math.min(Math.ceil(props.durationSec / step), Math.ceil(props.visibleRange.endSec / step) + 1)

    return collectTimelineMarkerIndices(first, last, step, rulerWidthPx(), props.timeToX)
  })

  const minorMarkerIndices = createMemo<number[]>(() => {
    const majors = majorMarkerIndices()
    const step = intervals().minorSec
    const majorStep = intervals().majorSec
    const majorLookup = new Set(majors.map(index => Math.round(props.timeToX(index * majorStep))))

    if (props.gridEnabled) {
      if (!(Number.isFinite(step) && step > 0)) return []
      const first = Math.max(0, Math.floor(props.visibleRange.startSec / step) - 1)
      const last = Math.min(Math.ceil(props.durationSec / step), Math.ceil(props.visibleRange.endSec / step) + 1)

      return collectTimelineMarkerIndices(
        first,
        last,
        step,
        rulerWidthPx(),
        props.timeToX,
        positionPx => majorLookup.has(Math.round(positionPx)),
      )
    }

    const first = Math.max(0, Math.floor(props.visibleRange.startSec / step) - 1)
    const last = Math.min(Math.ceil(props.durationSec / step), Math.ceil(props.visibleRange.endSec / step) + 1)

    return collectTimelineMarkerIndices(
      first,
      last,
      step,
      rulerWidthPx(),
      props.timeToX,
      positionPx => majorLookup.has(Math.round(positionPx)),
    )
  })

  const [renamingId, setRenamingId] = createSignal<string>()
  const [menuTarget, setMenuTarget] = createSignal<{ sec: number; locatorId: string | undefined }>()
  const snapSec = (sec: number) => props.gridEnabled ? quantizeSecToGrid(sec, props.bpm, props.denom, 'round') : sec

  const visibleLocators = createMemo(() => (props.locators?.locators() ?? []).filter(
    (locator) => locator.timeSec >= props.visibleRange.startSec && locator.timeSec <= props.visibleRange.endSec,
  ))

  const selectedLocatorId = () => locatorAtSec(props.locators?.locators() ?? [], playheadSec())?.id

  const ruler = (
    <div
      data-timeline-ruler="1"
      class="sticky z-30 border-b border-border bg-timeline-surface"
      style={{
        top: `${ARRANGEMENT_OVERVIEW_HEIGHT}px`,
        width: `${rulerWidthPx()}px`,
        height: `${RULER_HEIGHT}px`,
        ...backgroundStyle(),
        'background-position': `${timelineGridPhasePx(
          props.visibleRange.startSec,
          props.pixelsPerSecond,
          intervals().majorSec,
        )}px 0px`,
      }}
      ref={el => { rootEl = el }}
      onPointerDown={onLocalPointerDown}
      onPointerMove={onLocalPointerMove}
      onPointerLeave={onLocalPointerLeave}
      onContextMenu={(event) => setMenuTarget({
        sec: clientXToSecLocal(event.clientX),
        locatorId: event.target instanceof Element ? event.target.closest('[data-locator-id]')?.getAttribute('data-locator-id') ?? undefined : undefined,
      })}
    >
      <Show when={props.onLocatePlayhead}>
        {(locate) => (
          <div
            role="slider"
            tabindex={0}
            aria-label="Playhead position"
            aria-orientation="horizontal"
            aria-valuemin={0}
            aria-valuemax={props.durationSec}
            aria-valuenow={playheadSec()}
            aria-valuetext={formatBarsBeatsSixteenths(playheadSec(), props.bpm, props.timeSignature)}
            class="pointer-events-none absolute inset-y-0 z-40 w-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary"
            style={{ left: `${playheadHandleLeftPx()}px` }}
            onKeyDown={(event) => onPlayheadKeyDown(event, locate())}
          />
        )}
      </Show>
      <Show when={showLoop()}>
        <div
          role="group"
          tabindex={0}
          aria-label={`Loop region, ${formatBarsBeatsSixteenths(props.loopStartSec ?? 0, props.bpm, props.timeSignature)} to ${formatBarsBeatsSixteenths(props.loopEndSec ?? 0, props.bpm, props.timeSignature)}`}
          class="absolute top-0 bottom-0 bg-green-400/10 border-y border-green-400/40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary"
          style={{ left: `${loopStartPx()}px`, width: `${loopWidthPx()}px` }}
          onKeyDown={onLoopKeyDown}
        />
      </Show>
      <Show when={props.locators}>
        {(model) => (
          <For each={visibleLocators()}>
            {(locator) => (
              <LocatorMarker
                locator={locator}
                model={model()}
                timeToX={props.timeToX}
                selected={selectedLocatorId() === locator.id}
                renaming={renamingId() === locator.id}
                deltaSec={(fromClientX, toClientX) => clientXToSecLocal(toClientX) - clientXToSecLocal(fromClientX)}
                snap={snapSec}
                onLocate={(sec) => props.onLocatePlayhead?.(sec)}
                onRename={(renaming) => setRenamingId(renaming ? locator.id : undefined)}
              />
            )}
          </For>
        )}
      </Show>
      <For each={minorMarkerIndices()} keyed={false}>
        {(markerIndex) => {
          const positionPx = () => props.timeToX(markerIndex() * intervals().minorSec)

          return (
            <div
              class="absolute top-0 w-px bg-timeline-grid-minor"
              style={{ left: `${positionPx()}px`, height: `${RULER_HEIGHT / 2}px` }}
            />
          )
        }}
      </For>
      <For each={majorMarkerIndices()} keyed={false}>
        {(markerIndex) => {
          const positionPx = () => props.timeToX(markerIndex() * intervals().majorSec)

          const label = () => props.gridEnabled
            ? `${musicalBarLabelAtTime(markerIndex() * intervals().majorSec, props.bpm, props.timeSignature)}`
            : formatTimeInterval(markerIndex() * intervals().majorSec)

          return (
            <div class="absolute bottom-0" style={{ left: `${positionPx()}px` }}>
              <div class="w-0.5 bg-timeline-grid-major" style={{ height: `${RULER_HEIGHT}px` }} />
              <div class="absolute -top-5 text-2xs font-medium text-foreground/70 dark:text-muted-foreground select-none">
                {label()}
              </div>
            </div>
          )
        }}
      </For>
    </div>
  )

  return (
    <Show when={props.locators} fallback={ruler}>
      {(model) => (
        <TimelineContextMenu items={() => locatorMenuItems(model(), menuTarget(), snapSec, setRenamingId)}>
          {ruler}
        </TimelineContextMenu>
      )}
    </Show>
  )
}

export default TimelineRuler
