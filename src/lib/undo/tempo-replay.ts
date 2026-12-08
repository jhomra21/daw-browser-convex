import { normalizeClipFades } from '@daw-browser/timeline-core/clip-fades'
import type { ProjectLocator } from '@daw-browser/shared'
import { retempoAutomationPoints, retempoClip, retempoSeconds } from '@daw-browser/timeline-core/retempo'
import { createTimelineTrackIndex } from '@daw-browser/timeline-core/track-index'
import type { Clip } from '@daw-browser/timeline-core/types'
import { buildHistoryRefIndex, resolveClipId } from './refs'
import type { Deps } from './exec'
import type { ClipSnapshot, ClipTiming, HistoryEntry } from './types'

type ClipKind = Pick<Clip, 'midi' | 'audioWarp'>

// Whether a clip follows beats is a property of the clip, not of the entry, so a timing is converted by what its clip is.
export type ClipKindOf = (clipRef: string) => ClipKind | undefined

// Fades are left out of the conversion: it would clamp them to the length at `toBpm` and history would keep the clamp. See clampFades.
const timingAt = (timing: ClipTiming, kind: ClipKind | undefined, fromBpm: number, toBpm: number): ClipTiming => ({
  ...timing,
  ...retempoClip({ ...timing, fades: undefined, midi: kind?.midi, audioWarp: timing.audioWarp ?? kind?.audioWarp }, fromBpm, toBpm),
})

// A snapshot's pad sits under `timing`. Fades are left out for the reason given at timingAt.
const snapshotAt = <Snapshot extends Pick<ClipSnapshot, 'startSec' | 'duration' | 'midi' | 'audioWarp' | 'timing'>>(clip: Snapshot, fromBpm: number, toBpm: number): Snapshot => {
  const patch = retempoClip({ ...clip, fades: undefined, leftPadSec: clip.timing?.leftPadSec }, fromBpm, toBpm)

  return { ...clip, startSec: patch.startSec, duration: patch.duration, timing: clip.timing && { ...clip.timing, leftPadSec: patch.leftPadSec } }
}

// A fade is clamped to the clip it is written to, at the write, so history still holds the fade the clip had.
export const clampFades = (timing: ClipTiming): ClipTiming => (
  timing.fades && timing.fades.fadeInSec + timing.fades.fadeOutSec > timing.duration
    ? { ...timing, fades: normalizeClipFades(timing.fades, timing.duration) }
    : timing
)

// A write that resolves after the tempo moved was converted again by the server, so the seconds the replay sent are not the
// rows' seconds; nothing projected from them is kept, and the snapshot shows the rows.
export const rebasedInFlight = (deps: Pick<Deps, 'getBpm' | 'basisTempoBpm'>) => (
  deps.basisTempoBpm !== undefined && deps.getBpm?.() !== deps.basisTempoBpm
)

const clipKindsOf = (entries: readonly HistoryEntry[], kindOf: ClipKindOf): ClipKindOf => {
  const created = new Map(entries.flatMap((entry) => entry.type === 'clip-create'
    ? [[entry.data.clip.clipRef, { midi: entry.data.clip.midi, audioWarp: entry.data.clip.audioWarp }] as const]
    : []))

  return (clipRef) => created.get(clipRef) ?? kindOf(clipRef)
}

// Moves an entry's seconds from the tempo they were made at to `toBpm`, in place: replay mutates entries anyway, and a
// converted entry stamped `toBpm` stays true to its beat for the next replay, whichever tempo that happens at.
// A section's children follow their own stamp, else the section's. Returns false for an entry that carries seconds this
// module does not convert; it keeps its stamp, so the server converts it from the tempo it was made at.
const retempoHistoryEntry = (entry: HistoryEntry, toBpm: number, kindOf: ClipKindOf, inheritedBpm?: number): boolean => {
  const fromBpm = entry.basisTempoBpm ?? inheritedBpm

  // A child's own stamp wins, so a section whose stamp already matches still visits its children.
  if (entry.type === 'section-edit') {
    const kinds = clipKindsOf(entry.data.entries, kindOf)

    for (const child of entry.data.entries) {
      const converted = retempoHistoryEntry(child, toBpm, kinds, fromBpm)

      if (!converted && child.basisTempoBpm === undefined && fromBpm !== undefined && fromBpm !== toBpm) child.basisTempoBpm = fromBpm
    }

    if (entry.basisTempoBpm !== undefined) entry.basisTempoBpm = toBpm

    return true
  }

  if (fromBpm === undefined || fromBpm === toBpm) return true

  switch (entry.type) {
    case 'clips-move':
      entry.data.moves = entry.data.moves.map((move) => ({
        ...move,
        from: { ...move.from, startSec: retempoSeconds(move.from.startSec, fromBpm, toBpm) },
        to: { ...move.to, startSec: retempoSeconds(move.to.startSec, fromBpm, toBpm) },
      }))
      break

    case 'clip-timing': {
      const kind = kindOf(entry.data.clipRef)
      entry.data.from = timingAt(entry.data.from, kind, fromBpm, toBpm)
      entry.data.to = timingAt(entry.data.to, kind, fromBpm, toBpm)
      break
    }

    case 'clip-create':
      entry.data.clip = snapshotAt(entry.data.clip, fromBpm, toBpm)
      break

    // A cloud clip comes back from its deletion record, which the server converts from the tempo it was deleted at.
    // This is the same conversion for the clip the timeline shows until that snapshot arrives.
    case 'clip-delete':
      entry.data.items = entry.data.items.map((item) => ({ ...item, clip: snapshotAt(item.clip, fromBpm, toBpm) }))
      break

    // The range is a beat range. The approval and operation key were issued for the old seconds, so redo asks for new ones.
    case 'control-range-delete':
      entry.data.startSec = retempoSeconds(entry.data.startSec, fromBpm, toBpm)
      entry.data.endSec = retempoSeconds(entry.data.endSec, fromBpm, toBpm)
      entry.data.deleteOperationId = undefined
      entry.data.deleteExpectedRevision = undefined
      entry.data.deleteApprovalToken = undefined
      break

    case 'locator-change': {
      const at = (locator: ProjectLocator | null) => locator && { ...locator, timeSec: retempoSeconds(locator.timeSec, fromBpm, toBpm) }
      entry.data.before = at(entry.data.before)
      entry.data.after = at(entry.data.after)
      break
    }

    case 'automation-envelope-change': {
      const { before, after } = entry.data
      entry.data.before = before && { ...before, points: retempoAutomationPoints(before.points, fromBpm, toBpm) }
      entry.data.after = after && { ...after, points: retempoAutomationPoints(after.points, fromBpm, toBpm) }
      break
    }

    default:
      return false
  }

  if (entry.basisTempoBpm !== undefined) entry.basisTempoBpm = toBpm

  return true
}

// A stamped cloud entry is converted to the project tempo now; the result is the tempo its seconds are at, so the server
// converts again only if the tempo moves in flight. An entry with no stamp, or a replay with no tempo source, is left as it is.
export const retempoForReplay = (entry: HistoryEntry, deps: Pick<Deps, 'getBpm' | 'getTracks' | 'getHistoryEntries'>) => {
  const bpm = entry.basisTempoBpm === undefined ? undefined : deps.getBpm?.()

  if (bpm === undefined || (bpm === entry.basisTempoBpm && entry.type !== 'section-edit')) return bpm

  const clipById = createTimelineTrackIndex(deps.getTracks()).clipById
  const index = buildHistoryRefIndex(deps.getHistoryEntries(), deps.getTracks())
  retempoHistoryEntry(entry, bpm, (clipRef) => clipById.get(resolveClipId(index, clipRef) ?? ''))

  return entry.basisTempoBpm
}
