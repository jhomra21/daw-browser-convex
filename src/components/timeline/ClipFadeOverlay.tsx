import { createMemo, createSignal, onCleanup, Show, type Accessor, type Component } from 'solid-js'

import { clipFadesEqual, getNormalizedClipFadeBezierControlPoint, normalizeClipFades, normalizedFadeGainAtClipTime, type ClipFades, type NormalizedClipFades } from '@daw-browser/timeline-core/clip-fades'
import { nativeListener } from '~/lib/native-listener'
import { DEFAULT_TIME_SIGNATURE } from '~/lib/musical-time-format'
import type { TimeSignature } from '@daw-browser/timeline-core/types'
import {
  canStartFadeInteraction,
  clipFadeControlValueText,
  curveFadeControlValueText,
  relatedTargetStaysWithinFadeHoverRegion,
  pointerPositionInFadeOverlay,
  type FadeInteractionMode,
  updateFadeDraft,
  updateFadeDraftForKeyboard,
} from './clip-fade-interaction'

type ClipFadeOverlayClip = {
  duration: number
  fades?: ClipFades
  midi?: unknown
  sliceStartSec?: number
  sliceDurationSec?: number
}

type ClipFadeOverlayProps = {
  clip: FadeOverlayInput
  clipName: string
  // Handles join the tab order only with their selected clip, so a keyboard user does not tab through every clip's handles.
  clipSelected: boolean
  bpm: number
  timeSignature?: TimeSignature
  canEdit: Accessor<boolean>
  onCommit: (fades: ClipFades, baseline: ClipFades) => void
}

export type FadeOverlayInput = {
  duration: number
  fades?: ClipFades
  isMidi: boolean
  sliceStartSec: number
  sliceDurationSec: number
}

export const createFadeOverlayInput = (clip: ClipFadeOverlayClip): FadeOverlayInput => {
  const duration = clip.duration

  const sliceStartSec = Math.max(0, Math.min(
    duration,
    clip.sliceStartSec ?? 0,
  ))

  return {
    duration,
    fades: clip.fades,
    isMidi: Boolean(clip.midi),
    sliceStartSec,
    sliceDurationSec: Math.max(
      0.000001,
      Math.min(
        duration - sliceStartSec,
        clip.sliceDurationSec ?? duration,
      ),
    ),
  }
}

const fadeOverlayInputsEqual = (
  previous: FadeOverlayInput,
  next: FadeOverlayInput,
) => previous.duration === next.duration
  && previous.isMidi === next.isMidi
  && previous.sliceStartSec === next.sliceStartSec
  && previous.sliceDurationSec === next.sliceDurationSec
  && clipFadesEqual(previous.fades, next.fades, next.duration)

export const stabilizeFadeOverlayInput = (
  previous: FadeOverlayInput,
  next: FadeOverlayInput,
) => fadeOverlayInputsEqual(previous, next) ? previous : next

const createFadeOverlayPaths = (input: {
  fades: NormalizedClipFades
  duration: number
  sliceStartSec: number
  sliceDurationSec: number
}) => {
  const pointInSlice = (time: number) => (
    ((time - input.sliceStartSec) / input.sliceDurationSec) * 100
  )

  // The curve's points, plus the shade polygon that closes them over the attenuated side: above the curve and out to the clip edge.
  const path = (side: 'fadeIn' | 'fadeOut') => {
    const logicalStart = side === 'fadeIn'
      ? input.fades.fadeInStartSec
      : input.duration - input.fades.fadeOutSec

    const logicalEnd = side === 'fadeIn'
      ? input.fades.fadeInSec
      : input.duration - input.fades.fadeOutEndSec

    const start = Math.max(input.sliceStartSec, logicalStart)

    const end = Math.min(
      input.sliceStartSec + input.sliceDurationSec,
      logicalEnd,
    )

    if (end <= start) return { curve: '', shade: '' }

    const isolated = side === 'fadeIn'
      ? { ...input.fades, fadeOutSec: 0, fadeOutEndSec: 0 }
      : { ...input.fades, fadeInStartSec: 0, fadeInSec: 0 }

    const points: string[] = []

    for (let index = 0; index <= 16; index += 1) {
      const time = start + ((end - start) * index) / 16
      const gain = normalizedFadeGainAtClipTime(isolated, input.duration, time)
      points.push(`${pointInSlice(time)} ${100 - gain * 100}`)
    }

    const edges = side === 'fadeIn'
      ? { before: ['M 0 0', 'L 0 100'], after: [`L ${pointInSlice(end)} 0`, 'Z'] }
      : { before: [`M ${pointInSlice(start)} 0`], after: ['L 100 100', 'L 100 0', 'Z'] }

    return {
      curve: points.map((point, index) => `${index === 0 ? 'M' : 'L'} ${point}`).join(' '),
      shade: [...edges.before, ...points.map((point) => `L ${point}`), ...edges.after].join(' '),
    }
  }

  const fadeIn = path('fadeIn')
  const fadeOut = path('fadeOut')

  return {
    fadeIn: fadeIn.curve,
    fadeOut: fadeOut.curve,
    fadeInShade: fadeIn.shade,
    fadeOutShade: fadeOut.shade,
  }
}

export const createFadeOverlayPathMemo = () => {
  let previousInput: FadeOverlayInput | undefined
  let previousFades: NormalizedClipFades | undefined
  let previousPaths: ReturnType<typeof createFadeOverlayPaths> | undefined

  return (input: FadeOverlayInput, fades: NormalizedClipFades) => {
    if (previousInput === input && previousFades === fades && previousPaths) {
      return previousPaths
    }

    previousInput = input
    previousFades = fades
    previousPaths = createFadeOverlayPaths({
      fades,
      duration: input.duration,
      sliceStartSec: input.sliceStartSec,
      sliceDurationSec: input.sliceDurationSec,
    })

    return previousPaths
  }
}

const ClipFadeOverlay: Component<ClipFadeOverlayProps> = (props) => {
  const [dragging, setDragging] = createSignal(false)
  const [draftFades, setDraftFades] = createSignal<NormalizedClipFades>()
  const [hoveredSide, setHoveredSide] = createSignal<'fadeIn' | 'fadeOut'>()
  const [focusedCurveSide, setFocusedCurveSide] = createSignal<'fadeIn' | 'fadeOut'>()
  let overlay: HTMLDivElement | undefined

  let active:
    | { pointerId: number; captureTarget: Element; side: 'fadeIn' | 'fadeOut'; mode: FadeInteractionMode; left: number; top: number; width: number; height: number; baseline: NormalizedClipFades }
    | undefined

  let keyboard:
    | { side: 'fadeIn' | 'fadeOut'; mode: FadeInteractionMode; baseline: NormalizedClipFades }
    | undefined

  const currentFades = createMemo(() => (
    draftFades() ?? normalizeClipFades(props.clip.fades, props.clip.duration)
  ))

  const clear = (commit: boolean) => {
    const interaction = active

    if (!interaction) return
    const finalFades = draftFades() ?? interaction.baseline
    active = undefined
    setDragging(false)
    setDraftFades()
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up, true)
    window.removeEventListener('pointercancel', cancelPointer, true)
    window.removeEventListener('blur', cancel)

    try {
      if (interaction.captureTarget.hasPointerCapture(interaction.pointerId)) {
        interaction.captureTarget.releasePointerCapture(interaction.pointerId)
      }
    } catch {}

    if (commit && !clipFadesEqual(finalFades, interaction.baseline, props.clip.duration)) {
      props.onCommit(finalFades, interaction.baseline)
    }
  }

  const move = (event: PointerEvent) => {
    if (!active || event.pointerId !== active.pointerId) return
    event.preventDefault()
    const position = pointerPositionInFadeOverlay(active, event)
    setDraftFades(updateFadeDraft({
      baseline: active.baseline,
      side: active.side,
      mode: active.mode,
      duration: props.clip.duration,
      overlayWidth: active.width,
      overlayHeight: active.height,
      currentX: position.x,
      currentY: position.y,
      overlayStartSec: props.clip.sliceStartSec,
      overlayDurationSec: props.clip.sliceDurationSec,
    }))
  }

  const up = (event: PointerEvent) => {
    if (!active || event.pointerId !== active.pointerId) return
    event.preventDefault()
    event.stopPropagation()
    clear(true)
  }

  const cancelPointer = (event: PointerEvent) => {
    if (!active || event.pointerId !== active.pointerId) return
    clear(false)
  }

  const cancel = () => clear(false)
  onCleanup(() => clear(false))

  const begin = (side: 'fadeIn' | 'fadeOut', mode: FadeInteractionMode, event: PointerEvent) => {
    const bounds = overlay?.getBoundingClientRect()
    const width = bounds?.width ?? 0
    const height = bounds?.height ?? 0

    if (!canStartFadeInteraction({
      canEdit: props.canEdit(),
      isMidi: props.clip.isMidi,
      button: event.button,
      overlayWidth: width,
      overlayHeight: height,
    })) return
    const target = event.currentTarget

    if (!(target instanceof Element)) return
    event.preventDefault()
    event.stopPropagation()
    const baseline = currentFades()
    active = {
      pointerId: event.pointerId,
      captureTarget: target,
      side,
      mode,
      left: bounds?.left ?? 0,
      top: bounds?.top ?? 0,
      width,
      height,
      baseline,
    }

    try {
      target.setPointerCapture(event.pointerId)
    } catch {}

    setDragging(true)
    setDraftFades(baseline)
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up, true)
    window.addEventListener('pointercancel', cancelPointer, true)
    window.addEventListener('blur', cancel)
  }

  const fadePathMemo = createFadeOverlayPathMemo()
  const fadePaths = () => fadePathMemo(props.clip, currentFades())

  const endpointPosition = (mode: Exclude<FadeInteractionMode, 'curve'>) => {
    const fades = currentFades()

    const pointInSlice = (time: number) => (
      ((time - props.clip.sliceStartSec) / props.clip.sliceDurationSec) * 100
    )

    if (mode === 'fadeInStart') return pointInSlice(fades.fadeInStartSec)

    if (mode === 'fadeInEnd') return pointInSlice(fades.fadeInSec)

    if (mode === 'fadeOutStart') return pointInSlice(props.clip.duration - fades.fadeOutSec)

    return pointInSlice(props.clip.duration - fades.fadeOutEndSec)
  }

  // The endpoint button is centred on its fade point, and its square is centred in the button. Clamping the centre to half a square (size-2.5) inside each edge keeps the square fully inside the clip at 0% and 100%.
  const endpointLeft = (mode: Exclude<FadeInteractionMode, 'curve'>) => (
    `clamp(0.3125rem, ${endpointPosition(mode)}%, calc(100% - 0.3125rem))`
  )

  const curvePosition = (side: 'fadeIn' | 'fadeOut') => {
    const control = getNormalizedClipFadeBezierControlPoint(currentFades(), props.clip.duration, side)

    return {
      left: `${((control.x - props.clip.sliceStartSec) / props.clip.sliceDurationSec) * 100}%`,
      top: `${100 - control.y * 100}%`,
    }
  }

  const commitKeyboard = (side: 'fadeIn' | 'fadeOut', mode: FadeInteractionMode, event: KeyboardEvent) => {
    const interaction = keyboard?.side === side && keyboard.mode === mode
      ? keyboard
      : { side, mode, baseline: currentFades() }

    const next = updateFadeDraftForKeyboard(currentFades(), side, mode, props.clip.duration, event.key)

    if (!next) return
    event.preventDefault()
    keyboard = interaction
    setDraftFades(next)
  }

  const finishKeyboard = (side: 'fadeIn' | 'fadeOut', mode: FadeInteractionMode) => {
    const interaction = keyboard

    if (!interaction || interaction.side !== side || interaction.mode !== mode) return
    const finalFades = draftFades() ?? interaction.baseline
    keyboard = undefined
    setDraftFades()

    if (!clipFadesEqual(finalFades, interaction.baseline, props.clip.duration)) {
      props.onCommit(finalFades, interaction.baseline)
    }
  }

  const endpointValue = (mode: Exclude<FadeInteractionMode, 'curve'>) => {
    const fades = currentFades()

    return mode === 'fadeInStart'
      ? fades.fadeInStartSec
      : mode === 'fadeInEnd'
        ? fades.fadeInSec
        : mode === 'fadeOutStart'
          ? fades.fadeOutSec
          : fades.fadeOutEndSec
  }

  const curveValue = (side: 'fadeIn' | 'fadeOut') => {
    const fades = currentFades()

    return {
      x: side === 'fadeIn' ? fades.fadeInCurvePosition : fades.fadeOutCurvePosition,
      y: getNormalizedClipFadeBezierControlPoint(fades, props.clip.duration, side).y,
    }
  }

  const handleTabIndex = () => props.clipSelected ? 0 : -1

  const showCurveHandle = (side: 'fadeIn' | 'fadeOut') => {
    return hoveredSide() === side
      || focusedCurveSide() === side
      || (active?.side === side && active.mode === 'curve')
  }

  const clearHoverOnExit = (side: 'fadeIn' | 'fadeOut', event: PointerEvent) => {
    if (!relatedTargetStaysWithinFadeHoverRegion(side, event.relatedTarget)) {
      setHoveredSide()
    }
  }

  return (
    <Show when={!props.clip.isMidi}>
      {/* The shaded fade areas and curves are part of the clip and always show; only the handles wait for hover. */}
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" data-clip-fade-shade class="pointer-events-none absolute inset-x-0 bottom-0 top-5 z-30 h-[calc(100%-1.25rem)] w-full overflow-visible">
        <path d={fadePaths().fadeInShade} stroke="none" style={{ fill: 'var(--clip-fade-shade)' }} />
        <path d={fadePaths().fadeOutShade} stroke="none" style={{ fill: 'var(--clip-fade-shade)' }} />
        <path d={fadePaths().fadeIn} fill="none" stroke-width="1.5" vector-effect="non-scaling-stroke" style={{ stroke: 'var(--clip-content)' }} />
        <path d={fadePaths().fadeOut} fill="none" stroke-width="1.5" vector-effect="non-scaling-stroke" style={{ stroke: 'var(--clip-content)' }} />
      </svg>
      <div
        ref={(element) => { overlay = element }}
        class={["pointer-events-none absolute inset-x-0 bottom-0 top-5 z-30 opacity-0 group-hover:opacity-100", { 'opacity-100': dragging() }]}
      >
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" class="absolute inset-0 size-full overflow-visible">
          <Show when={props.canEdit()}>
            <path d={fadePaths().fadeIn} fill="none" stroke="transparent" stroke-width="12" vector-effect="non-scaling-stroke" class="pointer-events-auto cursor-pointer touch-none" data-fade-hover-side="fadeIn" ref={[nativeListener('pointerenter', () => setHoveredSide('fadeIn')), nativeListener('pointerleave', (event) => clearHoverOnExit('fadeIn', event))]} />
            <path d={fadePaths().fadeOut} fill="none" stroke="transparent" stroke-width="12" vector-effect="non-scaling-stroke" class="pointer-events-auto cursor-pointer touch-none" data-fade-hover-side="fadeOut" ref={[nativeListener('pointerenter', () => setHoveredSide('fadeOut')), nativeListener('pointerleave', (event) => clearHoverOnExit('fadeOut', event))]} />
          </Show>
        </svg>
        <Show when={props.canEdit()}>
          <button
            type="button"
            role="slider"
            aria-label={`Adjust fade in start, ${props.clipName}`}
            tabindex={handleTabIndex()}
            aria-valuemin={0}
            aria-valuemax={props.clip.duration}
            aria-valuenow={endpointValue('fadeInStart')}
            aria-valuetext={clipFadeControlValueText(currentFades(), 'fadeInStart', props.bpm, props.timeSignature ?? DEFAULT_TIME_SIGNATURE)}
            class="pointer-events-auto absolute bottom-0 z-40 size-4 -translate-x-1/2 cursor-ew-resize rounded-full bg-transparent touch-none"
            style={{ left: endpointLeft('fadeInStart') }}
            ref={nativeListener('pointerdown', (event) => begin('fadeIn', 'fadeInStart', event))}
            onKeyDown={(event) => commitKeyboard('fadeIn', 'fadeInStart', event)}
            onBlur={() => finishKeyboard('fadeIn', 'fadeInStart')}
          >
            <span class="absolute left-1/2 bottom-0 size-2.5 -translate-x-1/2 border border-(--clip-content) bg-(--clip-body) pointer-events-none" />
          </button>
          <button
            type="button"
            role="slider"
            aria-label={`Adjust fade in end, ${props.clipName}`}
            tabindex={handleTabIndex()}
            aria-valuemin={0}
            aria-valuemax={props.clip.duration}
            aria-valuenow={endpointValue('fadeInEnd')}
            aria-valuetext={clipFadeControlValueText(currentFades(), 'fadeInEnd', props.bpm, props.timeSignature ?? DEFAULT_TIME_SIGNATURE)}
            class="pointer-events-auto absolute top-0 z-40 size-4 -translate-x-1/2 cursor-ew-resize rounded-full bg-transparent touch-none"
            style={{ left: endpointLeft('fadeInEnd') }}
            ref={nativeListener('pointerdown', (event) => begin('fadeIn', 'fadeInEnd', event))}
            onKeyDown={(event) => commitKeyboard('fadeIn', 'fadeInEnd', event)}
            onBlur={() => finishKeyboard('fadeIn', 'fadeInEnd')}
          >
            <span class="absolute left-1/2 top-0 size-2.5 -translate-x-1/2 border border-(--clip-content) bg-(--clip-body) pointer-events-none" />
          </button>
          <button
            type="button"
            role="slider"
            aria-label={`Adjust fade out start, ${props.clipName}`}
            tabindex={handleTabIndex()}
            aria-valuemin={0}
            aria-valuemax={props.clip.duration}
            aria-valuenow={endpointValue('fadeOutStart')}
            aria-valuetext={clipFadeControlValueText(currentFades(), 'fadeOutStart', props.bpm, props.timeSignature ?? DEFAULT_TIME_SIGNATURE)}
            class="pointer-events-auto absolute top-0 z-40 size-4 -translate-x-1/2 cursor-ew-resize rounded-full bg-transparent touch-none"
            style={{ left: endpointLeft('fadeOutStart') }}
            ref={nativeListener('pointerdown', (event) => begin('fadeOut', 'fadeOutStart', event))}
            onKeyDown={(event) => commitKeyboard('fadeOut', 'fadeOutStart', event)}
            onBlur={() => finishKeyboard('fadeOut', 'fadeOutStart')}
          >
            <span class="absolute left-1/2 top-0 size-2.5 -translate-x-1/2 border border-(--clip-content) bg-(--clip-body) pointer-events-none" />
          </button>
          <button
            type="button"
            role="slider"
            aria-label={`Adjust fade out end, ${props.clipName}`}
            tabindex={handleTabIndex()}
            aria-valuemin={0}
            aria-valuemax={props.clip.duration}
            aria-valuenow={endpointValue('fadeOutEnd')}
            aria-valuetext={clipFadeControlValueText(currentFades(), 'fadeOutEnd', props.bpm, props.timeSignature ?? DEFAULT_TIME_SIGNATURE)}
            class="pointer-events-auto absolute bottom-0 z-40 size-4 -translate-x-1/2 cursor-ew-resize rounded-full bg-transparent touch-none"
            style={{ left: endpointLeft('fadeOutEnd') }}
            ref={nativeListener('pointerdown', (event) => begin('fadeOut', 'fadeOutEnd', event))}
            onKeyDown={(event) => commitKeyboard('fadeOut', 'fadeOutEnd', event)}
            onBlur={() => finishKeyboard('fadeOut', 'fadeOutEnd')}
          >
            <span class="absolute left-1/2 bottom-0 size-2.5 -translate-x-1/2 border border-(--clip-content) bg-(--clip-body) pointer-events-none" />
          </button>
          <Show when={showCurveHandle('fadeIn')}>
            <button
              type="button"
              aria-label={`Adjust fade in curve, use left and right for position and up and down for gain, ${props.clipName}`}
              tabindex={handleTabIndex()}
              aria-valuetext={curveFadeControlValueText(curveValue('fadeIn'))}
              class="group/curve pointer-events-auto absolute z-40 size-4 -translate-x-1/2 -translate-y-1/2 cursor-move rounded-full bg-transparent touch-none"
              style={curvePosition('fadeIn')}
              data-fade-hover-side="fadeIn"
              ref={[nativeListener('pointerenter', () => setHoveredSide('fadeIn')), nativeListener('pointerleave', (event) => clearHoverOnExit('fadeIn', event)), nativeListener('pointerdown', (event) => begin('fadeIn', 'curve', event))]}
              onKeyDown={(event) => commitKeyboard('fadeIn', 'curve', event)}
              onFocus={() => setFocusedCurveSide('fadeIn')}
              onBlur={() => {
                setFocusedCurveSide()
                finishKeyboard('fadeIn', 'curve')
              }}
            >
              <span class="absolute left-1/2 top-1/2 size-1.75 -translate-x-1/2 -translate-y-1/2 rotate-45 border border-(--clip-content) bg-(--clip-body) pointer-events-none group-hover/curve:bg-sky-200 group-active/curve:bg-sky-200 group-focus-visible/curve:bg-sky-200" />
            </button>
          </Show>
          <Show when={showCurveHandle('fadeOut')}>
            <button
              type="button"
              aria-label={`Adjust fade out curve, use left and right for position and up and down for gain, ${props.clipName}`}
              tabindex={handleTabIndex()}
              aria-valuetext={curveFadeControlValueText(curveValue('fadeOut'))}
              class="group/curve pointer-events-auto absolute z-40 size-4 -translate-x-1/2 -translate-y-1/2 cursor-move rounded-full bg-transparent touch-none"
              style={curvePosition('fadeOut')}
              data-fade-hover-side="fadeOut"
              ref={[nativeListener('pointerenter', () => setHoveredSide('fadeOut')), nativeListener('pointerleave', (event) => clearHoverOnExit('fadeOut', event)), nativeListener('pointerdown', (event) => begin('fadeOut', 'curve', event))]}
              onKeyDown={(event) => commitKeyboard('fadeOut', 'curve', event)}
              onFocus={() => setFocusedCurveSide('fadeOut')}
              onBlur={() => {
                setFocusedCurveSide()
                finishKeyboard('fadeOut', 'curve')
              }}
            >
              <span class="absolute left-1/2 top-1/2 size-1.75 -translate-x-1/2 -translate-y-1/2 rotate-45 border border-(--clip-content) bg-(--clip-body) pointer-events-none group-hover/curve:bg-sky-200 group-active/curve:bg-sky-200 group-focus-visible/curve:bg-sky-200" />
            </button>
          </Show>
        </Show>
      </div>
    </Show>
  )
}

export default ClipFadeOverlay
