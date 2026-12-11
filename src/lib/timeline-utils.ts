import { calcNonOverlappingStart, willClipsOverlap } from '@daw-browser/timeline-core/clip-placement'
import type { Clip, Track } from '@daw-browser/timeline-core/types'

export const ARRANGEMENT_OVERVIEW_HEIGHT = 24 // px
export const RULER_HEIGHT = 32 // px
export const TIMELINE_HEADER_HEIGHT = ARRANGEMENT_OVERVIEW_HEIGHT + RULER_HEIGHT
export const LANE_HEIGHT = 96 // px per track lane
export const COLLAPSED_LANE_HEIGHT = 32 // px per collapsed track lane
export const GROUP_INDENT_PX = 16
export const GROUP_RAIL_WIDTH = 4
export const DEFAULT_AUTOMATION_LANE_HEIGHT = 48
const MIN_AUTOMATION_LANE_HEIGHT = 32
const MAX_AUTOMATION_LANE_HEIGHT = 160

type TimelineTrackScrollElement = {
  scrollTop: number
  getBoundingClientRect: () => Pick<DOMRect, 'top'>
}

export const FX_PANEL_HEIGHT_PX = 240

// What a device gets: the panel less the 4 px of chain padding above and below.
export const FX_DEVICE_HEIGHT_PX = FX_PANEL_HEIGHT_PX - 8

export const clampAutomationLaneHeight = (height: number) => (
  Math.max(MIN_AUTOMATION_LANE_HEIGHT, Math.min(MAX_AUTOMATION_LANE_HEIGHT, height))
)

export function timelineDurationSec(tracks: Track[]) {
  return Math.max(30, timelineContentEndSec(tracks) + 5)
}

export function timelineContentEndSec(tracks: Track[]) {
  let maxEnd = 0

  for (const t of tracks) {
    for (const c of t.clips) maxEnd = Math.max(maxEnd, c.startSec + c.duration)
  }

  return maxEnd
}

export function clientYToTimelineTrackY(
  clientY: number,
  scrollRef: TimelineTrackScrollElement,
) {
  const rect = scrollRef.getBoundingClientRect()

  return clientY - rect.top + (scrollRef.scrollTop || 0) - TIMELINE_HEADER_HEIGHT
}

export function willOverlap(clips: Clip[], excludeId: string | null, start: number, duration: number) {
  return willClipsOverlap(clips, excludeId, start, duration)
}

export function calcNonOverlapStart(clips: Clip[], excludeId: string | null, desiredStart: number, duration: number) {
  return calcNonOverlappingStart(clips, excludeId, desiredStart, duration)
}

export function gridStepSec(bpm: number, denom: number): number {
  const safeBpm = Math.max(1e-6, bpm || 0)

  return (60 / safeBpm) * (4 / Math.max(1, denom || 4))
}

export function quantizeSecToGrid(
  sec: number,
  bpm: number,
  denom: number,
  mode: 'round' | 'floor' | 'ceil' = 'round',
): number {
  const step = gridStepSec(bpm, denom)

  if (!Number.isFinite(step) || step <= 0) return Math.max(0, sec)
  const idx = sec / step
  let snappedIdx = idx

  if (mode === 'floor') snappedIdx = Math.floor(idx)
  else if (mode === 'ceil') snappedIdx = Math.ceil(idx)
  else snappedIdx = Math.round(idx)

  return Math.max(0, snappedIdx * step)
}

export function calcNonOverlapStartGridAligned(
  clips: Clip[],
  excludeId: string | null,
  desiredStart: number,
  duration: number,
  bpm: number,
  denom: number,
  mode: 'round' | 'floor' | 'ceil' = 'round',
): number {
  const safeBpm = Math.max(1e-6, bpm || 0)
  const step = (60 / safeBpm) * (4 / Math.max(1, denom || 4))

  if (!Number.isFinite(step) || step <= 0) {
    return calcNonOverlapStart(clips, excludeId, desiredStart, duration)
  }

  let start = quantizeSecToGrid(Math.max(0, desiredStart), bpm, denom, mode)

  const sorted = clips
    .filter(c => !excludeId || c.id !== excludeId)
    .slice()
    .sort((a, b) => a.startSec - b.startSec)
  // Align exactly to neighbors without leaving tiny gaps.

  // Pass 1: gap snapping when there is no overlap
  if (sorted.length > 0) {
    let prevEnd = -Infinity
    let nextStart = Infinity

    for (let i = 0; i < sorted.length; i++) {
      const c = sorted[i]
      const cEnd = c.startSec + c.duration

      if (cEnd <= start) prevEnd = Math.max(prevEnd, cEnd)

      if (c.startSec >= start) { nextStart = Math.min(nextStart, c.startSec); break }
    }

    // Inside a valid gap: only magnet to an edge when close to it; otherwise respect snapped grid position.
    const leftEdge = Number.isFinite(prevEnd) ? prevEnd : -Infinity
    const rightEdge = Number.isFinite(nextStart) ? nextStart - duration : Infinity

    if (start > leftEdge && start < rightEdge) {
      const threshold = step * 0.5
      const nearLeft = Number.isFinite(leftEdge) && Math.abs(start - leftEdge) <= threshold + 1e-7
      const nearRight = Number.isFinite(rightEdge) && Math.abs(rightEdge - start) <= threshold + 1e-7

      if (nearLeft) start = leftEdge
      else if (nearRight) start = rightEdge
    } else {
      // If snapped just outside the gap, allow snapping to the nearest edge within one grid step.
      // A clip at the timeline start leaves no room before it, so its edge would be a negative start.
      if (Number.isFinite(rightEdge) && rightEdge >= 0 && start >= rightEdge && (start - rightEdge) <= step + 1e-7) {
        start = rightEdge
      } else if (Number.isFinite(leftEdge) && start <= leftEdge && (leftEdge - start) <= step + 1e-7) {
        start = leftEdge
      }
    }

  }

  // Pass 2: if overlap remains, move forward by the smaller of (a) flush to edge, (b) next grid
  for (let i = 0; i < sorted.length; i++) {
    const c = sorted[i]

    if (start < c.startSec + c.duration && start + duration > c.startSec) {
      const edge = c.startSec + c.duration
      const snappedNext = quantizeSecToGrid(edge, bpm, denom, 'ceil')
      const candidateEdge = edge
      const candidateGrid = Math.max(start + step, snappedNext)
      const distEdge = Math.max(0, candidateEdge - start)
      const distGrid = Math.max(0, candidateGrid - start)
      start = distEdge <= distGrid ? candidateEdge : candidateGrid
      i = -1
    }
  }

  return start
}
