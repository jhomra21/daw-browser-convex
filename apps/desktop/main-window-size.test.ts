import { expect, test } from "bun:test"

import { mainWindowSize } from "./main-window-size"

test("the window opens at 1200x800 and can shrink to 1024x700 on a roomy display", () => {
  expect(mainWindowSize({ width: 2560, height: 1440 })).toEqual({ width: 1200, height: 800, minWidth: 1024, minHeight: 700 })
})

test("a display smaller than the window caps every size at its work area", () => {
  expect(mainWindowSize({ width: 1000, height: 650 })).toEqual({ width: 1000, height: 650, minWidth: 1000, minHeight: 650 })
})
