import { primaryMetrics, type SummaryFile } from "./spec"

export const requiredRatio = 0.5
export const maximumClockDriftMs = 70


export type GateRow = { target: string; fixture: string; metric: string; before: number; after: number; ratio: number; pass: boolean }

export type GateResult = { rows: GateRow[]; failures: string[]; pass: boolean }

const medianOf = (set: SummaryFile["sets"][number], metric: string) => set.metrics[metric]?.median

// Pass means: every primary metric of every target and fixture is at most half the stored "before" median, the "after" set is
// valid, no native deadline miss, rejected block or worklet fault occurred, and the web clock drift stays within 70 ms.
export const compareSummaries = (before: readonly SummaryFile[], after: readonly SummaryFile[]): GateResult => {
  const rows: GateRow[] = []
  const failures: string[] = []
  const stored = before.flatMap((summary) => summary.sets)

  if ([...before, ...after].some((summary) => summary.smoke)) failures.push("a smoke run (busy machine) cannot be used for the gate")

  for (const current of after.flatMap((summary) => summary.sets)) {
    const label = `${current.target}/${current.fixture}`
    const reference = stored.find((set) => set.target === current.target && set.fixture === current.fixture)

    if (!reference) {
      failures.push(`${label}: no stored before set`)
      continue
    }

    if (!current.valid) failures.push(`${label}: after set is not valid (spread above 15% of a primary median)`)

    for (const metric of primaryMetrics[current.target]) {
      const was = medianOf(reference, metric)
      const now = medianOf(current, metric)

      if (was === undefined || now === undefined) {
        failures.push(`${label}: ${metric} missing`)
        continue
      }

      const ratio = now / was
      const pass = ratio <= requiredRatio
      rows.push({ target: current.target, fixture: current.fixture, metric, before: was, after: now, ratio, pass })

      if (!pass) failures.push(`${label}: ${metric} is ${(ratio * 100).toFixed(0)}% of before (needs at most 50%)`)
    }

    for (const [gate, total] of Object.entries(current.zeroGates)) {
      if (total !== 0) failures.push(`${label}: ${gate} is ${total}, must be 0`)
    }

    const drift = current.metrics.audioClockDriftMs

    if (drift && drift.max > maximumClockDriftMs) failures.push(`${label}: audio clock drift ${drift.max.toFixed(1)} ms exceeds ${maximumClockDriftMs} ms`)
  }

  return { rows, failures, pass: failures.length === 0 && rows.length > 0 }
}
