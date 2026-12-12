import { expect, test } from 'bun:test'

import { clampBottomPanelHeight, defaultBottomPanelHeight } from '~/lib/bottom-panel-preferences'

test('the default bottom panel height is the device height at every window size that has room for it', () => {
  expect(defaultBottomPanelHeight(1000)).toBe(240)
  expect(defaultBottomPanelHeight(768)).toBe(240)
  expect(defaultBottomPanelHeight(600)).toBe(240)
  expect(defaultBottomPanelHeight(2000)).toBe(240)
})

test('a window too short for the device height gets half the window, never less than the minimum', () => {
  expect(defaultBottomPanelHeight(440)).toBe(220)
  expect(defaultBottomPanelHeight(300)).toBe(200)
})

test('a dragged height is kept between the minimum and half the window', () => {
  expect(clampBottomPanelHeight(320, 1000)).toBe(320)
  expect(clampBottomPanelHeight(900, 1000)).toBe(500)
  expect(clampBottomPanelHeight(100, 1000)).toBe(200)
  expect(clampBottomPanelHeight(360, 600)).toBe(300)
  expect(clampBottomPanelHeight(Number.NaN, 700)).toBe(240)
})
