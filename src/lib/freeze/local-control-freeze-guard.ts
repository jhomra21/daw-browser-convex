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
  const violation = frozenControlEditViolation(before, after, freezes)

  if (violation) throw { code: 'validation', message: new FrozenEditRefusedError(violation).message }

  const remaining = new Set(after.tracks.map((track) => track.id))

  return Array.from(freezes.keys()).filter((trackId) => !remaining.has(trackId)).map((trackId) => `${TRACK_FREEZE_ROW_KIND}:${trackId}`)
}
