export const median = (values: readonly number[]) => {
  const sorted = values.toSorted((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)

  return sorted.length % 2 === 1 ? (sorted[middle] ?? Number.NaN) : ((sorted[middle - 1] ?? Number.NaN) + (sorted[middle] ?? Number.NaN)) / 2
}

export const maximumSpreadOfMedian = 0.15

// A set is valid only if (max - min) <= 15% of its median; otherwise it is re-run on a quieter machine.
export const summarizeSet = (values: readonly number[]) => {
  const mid = median(values)
  const min = Math.min(...values)
  const max = Math.max(...values)
  const spread = mid > 0 ? (max - min) / mid : Number.NaN

  return { values: [...values], median: mid, min, max, spread, valid: values.length > 0 && mid > 0 && spread <= maximumSpreadOfMedian + Number.EPSILON }
}

export type SetSummary = ReturnType<typeof summarizeSet>

export const agreeWithin = (first: number, second: number, tolerance: number) => (
  Math.abs(first - second) <= tolerance * Math.max(first, second)
)
