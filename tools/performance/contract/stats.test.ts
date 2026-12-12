import { expect, test } from "bun:test"
import { agreeWithin, median, summarizeSet } from "./stats"

test("median of an odd and an even count", () => {
  expect(median([3, 1, 2])).toBe(2)
  expect(median([4, 1, 3, 2])).toBe(2.5)
})

test("a set is valid only when max minus min is at most 15% of the median", () => {
  expect(summarizeSet([100, 110, 115, 105, 100])).toMatchObject({ median: 105, valid: true })
  expect(summarizeSet([100, 110, 130, 105, 100])).toMatchObject({ median: 105, valid: false })
  // Exactly 15% of the median still passes.
  expect(summarizeSet([100, 100, 100, 115, 100]).valid).toBe(true)
})

test("an empty set or a zero median is never valid", () => {
  expect(summarizeSet([]).valid).toBe(false)
  expect(summarizeSet([0, 0, 0]).valid).toBe(false)
})

test("two set medians agree when they differ by at most 10% of the larger", () => {
  expect(agreeWithin(100, 109, 0.1)).toBe(true)
  expect(agreeWithin(100, 120, 0.1)).toBe(false)
})
