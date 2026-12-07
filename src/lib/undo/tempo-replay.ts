import { retempoAutomationPoints, retempoClip, retempoSeconds } from '@daw-browser/timeline-core/retempo'
import { createTimelineTrackIndex } from '@daw-browser/timeline-core/track-index'
import type { Clip } from '@daw-browser/timeline-core/types'
import { buildHistoryRefIndex, resolveClipId } from './refs'
import type { Deps } from './exec'
import type { ClipTiming, HistoryEntry } from './types'

type ClipKind = Pick<Clip, 'midi' | 'audioWarp'>

// Whether a clip follows beats is a property of the clip, not of the entry, so a timing is converted by what its clip is.
export type ClipKindOf = (clipRef: string) => ClipKind | undefined

const timingAt = (timing: ClipTiming, kind: ClipKind | undefined, fromBpm: number, toBpm: number): ClipTiming => ({
  ...timing,
  ...retempoClip({ ...timing, midi: kind?.midi, audioWarp: timing.audioWarp ?? kind?.audioWarp }, fromBpm, toBpm),
})

const clipKindsOf = (entries: readonly HistoryEntry[], kindOf: ClipKindOf): ClipKindOf => {
  const created = new Map(entries.flatMap((entry) => entry.type === 'clip-create'
    ? [[entry.data.clip.clipRef, { midi: entry.data.clip.midi, audioWarp: entry.data.clip.timing?.audioWarp }] as const]
    : []))

  return (clipRef) => created.get(clipRef) ?? kindOf(clipRef)
}

// Moves an entry's seconds from the tempo they were made at to `toBpm`, in place: replay mutates entries anyway, and a
// converted entry stamped `toBpm` stays true to its beat for the next replay, whichever tempo that happens at.
// A section's children follow their own stamp, else the section's. Returns false for an entry that carries seconds this
// module does not convert; it keeps its stamp, so the server converts it from the tempo it was made at.
const retempoHistoryEntry = (entry: HistoryEntry, toBpm: number, kindOf: ClipKindOf, inheritedBpm?: number): boolean => {
  const fromBpm = entry.basisTempoBpm ?? inheritedBpm

  if (fromBpm === undefined || fromBpm === toBpm) return true

  switch (entry.type) {
    case 'section-edit': {
      const kinds = clipKindsOf(entry.data.entries, kindOf)

      for (const child of entry.data.entries) {
        if (!retempoHistoryEntry(child, toBpm, kinds, fromBpm) && child.basisTempoBpm === undefined) child.basisTempoBpm = fromBpm
      }

      break
    }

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

    case 'clip-create': {
      const { clip } = entry.data
      const patch = retempoClip({ ...clip, ...clip.timing, audioWarp: clip.timing?.audioWarp }, fromBpm, toBpm)
      clip.startSec = patch.startSec
      clip.duration = patch.duration

      if (clip.timing) clip.timing = { ...clip.timing, leftPadSec: patch.leftPadSec, fades: patch.fades }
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

  if (bpm === undefined || bpm === entry.basisTempoBpm) return bpm

  const clipById = createTimelineTrackIndex(deps.getTracks()).clipById
  const index = buildHistoryRefIndex(deps.getHistoryEntries(), deps.getTracks())
  retempoHistoryEntry(entry, bpm, (clipRef) => clipById.get(resolveClipId(index, clipRef) ?? ''))

  return entry.basisTempoBpm
}
