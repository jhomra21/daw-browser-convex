import type { ProjectLocator } from '@daw-browser/shared'

// A playhead counts as sitting on a locator when a locate to it left it there; the margin only absorbs float noise.
const SAME_POSITION_SEC = 1e-6

export const locatorsAtSec = (locators: readonly ProjectLocator[], sec: number) => (
  locators.filter((locator) => Math.abs(locator.timeSec - sec) < SAME_POSITION_SEC)
)

// Locators are in playhead order. Past the first or last one the jump continues to the arrangement start or end.
export const previousLocatorSec = (locators: readonly ProjectLocator[], sec: number) => (
  locators.findLast((locator) => locator.timeSec < sec - SAME_POSITION_SEC)?.timeSec ?? 0
)

export const nextLocatorSec = (locators: readonly ProjectLocator[], sec: number, arrangementEndSec: number) => (
  locators.find((locator) => locator.timeSec > sec + SAME_POSITION_SEC)?.timeSec ?? Math.max(arrangementEndSec, sec)
)
