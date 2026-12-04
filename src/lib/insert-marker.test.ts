import { describe, expect, test } from 'bun:test'
import {
  createInsertMarkerLocator,
  DEFAULT_INSERT_MARKER,
  insertMarkerRows,
  isClickWithoutDrag,
  type InsertMarker,
} from './insert-marker'

const mountLocator = (initialPlaying: boolean) => {
  let playing = initialPlaying
  let marker: InsertMarker = DEFAULT_INSERT_MARKER
  const seeks: number[] = []

  const locator = createInsertMarkerLocator({
    isPlaying: () => playing,
    setMarker: (update) => { marker = update(marker) },
    seek: (sec) => { seeks.push(sec) },
  })

  return { locator, marker: () => marker, seeks, setPlaying: (next: boolean) => { playing = next } }
}

describe('insert marker locator', () => {
  test('a lane click while stopped sets the marker and moves the playhead to it', () => {
    const fixture = mountLocator(false)
    fixture.locator.place({ sec: 5, trackIds: ['b'] })
    expect(fixture.marker()).toEqual({ sec: 5, trackIds: ['b'] })
    expect(fixture.seeks).toEqual([5])
  })

  test('a lane click while playing sets the marker and does not seek', () => {
    const fixture = mountLocator(true)
    fixture.locator.place({ sec: 5, trackIds: ['b'] })
    expect(fixture.marker()).toEqual({ sec: 5, trackIds: ['b'] })
    expect(fixture.seeks).toEqual([])
  })

  test('a ruler click while stopped moves the marker time and keeps its tracks', () => {
    const fixture = mountLocator(false)
    fixture.locator.place({ sec: 5, trackIds: ['b'] })
    fixture.locator.scrub(8)
    expect(fixture.marker()).toEqual({ sec: 8, trackIds: ['b'] })
    expect(fixture.seeks).toEqual([5, 8])
  })

  test('a ruler click while playing only seeks', () => {
    const fixture = mountLocator(true)
    fixture.locator.place({ sec: 5, trackIds: ['b'] })
    fixture.locator.scrub(8)
    expect(fixture.marker()).toEqual({ sec: 5, trackIds: ['b'] })
    expect(fixture.seeks).toEqual([8])
  })

  test('Home, End and the position field move the marker even while playing', () => {
    const fixture = mountLocator(true)
    fixture.locator.place({ sec: 5, trackIds: ['b'] })
    fixture.locator.locate(0)
    expect(fixture.marker()).toEqual({ sec: 0, trackIds: ['b'] })
    expect(fixture.seeks).toEqual([0])
  })
})

describe('insertMarkerRows', () => {
  const rows = ['a', 'b', 'c'].map((trackId, index) => ({
    trackId, topPx: index * 80, heightPx: 80, clipLaneHeightPx: 80, automationHeightPx: 0, depth: 0,
  }))

  test('keeps only the rows of the marker tracks', () => {
    expect(insertMarkerRows(rows, { sec: 1, trackIds: ['b'] }).map((row) => row.trackId)).toEqual(['b'])
  })

  test('draws nothing for a marker without tracks or with a deleted track', () => {
    expect(insertMarkerRows(rows, DEFAULT_INSERT_MARKER)).toEqual([])
    expect(insertMarkerRows(rows, { sec: 1, trackIds: ['gone'] })).toEqual([])
  })
})

describe('isClickWithoutDrag', () => {
  test('a release within the slop of the press is a click', () => {
    expect(isClickWithoutDrag({ x: 100, y: 50 }, { x: 103, y: 52 })).toBe(true)
  })

  test('a release beyond the slop is a drag', () => {
    expect(isClickWithoutDrag({ x: 100, y: 50 }, { x: 110, y: 50 })).toBe(false)
    expect(isClickWithoutDrag({ x: 100, y: 50 }, { x: 100, y: 60 })).toBe(false)
  })
})
