export const collectTimelineMarkerIndices = (
  first: number,
  last: number,
  stepSec: number,
  rulerWidthPx: number,
  timeToX: (timeSec: number) => number,
  isExcluded?: (positionPx: number, index: number) => boolean,
) => {
  if (!(Number.isFinite(stepSec) && stepSec > 0) || last < first) return []

  const indices: number[] = []

  for (let index = first; index <= last; index += 1) {
    const positionPx = timeToX(index * stepSec)

    if (positionPx <= rulerWidthPx && !isExcluded?.(positionPx, index)) {
      indices.push(index)
    }
  }

  return indices
}
