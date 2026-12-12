import { expect, test } from "bun:test"
import { parseFootprintBytes } from "./footprint"

test("reads phys_footprint from the first line of footprint output", () => {
  const output = "======\nbash [32571]: 64-bit    Footprint: 1440 KB (16384 bytes per page)\n======\n"

  expect(parseFootprintBytes(output)).toBe(1440 * 1024)
})

test("understands MB and GB units", () => {
  expect(parseFootprintBytes("Foo [1]: 64-bit    Footprint: 238 MB (16384 bytes per page)")).toBe(238 * 1024 * 1024)
  expect(parseFootprintBytes("Foo [1]: 64-bit    Footprint: 1.5 GB (16384 bytes per page)")).toBe(1.5 * 1024 ** 3)
})

test("returns null for output without a footprint line", () => {
  expect(parseFootprintBytes("no such process")).toBeNull()
})
