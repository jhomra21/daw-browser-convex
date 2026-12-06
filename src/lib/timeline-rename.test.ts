import { describe, expect, test } from 'bun:test'
import { resolveTimelineRenameTarget, resolveTimelineRenameValue } from './timeline-rename'

describe('timeline rename target', () => {
  test('prefers one selected clip, then a focused locator, then the selected track', () => {
    expect(resolveTimelineRenameTarget({
      selectedClipIds: ['clip-1'],
      focusedLocatorId: 'locator-1',
      selectedTrackId: 'track-1',
    })).toEqual({ kind: 'clip', id: 'clip-1' })

    expect(resolveTimelineRenameTarget({
      selectedClipIds: [],
      focusedLocatorId: 'locator-1',
      selectedTrackId: 'track-1',
    })).toEqual({ kind: 'locator', id: 'locator-1' })

    expect(resolveTimelineRenameTarget({
      selectedClipIds: [],
      focusedLocatorId: undefined,
      selectedTrackId: 'track-1',
    })).toEqual({ kind: 'track', id: 'track-1' })
  })

  test('skips a hidden selected clip and falls through to locator or selected track', () => {
    expect(resolveTimelineRenameTarget({
      selectedClipIds: ['clip-1'],
      collapsedClipIds: new Set(['clip-1']),
      focusedLocatorId: 'locator-1',
      selectedTrackId: 'track-1',
    })).toEqual({ kind: 'locator', id: 'locator-1' })

    expect(resolveTimelineRenameTarget({
      selectedClipIds: ['clip-1'],
      collapsedClipIds: new Set(['clip-1']),
      focusedLocatorId: undefined,
      selectedTrackId: 'track-1',
    })).toEqual({ kind: 'track', id: 'track-1' })

    expect(resolveTimelineRenameTarget({
      selectedClipIds: ['clip-1'],
      collapsedClipIds: new Set(['clip-1']),
      focusedLocatorId: undefined,
      selectedTrackId: undefined,
    })).toBeUndefined()
  })

  test('does not choose a target for multiple clips or an empty selection', () => {
    expect(resolveTimelineRenameTarget({
      selectedClipIds: ['clip-1', 'clip-2'],
      focusedLocatorId: undefined,
      selectedTrackId: undefined,
    })).toBeUndefined()

    // Selecting clips selects their track too; that track is not a second target.
    expect(resolveTimelineRenameTarget({
      selectedClipIds: ['clip-1', 'clip-2'],
      focusedLocatorId: undefined,
      selectedTrackId: 'track-1',
    })).toBeUndefined()

    expect(resolveTimelineRenameTarget({
      selectedClipIds: ['clip-1', 'clip-2'],
      focusedLocatorId: 'locator-1',
      selectedTrackId: 'track-1',
    })).toEqual({ kind: 'locator', id: 'locator-1' })

    expect(resolveTimelineRenameTarget({
      selectedClipIds: [],
      focusedLocatorId: undefined,
      selectedTrackId: undefined,
    })).toBeUndefined()
  })
})

describe('timeline rename value', () => {
  test('trims names, rejects empty names, and skips unchanged names', () => {
    expect(resolveTimelineRenameValue('  New name  ', 'Old name')).toBe('New name')
    expect(resolveTimelineRenameValue('   ', 'Old name')).toBeUndefined()
    expect(resolveTimelineRenameValue(' Old name ', 'Old name')).toBeUndefined()
  })
})
