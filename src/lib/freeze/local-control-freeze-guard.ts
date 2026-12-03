import type { LocalProjectEntityRow } from '~/lib/local-project-db'
import { TRACK_FREEZE_ROW_KIND } from '~/lib/local-project-rows'
import { frozenControlEditViolation } from './frozen-control-edits'
import { FrozenEditRefusedError } from './local-frozen-edit-guard'
import { readTrackFreezes } from './local-track-freeze-store'

type FrozenControlSnapshot = Parameters<typeof frozenControlEditViolation>[0]

/**
 * Refuses a control commit that changes a locked surface of a frozen track. Returns the removal keys of the
 * records whose track the commit deletes; freeze assets are untouched because the control projection hides them.
 */
export const guardFrozenControlCommit = (
  rows: readonly LocalProjectEntityRow[],
  before: FrozenControlSnapshot & { tracks: readonly { id: string }[] },
  after: FrozenControlSnapshot & { tracks: readonly { id: string }[] },
) => {
  const freezes = new Map(readTrackFreezes(rows.filter((row) => row.kind === TRACK_FREEZE_ROW_KIND)).map((freeze) => [freeze.trackId, freeze]))
  const remaining = new Set(after.tracks.map((track) => track.id))
  // A deleted track takes its devices and its record along; only the freezes that stay have a locked surface to compare.
  const violation = frozenControlEditViolation(before, after, new Map(Array.from(freezes).filter(([trackId]) => remaining.has(trackId))))

  if (violation) throw { code: 'validation', message: new FrozenEditRefusedError(violation).message }

  return Array.from(freezes.keys()).filter((trackId) => !remaining.has(trackId)).map((trackId) => `${TRACK_FREEZE_ROW_KIND}:${trackId}`)
}
