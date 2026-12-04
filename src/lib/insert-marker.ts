import type { Track } from '@daw-browser/timeline-core/types'
import type { TimelineTrackLayoutRow } from '~/lib/timeline-track-layout'

// The flashing marker that decides where playback starts. It is a point in time on the tracks it was placed on.
export type InsertMarker = { sec: number; trackIds: Track['id'][] }

export const DEFAULT_INSERT_MARKER: InsertMarker = { sec: 0, trackIds: [] }

const CLICK_SLOP_PX = 4

type Point = { x: number; y: number }

export const isClickWithoutDrag = (down: Point, up: Point) =>
  Math.abs(up.x - down.x) <= CLICK_SLOP_PX && Math.abs(up.y - down.y) <= CLICK_SLOP_PX

export const insertMarkerRows = (rows: readonly TimelineTrackLayoutRow[], marker: InsertMarker) => {
  const trackIds = new Set(marker.trackIds)

  return rows.filter((row) => trackIds.has(row.trackId))
}

type InsertMarkerLocatorInput = {
  isPlaying: () => boolean
  setMarker: (update: (current: InsertMarker) => InsertMarker) => void
  seek: (sec: number) => void
}

// While stopped the playhead is the marker, so every stopped move of one is a move of the other. While playing the
// marker moves only by a click in a lane or clip, Home/End or the position field; a ruler seek leaves it where it is.
export const createInsertMarkerLocator = (input: InsertMarkerLocatorInput) => ({
  place: (marker: InsertMarker) => {
    input.setMarker(() => marker)

    if (!input.isPlaying()) input.seek(marker.sec)
  },
  scrub: (sec: number) => {
    input.seek(sec)

    if (!input.isPlaying()) input.setMarker((current) => ({ ...current, sec }))
  },
  locate: (sec: number) => {
    input.seek(sec)
    input.setMarker((current) => ({ ...current, sec }))
  },
})
