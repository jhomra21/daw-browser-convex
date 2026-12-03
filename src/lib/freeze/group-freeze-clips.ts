import type { Clip } from '@daw-browser/timeline-core/types'

export type FreezeClipGroup = {
  startSec: number
  endSec: number
  clipIds: string[]
}

type GroupableClip = Pick<Clip, 'id' | 'startSec' | 'duration'>

/**
 * Splits a track's clips into render groups: clips whose gap is at most the maximum tail share one render.
 * Beyond `maxSegments` the groups with the smallest gaps merge, storing the silence between them.
 */
export const groupFreezeClips = (
  clips: readonly GroupableClip[],
  options: { maxTailSec?: number; maxSegments?: number } = {},
): FreezeClipGroup[] => {
  const { maxTailSec = 10, maxSegments = 64 } = options

  const sorted = [...clips].sort((left, right) => left.startSec - right.startSec || left.id.localeCompare(right.id))
  const groups: FreezeClipGroup[] = []

  for (const clip of sorted) {
    const group = groups[groups.length - 1]
    const endSec = clip.startSec + clip.duration

    if (group && clip.startSec - group.endSec <= maxTailSec) {
      group.endSec = Math.max(group.endSec, endSec)
      group.clipIds.push(clip.id)
    } else {
      groups.push({ startSec: clip.startSec, endSec, clipIds: [clip.id] })
    }
  }

  const surplus = groups.length - Math.max(1, maxSegments)

  if (surplus <= 0) return groups

  // Gaps between neighbouring groups are independent of each other, so the smallest ones merge in one pass.
  const mergedGapIndexes = new Set(
    groups.slice(1)
      .map((group, index) => ({ index, gap: group.startSec - groups[index]!.endSec }))
      .sort((left, right) => left.gap - right.gap || left.index - right.index)
      .slice(0, surplus)
      .map((entry) => entry.index),
  )

  return groups.reduce<FreezeClipGroup[]>((merged, group, index) => {
    const previous = merged[merged.length - 1]

    if (previous && mergedGapIndexes.has(index - 1)) {
      previous.endSec = Math.max(previous.endSec, group.endSec)
      previous.clipIds.push(...group.clipIds)
    } else {
      merged.push(group)
    }

    return merged
  }, [])
}
