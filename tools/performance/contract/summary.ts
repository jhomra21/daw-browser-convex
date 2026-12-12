import { summarizeSet } from "./stats"
import { primaryMetrics, zeroGates, type FixtureName, type RunResult, type SummaryFile, type Target } from "./spec"

// Collects the runs of one target and fixture into one entry of summary.json. A set is valid only if every primary
// metric's spread is within 15% of its median.
export const summarizeRuns = (target: Target, fixture: FixtureName, results: readonly RunResult[]): SummaryFile["sets"][number] => {
  const names = [...new Set(results.flatMap((result) => Object.keys(result.metrics)))]

  const metrics = Object.fromEntries(names.map((name) => [name, summarizeSet(results.flatMap((result) => result.metrics[name] === undefined ? [] : [result.metrics[name]]))]))

  const gates = Object.fromEntries(zeroGates[target].map((name) => [name, results.reduce((total, result) => total + (result.metrics[name] ?? 0), 0)]))
  const primary = primaryMetrics[target]

  return {
    target,
    fixture,
    runs: results.length,
    loadAverage1m: results.map((result) => result.loadAverage1m),
    metrics,
    zeroGates: gates,
    valid: primary.every((name) => metrics[name]?.valid === true),
  }
}
