import { describe, expect, test } from 'bun:test'

import { defaultTrackName } from './default-track-name'

describe('default track names', () => {
  test('number a track after its position when the name is free', () => {
    expect(defaultTrackName([], 'track', 0)).toBe('Track 1')
    expect(defaultTrackName(['Track 1', 'Track 2'], 'track', 2)).toBe('Track 3')
  })

  test('skip every name that is taken, including names pending creation', () => {
    expect(defaultTrackName(['Track 8', 'Track 9'], 'track', 7)).toBe('Track 10')
    expect(defaultTrackName(['Track 1', 'Keys', 'Track 3'], 'track', 2)).toBe('Track 4')
  })

  test('name groups and returns after their role', () => {
    expect(defaultTrackName(['Track 1', 'Track 2', 'Track 3'], 'group', 0)).toBe('Group')
    expect(defaultTrackName(['Group'], 'group', 0)).toBe('Group 2')
    expect(defaultTrackName(['Group', 'Group 2'], 'group', 5)).toBe('Group 3')
    expect(defaultTrackName(['Track 1'], 'return', 1)).toBe('Return 2')
  })
})
