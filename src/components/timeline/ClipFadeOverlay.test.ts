import { expect, test } from 'bun:test'

import {
  createFadeOverlayInput,
  createFadeOverlayPathMemo,
  stabilizeFadeOverlayInput,
} from './ClipFadeOverlay'
import { normalizeClipFades } from '@daw-browser/timeline-core/clip-fades'
import {
  canStartFadeInteraction,
  clipFadeControlValueText,
  curveFadeControlValueText,
  pointerPositionInFadeOverlay,
  relatedTargetStaysWithinFadeHoverRegion,
  updateFadeDraft,
  updateFadeDraftForKeyboard,
} from './clip-fade-interaction'

const baseline = {
  fadeInStartSec: 0,
  fadeInSec: 1,
  fadeOutSec: 2,
  fadeOutEndSec: 0,
  fadeInCurve: 0,
  fadeOutCurve: 0,
  fadeInCurvePosition: 0.5,
  fadeOutCurvePosition: 0.5,
}

test('stabilizes fade inputs across zoom updates with the same local slice', () => {
  const first = createFadeOverlayInput({
    duration: 20,
    fades: baseline,
    midi: undefined,
    sliceStartSec: 0,
    sliceDurationSec: 20,
  })

  const zoomUpdate = createFadeOverlayInput({
    duration: 20,
    fades: { ...baseline },
    midi: undefined,
    sliceStartSec: 0,
    sliceDurationSec: 20,
  })

  expect(stabilizeFadeOverlayInput(first, zoomUpdate)).toBe(first)
})

test('recomputes fade paths when the slice boundary or fade data changes', () => {
  const first = createFadeOverlayInput({
    duration: 20,
    fades: baseline,
    sliceStartSec: 0,
    sliceDurationSec: 20,
  })

  const fadePathMemo = createFadeOverlayPathMemo()
  const normalizedFades = normalizeClipFades(first.fades, first.duration)
  const initialPaths = fadePathMemo(first, normalizedFades)

  const zoomInput = stabilizeFadeOverlayInput(first, createFadeOverlayInput({
    duration: 20,
    fades: { ...baseline },
    sliceStartSec: 0,
    sliceDurationSec: 20,
  }))

  expect(fadePathMemo(zoomInput, normalizedFades)).toBe(initialPaths)

  const boundaryInput = createFadeOverlayInput({
    duration: 20,
    fades: baseline,
    sliceStartSec: 0,
    sliceDurationSec: 4,
  })

  const boundaryPaths = fadePathMemo(
    boundaryInput,
    normalizedFades,
  )

  expect(boundaryPaths).not.toBe(initialPaths)
  expect(boundaryPaths.fadeIn).not.toBe(initialPaths.fadeIn)

  const editedInput = createFadeOverlayInput({
    duration: 20,
    fades: { ...baseline, fadeInSec: 2 },
    sliceStartSec: 0,
    sliceDurationSec: 4,
  })

  const editedPaths = fadePathMemo(
    editedInput,
    normalizeClipFades(editedInput.fades, editedInput.duration),
  )

  expect(editedPaths).not.toBe(boundaryPaths)
  expect(editedPaths.fadeIn).not.toBe(boundaryPaths.fadeIn)
})

test('accepts editable fade controls only with usable overlay dimensions', () => {
  expect(canStartFadeInteraction({
    canEdit: true,
    isMidi: false,
    button: 0,
    overlayWidth: 160,
    overlayHeight: 40,
  })).toBe(true)
  expect(canStartFadeInteraction({
    canEdit: true,
    isMidi: false,
    button: 0,
    overlayWidth: 0,
    overlayHeight: 40,
  })).toBe(false)
  expect(canStartFadeInteraction({
    canEdit: false,
    isMidi: false,
    button: 0,
    overlayWidth: 160,
    overlayHeight: 40,
  })).toBe(false)
})

test('preserves curve hover only within the exiting side hover region', () => {
  const hoverTarget = (side: 'fadeIn' | 'fadeOut') => ({
    closest: (selector: string) => selector === '[data-fade-hover-side]'
      ? { getAttribute: (attribute: string) => attribute === 'data-fade-hover-side' ? side : null }
      : null,
  })

  expect(relatedTargetStaysWithinFadeHoverRegion('fadeIn', hoverTarget('fadeIn'))).toBe(true)
  expect(relatedTargetStaysWithinFadeHoverRegion('fadeIn', hoverTarget('fadeOut'))).toBe(false)
  expect(relatedTargetStaysWithinFadeHoverRegion('fadeIn', null)).toBe(false)
})

test('updates all endpoint and curve controls from a local baseline', () => {
  expect(canStartFadeInteraction({
    canEdit: true,
    isMidi: false,
    button: 0,
    overlayWidth: 160,
    overlayHeight: 40,
  })).toBe(true)

  expect(updateFadeDraft({
    baseline,
    side: 'fadeIn',
    mode: 'fadeInStart',
    duration: 8,
    overlayWidth: 160,
    overlayHeight: 40,
    currentX: 20,
    currentY: 0,
  }).fadeInStartSec).toBe(1)
  expect(updateFadeDraft({
    baseline,
    side: 'fadeOut',
    mode: 'fadeOutEnd',
    duration: 8,
    overlayWidth: 160,
    overlayHeight: 40,
    currentX: 120,
    currentY: 20,
  }).fadeOutEndSec).toBe(2)

  const curve = updateFadeDraft({
    baseline,
    side: 'fadeIn',
    mode: 'curve',
    duration: 8,
    overlayWidth: 160,
    overlayHeight: 40,
    currentX: 10,
    currentY: 0,
  })

  expect(curve.fadeInCurvePosition).toBeCloseTo(0.5)
  expect(curve.fadeInCurve).toBe(1)
})

test('uses deterministic keyboard adjustments and accessible values', () => {
  expect(updateFadeDraftForKeyboard(baseline, 'fadeIn', 'fadeInEnd', 8, 'ArrowRight')?.fadeInSec).toBe(1.05)
  expect(updateFadeDraftForKeyboard(baseline, 'fadeIn', 'fadeInEnd', 8, 'PageUp')?.fadeInSec).toBe(1.5)
  expect(updateFadeDraftForKeyboard(baseline, 'fadeIn', 'fadeInEnd', 8, 'Home')?.fadeInSec).toBe(0)
  expect(updateFadeDraftForKeyboard(baseline, 'fadeIn', 'fadeInEnd', 8, 'End')?.fadeInSec).toBe(6)
  const curve = updateFadeDraftForKeyboard(baseline, 'fadeIn', 'curve', 8, 'ArrowUp')
  expect(curve?.fadeInCurve).toBe(0.05)
  expect(updateFadeDraftForKeyboard(curve ?? baseline, 'fadeIn', 'curve', 8, 'ArrowRight')?.fadeInCurvePosition).toBe(0.55)
  expect(clipFadeControlValueText(baseline, 'fadeInEnd', 120)).toBe('0.2.0')
  expect(curveFadeControlValueText({ x: 0.25, y: 0.8 })).toBe('Curve position 25%, gain 80%')
})

test('maps pointer movement against the initial overlay geometry', () => {
  const snapshot = { left: 100, top: 50 }
  expect(pointerPositionInFadeOverlay(snapshot, { clientX: 140, clientY: 70 })).toEqual({ x: 40, y: 20 })
  expect(pointerPositionInFadeOverlay(snapshot, { clientX: 140, clientY: 70 })).toEqual({ x: 40, y: 20 })
})

test('commits slice-relative fade pointer movement in absolute clip time', () => {
  const next = updateFadeDraft({
    baseline,
    side: 'fadeIn',
    mode: 'fadeInEnd',
    duration: 20,
    overlayWidth: 100,
    overlayHeight: 40,
    currentX: 50,
    currentY: 0,
    overlayStartSec: 8,
    overlayDurationSec: 4,
  })

  expect(next.fadeInSec).toBe(10)
})

const shadePaths = (fades: Parameters<typeof createFadeOverlayInput>[0]['fades'], slice?: { start: number; duration: number }) => {
  const input = createFadeOverlayInput({ duration: 10, fades, sliceStartSec: slice?.start ?? 0, sliceDurationSec: slice?.duration ?? 10 })

  return createFadeOverlayPathMemo()(input, normalizeClipFades(fades, 10))
}

const fadeBoth = { fadeInSec: 2, fadeOutSec: 3, fadeInCurve: 0, fadeOutCurve: 0 }

test('shades the attenuated area above each fade curve out to the clip edges', () => {
  const paths = shadePaths(fadeBoth)

  expect(paths.fadeInShade.startsWith('M 0 0 L 0 100 L 0 100')).toBe(true)
  expect(paths.fadeInShade.endsWith('L 20 0 L 20 0 Z')).toBe(true)
  expect(paths.fadeOutShade.startsWith('M 70 0 L 70 0')).toBe(true)
  expect(paths.fadeOutShade.endsWith('L 100 100 L 100 100 L 100 0 Z')).toBe(true)
})

test('shades the silent run before a delayed fade-in start', () => {
  const paths = shadePaths({ ...fadeBoth, fadeInStartSec: 1, fadeInSec: 3 })

  expect(paths.fadeInShade.startsWith('M 0 0 L 0 100 L 10 100')).toBe(true)
})

test('draws no shade without a fade, or for a fade wholly outside the slice', () => {
  expect(shadePaths(undefined).fadeInShade).toBe('')
  expect(shadePaths(undefined).fadeOutShade).toBe('')
  expect(shadePaths(fadeBoth, { start: 4, duration: 2 }).fadeInShade).toBe('')
  expect(shadePaths(fadeBoth, { start: 4, duration: 2 }).fadeOutShade).toBe('')
})

test('closes the shade at the slice edge when the slice cuts through a fade', () => {
  const paths = shadePaths(fadeBoth, { start: 0, duration: 1 })

  expect(paths.fadeInShade.endsWith(' 100 0 Z')).toBe(true)
  expect(paths.fadeInShade.includes('L 100 50')).toBe(true)
})
