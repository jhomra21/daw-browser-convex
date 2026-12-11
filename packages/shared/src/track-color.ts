import { normalizeTrackColor } from './clip-color'

// Stored on tracks as plain hex so the client, the local store and Convex all agree on one list. Ordered so neighbouring picks differ in hue.
export const TRACK_COLOR_PALETTE = [
  '#ec4899',
  '#eab308',
  '#14b8a6',
  '#a855f7',
  '#f97316',
  '#3b82f6',
  '#84cc16',
  '#d946ef',
  '#06b6d4',
  '#ef4444',
  '#22c55e',
  '#6366f1',
] as const

/** The first palette color that is least used by `tracks`, so colors fill gaps first and repeat in palette order once all are taken. */
export const nextTrackColor = (tracks: Iterable<{ color?: string | null }>): string => {
  const uses = new Map<string, number>(TRACK_COLOR_PALETTE.map((color) => [color, 0]))

  for (const track of tracks) {
    const color = normalizeTrackColor(track.color ?? undefined)
    const count = color === undefined ? undefined : uses.get(color)

    if (color !== undefined && count !== undefined) uses.set(color, count + 1)
  }

  return TRACK_COLOR_PALETTE.reduce((best, color) => (uses.get(color) ?? 0) < (uses.get(best) ?? 0) ? color : best)
}
