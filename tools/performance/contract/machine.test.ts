import { expect, test } from "bun:test"
import { assertQuietMachine, maximumLoadAverage } from "./machine"

test("refuses to start when the 1-minute load average is above 1.0 and says what it saw", () => {
  expect(() => assertQuietMachine(1.01)).toThrow("1.01")
  expect(maximumLoadAverage).toBe(1)
})

test("records the load average when the machine is quiet", () => {
  expect(assertQuietMachine(0.62)).toBe(0.62)
  expect(assertQuietMachine(1)).toBe(1)
})
