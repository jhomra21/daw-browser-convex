import { describe, expect, it } from 'bun:test'
import { groupFreezeClips } from './group-freeze-clips'

const clip = (id: string, startSec: number, duration: number) => ({ id, startSec, duration })

describe('freeze clip grouping', () => {
  it('returns no groups for no clips', () => {
    expect(groupFreezeClips([])).toEqual([])
  })

  it('splits on a gap larger than the maximum tail', () => {
    const groups = groupFreezeClips([clip('a', 0, 10), clip('b', 600, 10)])

    expect(groups).toEqual([
      { startSec: 0, endSec: 10, clipIds: ['a'] },
      { startSec: 600, endSec: 610, clipIds: ['b'] },
    ])
  })

  it('joins clips whose gap is at most the maximum tail', () => {
    expect(groupFreezeClips([clip('a', 0, 10), clip('b', 20, 5)], { maxTailSec: 10 })).toHaveLength(1)
    expect(groupFreezeClips([clip('a', 0, 10), clip('b', 20.5, 5)], { maxTailSec: 10 })).toHaveLength(2)
  })

  it('does not depend on input order or on clips not overlapping', () => {
    const groups = groupFreezeClips([clip('late', 100, 1), clip('long', 0, 50), clip('inside', 10, 5), clip('over', 40, 20)])

    expect(groups).toEqual([
      { startSec: 0, endSec: 60, clipIds: ['long', 'inside', 'over'] },
      { startSec: 100, endSec: 101, clipIds: ['late'] },
    ])
  })

  it('leaves exactly 64 groups alone', () => {
    const clips = Array.from({ length: 64 }, (_, index) => clip(`c${index}`, index * 100, 1))

    expect(groupFreezeClips(clips)).toHaveLength(64)
  })

  it('merges the groups with the smallest gaps first when there are more than 64', () => {
    // Gap i is 20 + i seconds, so gaps 0 and 1 are the smallest.
    let start = 0

    const clips = Array.from({ length: 66 }, (_, index) => {
      const next = clip(`c${index}`, start, 1)

      start += 1 + 20 + index

      return next
    })

    const groups = groupFreezeClips(clips)

    expect(groups).toHaveLength(64)
    expect(groups[0]?.clipIds).toEqual(['c0', 'c1', 'c2'])
    expect(groups.slice(1).every((group) => group.clipIds.length === 1)).toBe(true)
    expect(groups.flatMap((group) => group.clipIds)).toHaveLength(66)
  })

  it('keeps merged groups ordered, disjoint and covering every clip', () => {
    const clips = Array.from({ length: 200 }, (_, index) => clip(`c${index}`, index * 37 + (index % 7) * 5, 3))
    const groups = groupFreezeClips(clips, { maxSegments: 10, maxTailSec: 1 })

    expect(groups).toHaveLength(10)
    expect(groups.flatMap((group) => group.clipIds).sort()).toEqual(clips.map((entry) => entry.id).sort())

    for (let index = 1; index < groups.length; index += 1) {
      expect(groups[index]!.startSec).toBeGreaterThan(groups[index - 1]!.endSec)
    }
  })
})
