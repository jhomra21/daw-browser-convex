import { expect, test } from 'bun:test'

import { BOTTOM_PANEL_DEFAULT_HEIGHT_PX, clampBottomPanelHeight, defaultBottomPanelHeight } from '~/lib/bottom-panel-preferences'

test('the default bottom panel height is a third of the window, between the minimum and the full-size default', () => {
  expect(defaultBottomPanelHeight(600)).toBe(200)
  expect(defaultBottomPanelHeight(700)).toBe(233)
  expect(defaultBottomPanelHeight(800)).toBe(267)
  expect(defaultBottomPanelHeight(1080)).toBe(BOTTOM_PANEL_DEFAULT_HEIGHT_PX)
  expect(defaultBottomPanelHeight(300)).toBe(200)
})

test('a small window may shrink the bottom panel below the full-size default but never past half the window', () => {
  expect(clampBottomPanelHeight(200, 600)).toBe(200)
  expect(clampBottomPanelHeight(100, 600)).toBe(200)
  expect(clampBottomPanelHeight(360, 600)).toBe(300)
  expect(clampBottomPanelHeight(Number.NaN, 700)).toBe(233)
})
