import { describe, expect, test } from "bun:test"
import { compareSummaries } from "./gate"
import type { SummaryFile } from "./spec"

const metric = (median: number) => ({ values: [median], median, min: median, max: median, spread: 0, valid: true })

const summary = (values: { ready: number; memory: number; cpu: number; misses?: number; drift?: number }): SummaryFile => ({
  measuredAtEpochMs: 0,
  smoke: false,
  commit: "x",
  machine: "m",
  fixtureSha256: {},
  sets: [{
    target: "mac",
    fixture: "30-track",
    runs: 1,
    loadAverage1m: [0.5],
    metrics: { openToReadyMs: metric(values.ready), footprintPlayingTotalMb: metric(values.memory), cpuPlayingTotalPercent: metric(values.cpu), audioClockDriftMs: metric(values.drift ?? 0) },
    zeroGates: { deadlineMisses: values.misses ?? 0, rejectedBlocks: 0, workletFaults: 0 },
    valid: true,
  }],
})

const before = summary({ ready: 4000, memory: 2000, cpu: 100 })

describe("compareSummaries", () => {
  test("passes at exactly half and with no native misses", () => {
    expect(compareSummaries([before], [summary({ ready: 2000, memory: 1000, cpu: 50 })]).pass).toBe(true)
  })

  test("fails a metric above half", () => {
    const result = compareSummaries([before], [summary({ ready: 2001, memory: 1000, cpu: 50 })])
    expect(result.pass).toBe(false)
    expect(result.failures).toHaveLength(1)
  })

  test("fails on a deadline miss even when everything is faster", () => {
    expect(compareSummaries([before], [summary({ ready: 100, memory: 100, cpu: 5, misses: 1 })]).pass).toBe(false)
  })

  test("fails when clock drift exceeds 70 ms", () => {
    expect(compareSummaries([before], [summary({ ready: 100, memory: 100, cpu: 5, drift: 71 })]).pass).toBe(false)
  })

  test("rejects smoke output", () => {
    expect(compareSummaries([before], [{ ...summary({ ready: 100, memory: 100, cpu: 5 }), smoke: true }]).pass).toBe(false)
  })

  test("fails when no stored before exists", () => {
    expect(compareSummaries([], [before]).pass).toBe(false)
  })
})
