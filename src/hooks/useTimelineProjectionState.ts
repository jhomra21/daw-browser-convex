import { createEffect, createSignal, type Accessor } from 'solid-js'

import {
  buildServerTimelineIndex,
  isClipPatchReflected,
  isTrackEntryReflected,
  normalizedPersistedClip,
  type ClipTimelinePatch,
  type PendingTrackEntry,
  type TimelineViewLike,
} from '~/lib/resolve-timeline-tracks'
import type { Track } from '@daw-browser/timeline-core/types'
import type { ClipFades } from '@daw-browser/timeline-core/clip-fades'
import type { TimelineSnapshot } from '~/lib/timeline-repository/types'

type PendingClipCreate<TTrackId extends string = Track['id']> = { trackId: TTrackId; clip: Track['clips'][number] }

type TimelineProjectionSnapshot<TTrackId extends string = Track['id']> = {
  committedClipEditsById: Map<string, ClipTimelinePatch<TTrackId>>
  pendingTrackEntriesById: Map<TTrackId, PendingTrackEntry<TTrackId>>
  pendingClipCreatesById: Map<string, PendingClipCreate<TTrackId>>
  removedTrackIds: Set<TTrackId>
  removedClipIds: Set<string>
  pendingTrackLocksById: Map<TTrackId, string | null>
}

type UseTimelineProjectionStateOptions = {
  projectId: Accessor<string>
  serverData: Accessor<TimelineViewLike | undefined>
  rememberTrackProjection: (track: Pick<Track, 'id' | 'historyRef' | 'name'> | null | undefined) => void
  rememberClipHistoryRef: (clip: Pick<Track['clips'][number], 'id' | 'historyRef'> | null | undefined) => void
}

type UseTimelineProjectionStateReturn = {
  reconcileLocalSnapshot: (snapshot: TimelineSnapshot) => void
  /** Like `reconcileLocalSnapshot`, for a snapshot that replaced stored rows beside the timeline: its clips win over pending creates and committed edits of the same id. */
  adoptLocalSnapshot: (snapshot: TimelineSnapshot) => void
  /** For a snapshot that replaced the whole stored project (a restored backup): nothing the open timeline held before it applies. */
  replaceLocalSnapshot: (snapshot: TimelineSnapshot) => void
  hasReflectableOverlays: () => boolean
  pendingTrackEntriesById: Accessor<Map<Track['id'], PendingTrackEntry>>
  pendingClipCreatesById: Accessor<Map<string, PendingClipCreate>>
  removedTrackIds: Accessor<Set<Track['id']>>
  removedClipIds: Accessor<Set<string>>
  pendingTrackLocksById: Accessor<Map<Track['id'], string | null>>
  committedClipEditsById: Accessor<Map<string, ClipTimelinePatch>>
  draftClipEditsById: Accessor<Map<string, ClipTimelinePatch>>
  previewClipsByTrackId: Accessor<Map<Track['id'], Track['clips']>>
  insertLocalTrack: (track: Track, index: number) => void
  insertLocalClip: (trackId: Track['id'], clip: Track['clips'][number]) => void
  replaceLocalClip: (trackId: Track['id'], clip: Track['clips'][number]) => void
  removeLocalClips: (clipIds: Iterable<string>) => void
  removeLocalTrack: (trackId: Track['id']) => void
  updateLocalTrack: (track: Track, index: number, patch: Partial<Pick<Track, 'groupId' | 'outputTargetId' | 'collapsed' | 'color'>> & { index?: number }) => void
  setDraftClipTiming: (clipId: string, patch: ClipTimelinePatch | null) => void
  commitClipTiming: (clipId: string, patch: ClipTimelinePatch) => void
  commitClipAudioWarp: (clipId: string, audioWarp: Track['clips'][number]['audioWarp']) => void
  commitClipGain: (clipId: string, gain: number) => void
  commitClipFades: (clipId: string, fades: ClipFades) => void
  replaceDraftClipMoves: (moves: Array<{ clipId: string; trackId: Track['id']; startSec: number }>) => void
  clearDraftClipMoves: (clipIds: Iterable<string>) => void
  commitClipMoves: (moves: Array<{ clipId: string; trackId: Track['id']; startSec: number }>) => void
  setPreviewClipsByTrackId: (value: Map<Track['id'], Track['clips']>) => void
  setTrackLock: (trackId: Track['id'], lockedBy: string | null) => void
  clearTrackLock: (trackId: Track['id']) => void
}

export function reconcileTimelineProjectionSnapshot<TTrackId extends string>(
  current: TimelineProjectionSnapshot<TTrackId>,
  data: TimelineViewLike<TTrackId>,
): TimelineProjectionSnapshot<TTrackId> {
  const serverIndex = buildServerTimelineIndex(data)
  const clipRows = new Map(data.clips.map((clip) => [clip._id, clip]))

  const committedClipEditsById = (() => {
    let next: Map<string, ClipTimelinePatch<TTrackId>> | null = null

    for (const [clipId, patch] of current.committedClipEditsById) {
      const serverClip = serverIndex.clipRowsById.get(clipId)

      if (!serverClip) continue

      if (!isClipPatchReflected(patch, serverClip)) continue

      if (!next) next = new Map(current.committedClipEditsById)
      next.delete(clipId)
    }

    return next ?? current.committedClipEditsById
  })()

  const pendingTrackEntriesById = (() => {
    let next: Map<TTrackId, PendingTrackEntry<TTrackId>> | null = null

    for (const [trackId, entry] of current.pendingTrackEntriesById) {
      const serverTrack = serverIndex.trackRowsById.get(trackId)

      if (!serverTrack || !isTrackEntryReflected(entry, serverTrack)) continue

      if (!next) next = new Map(current.pendingTrackEntriesById)
      next.delete(trackId)
    }

    return next ?? current.pendingTrackEntriesById
  })()

  const pendingClipCreatesById = (() => {
    let next: Map<string, PendingClipCreate<TTrackId>> | null = null

    for (const [clipId, pending] of current.pendingClipCreatesById) {
      const row = clipRows.get(clipId)
      const normalized = serverIndex.clipRowsById.get(clipId)

      if (!row || !normalized || pending.trackId !== row.trackId
        || JSON.stringify(normalizedPersistedClip({ ...row, id: row._id, fades: normalized.fades }))
          !== JSON.stringify(normalizedPersistedClip(pending.clip))) continue

      if (!next) next = new Map(current.pendingClipCreatesById)
      next.delete(clipId)
    }

    return next ?? current.pendingClipCreatesById
  })()

  const removedTrackIds = (() => {
    const next = new Set<TTrackId>(Array.from(current.removedTrackIds).filter((trackId) => serverIndex.trackIds.has(trackId)))

    return next.size === current.removedTrackIds.size ? current.removedTrackIds : next
  })()

  const removedClipIds = (() => {
    const next = new Set(Array.from(current.removedClipIds).filter((clipId) => serverIndex.clipIds.has(clipId)))

    return next.size === current.removedClipIds.size ? current.removedClipIds : next
  })()

  const pendingTrackLocksById = (() => {
    let next: Map<TTrackId, string | null> | null = null

    for (const [trackId, lockedBy] of current.pendingTrackLocksById) {
      if (serverIndex.trackLocksById.get(trackId) !== lockedBy) continue

      if (!next) next = new Map(current.pendingTrackLocksById)
      next.delete(trackId)
    }

    return next ?? current.pendingTrackLocksById
  })()

  return {
    committedClipEditsById,
    pendingTrackEntriesById,
    pendingClipCreatesById,
    removedTrackIds,
    removedClipIds,
    pendingTrackLocksById,
  }
}

function collectTrackClipIds(options: {
  trackId: Track['id']
  serverData: TimelineViewLike | undefined
  pendingClipCreatesById: Map<string, PendingClipCreate>
  removedClipIds: Set<string>
  committedClipEditsById: Map<string, ClipTimelinePatch>
  draftClipEditsById: Map<string, ClipTimelinePatch>
}): Set<string> {
  const clipIds = new Set<string>()

  const assignClipTrack = (clipId: string, trackId: Track['id']) => {
    if (trackId === options.trackId) {
      clipIds.add(clipId)
    } else {
      clipIds.delete(clipId)
    }
  }

  if (options.serverData) {
    for (const clip of options.serverData.clips) {
      const clipId = String(clip._id)

      if (options.removedClipIds.has(clipId)) continue
      assignClipTrack(clipId, clip.trackId)
    }
  }

  for (const [clipId, pending] of options.pendingClipCreatesById) {
    if (options.removedClipIds.has(clipId)) continue
    assignClipTrack(clipId, pending.trackId)
  }

  const applyPatchMap = (patches: Map<string, ClipTimelinePatch>) => {
    for (const [clipId, patch] of patches) {
      if (options.removedClipIds.has(clipId) || patch.trackId === undefined) continue
      assignClipTrack(clipId, patch.trackId)
    }
  }

  applyPatchMap(options.committedClipEditsById)
  applyPatchMap(options.draftClipEditsById)

  return clipIds
}

const hasClipTimelinePatchFields = (patch: ClipTimelinePatch) => (
  patch.trackId !== undefined
  || patch.startSec !== undefined
  || patch.duration !== undefined
  || patch.leftPadSec !== undefined
  || patch.bufferOffsetSec !== undefined
  || patch.audioWarp !== undefined
  || patch.gain !== undefined
  || patch.fades !== undefined
  || patch.midiOffsetBeats !== undefined
)

export const clearClipMovePatch = (patch: ClipTimelinePatch): ClipTimelinePatch | null => {
  const remaining: ClipTimelinePatch = { ...patch }
  delete remaining.trackId
  delete remaining.startSec

  return hasClipTimelinePatchFields(remaining) ? remaining : null
}

export function useTimelineProjectionState(
  options: UseTimelineProjectionStateOptions,
): UseTimelineProjectionStateReturn {
  const [pendingTrackEntriesById, setPendingTrackEntriesById] = createSignal<Map<Track['id'], PendingTrackEntry>>(new Map())
  const [pendingClipCreatesById, setPendingClipCreatesById] = createSignal<Map<string, PendingClipCreate>>(new Map())
  const [removedTrackIds, setRemovedTrackIds] = createSignal<Set<Track['id']>>(new Set())
  const [removedClipIds, setRemovedClipIds] = createSignal<Set<string>>(new Set<string>())
  const [pendingTrackLocksById, setPendingTrackLocksById] = createSignal<Map<Track['id'], string | null>>(new Map())
  const [committedClipEditsById, setCommittedClipEditsById] = createSignal<Map<string, ClipTimelinePatch>>(new Map())
  const [draftClipEditsById, setDraftClipEditsById] = createSignal<Map<string, ClipTimelinePatch>>(new Map())
  const [previewClipsByTrackId, setPreviewClipsByTrackId] = createSignal<Map<Track['id'], Track['clips']>>(new Map())

  const clearOverlays = () => {
    setPendingTrackEntriesById(new Map())
    setPendingClipCreatesById(new Map())
    setRemovedTrackIds(new Set<Track['id']>())
    setRemovedClipIds(new Set<string>())
    setPendingTrackLocksById(new Map())
    setCommittedClipEditsById(new Map<string, ClipTimelinePatch>())
    setDraftClipEditsById(new Map<string, ClipTimelinePatch>())
    setPreviewClipsByTrackId(new Map())
  }

  createEffect(options.projectId, clearOverlays)

  const reconcileWith = (data: TimelineViewLike) => reconcileTimelineProjectionSnapshot({
    committedClipEditsById: committedClipEditsById(),
    pendingTrackEntriesById: pendingTrackEntriesById(),
    pendingClipCreatesById: pendingClipCreatesById(),
    removedTrackIds: removedTrackIds(),
    removedClipIds: removedClipIds(),
    pendingTrackLocksById: pendingTrackLocksById(),
  }, data)

  const applyReconciled = (next: ReturnType<typeof reconcileWith>) => {
    setCommittedClipEditsById(next.committedClipEditsById)
    setPendingTrackEntriesById(next.pendingTrackEntriesById)
    setPendingClipCreatesById(next.pendingClipCreatesById)
    setRemovedTrackIds(next.removedTrackIds)
    setRemovedClipIds(next.removedClipIds)
    setPendingTrackLocksById(next.pendingTrackLocksById)
  }

  const reconcile = (data: TimelineViewLike) => applyReconciled(reconcileWith(data))

  createEffect(
    () => {
      const data = options.serverData()

      // The query layer rewrites its store in place, so the view's identity never changes: reconciling here tracks the rows and pending maps it actually reads.
      return data ? reconcileWith(data) : undefined
    },
    (next) => {
      if (next) applyReconciled(next)
    },
  )

  const clearDraftClipMoves = (clipIds: Iterable<string>) => {
    const targetIds = new Set(clipIds)
    setDraftClipEditsById((current) => {
      let next: Map<string, ClipTimelinePatch> | null = null

      for (const clipId of targetIds) {
        const patch = current.get(clipId)

        if (!patch) continue
        const remaining = clearClipMovePatch(patch)

        if (!next) next = new Map(current)

        if (remaining) {
          next.set(clipId, remaining)
        } else {
          next.delete(clipId)
        }
      }

      return next ?? current
    })
  }

  const clearDraftClipAudioWarp = (clipId: string) => {
    setDraftClipEditsById((current) => {
      const patch = current.get(clipId)

      if (!patch?.audioWarp) return current
      const remaining: ClipTimelinePatch = { ...patch }
      delete remaining.audioWarp
      const next = new Map(current)

      if (hasClipTimelinePatchFields(remaining)) {
        next.set(clipId, remaining)
      } else {
        next.delete(clipId)
      }

      return next
    })
  }

  const commitClipGain = (clipId: string, gain: number) => {
    setCommittedClipEditsById((current) => new Map(current).set(clipId, { ...current.get(clipId), gain }))
  }

  const commitClipFades = (clipId: string, fades: ClipFades) => {
    setCommittedClipEditsById((current) => new Map(current).set(clipId, {
      ...current.get(clipId),
      fades,
    }))
  }

  const removeLocalClips = (clipIds: Iterable<string>) => {
    const removed = new Set(clipIds)

    if (removed.size === 0) return
    setPendingClipCreatesById((current) => {
      let next: Map<string, PendingClipCreate> | null = null

      for (const clipId of removed) {
        if (!current.has(clipId)) continue

        if (!next) next = new Map(current)
        next.delete(clipId)
      }

      return next ?? current
    })
    setRemovedClipIds((current) => {
      const next = new Set(current)

      for (const clipId of removed) next.add(clipId)

      return next
    })
    clearDraftClipMoves(removed)
    setCommittedClipEditsById((current) => {
      let next: Map<string, ClipTimelinePatch> | null = null

      for (const clipId of removed) {
        if (!current.has(clipId)) continue

        if (!next) next = new Map(current)
        next.delete(clipId)
      }

      return next ?? current
    })
  }

  const reconcileLocalSnapshot = (snapshot: TimelineSnapshot) => reconcile({
    tracks: snapshot.tracks.map((track) => ({ ...track, _id: track.id })),
    clips: snapshot.clips.map((clip) => ({ ...clip, _id: clip.id })),
  })

  return {
    reconcileLocalSnapshot,
    replaceLocalSnapshot: (snapshot) => {
      reconcileLocalSnapshot(snapshot)
      clearOverlays()
    },
    adoptLocalSnapshot: (snapshot) => {
      reconcileLocalSnapshot(snapshot)
      const stored = new Set(snapshot.clips.map((clip) => clip.id))
      const withoutStored = <Value>(current: Map<string, Value>) => new Map([...current].filter(([clipId]) => !stored.has(clipId)))

      setPendingClipCreatesById(withoutStored)
      setCommittedClipEditsById(withoutStored)
    },
    hasReflectableOverlays: () => (
      committedClipEditsById().size > 0
      || pendingTrackEntriesById().size > 0
      || pendingClipCreatesById().size > 0
      || removedTrackIds().size > 0
      || removedClipIds().size > 0
      || pendingTrackLocksById().size > 0
    ),
    pendingTrackEntriesById,
    pendingClipCreatesById,
    removedTrackIds,
    removedClipIds,
    pendingTrackLocksById,
    committedClipEditsById,
    draftClipEditsById,
    previewClipsByTrackId,
    insertLocalTrack: (track, index) => {
      options.rememberTrackProjection(track)
      setRemovedTrackIds((current) => {
        if (!current.has(track.id)) return current
        const next = new Set(current)
        next.delete(track.id)

        return next
      })
      setPendingTrackEntriesById((current) => {
        const next = new Map(current)
        next.set(track.id, { index, track })

        return next
      })
    },
    insertLocalClip: (trackId, clip) => {
      options.rememberClipHistoryRef(clip)
      setRemovedClipIds((current) => {
        if (!current.has(clip.id)) return current
        const next = new Set(current)
        next.delete(clip.id)

        return next
      })
      setPendingClipCreatesById((current) => {
        const next = new Map(current)
        next.set(clip.id, { trackId, clip })

        return next
      })
    },
    replaceLocalClip: (trackId, clip) => {
      options.rememberClipHistoryRef(clip)
      setPendingClipCreatesById((current) => {
        const next = new Map(current)
        next.set(clip.id, { trackId, clip })

        return next
      })
    },
    removeLocalClips,
    removeLocalTrack: (trackId) => {
      const clipIds = collectTrackClipIds({
        trackId,
        serverData: options.serverData(),
        pendingClipCreatesById: pendingClipCreatesById(),
        removedClipIds: removedClipIds(),
        committedClipEditsById: committedClipEditsById(),
        draftClipEditsById: draftClipEditsById(),
      })

      setPendingTrackEntriesById((current) => {
        if (!current.has(trackId)) return current
        const next = new Map(current)
        next.delete(trackId)

        return next
      })
      setRemovedTrackIds((current) => {
        const next = new Set(current)
        next.add(trackId)

        return next
      })

      if (clipIds.size > 0) {
        removeLocalClips(clipIds)
      }
    },
    updateLocalTrack: (track, index, patch) => {
      const trackId = track.id
      setPendingTrackEntriesById((current) => {
        const previous = current.get(trackId)
        const base = previous?.track ?? track
        const next = new Map(current)
        next.set(trackId, {
          index: patch.index ?? previous?.index ?? index,
          track: {
            ...base,
            ...patch,
          },
        })

        return next
      })
    },
    setDraftClipTiming: (clipId, patch) => {
      setDraftClipEditsById((current) => {
        const next = new Map(current)

        if (!patch) {
          next.delete(clipId)

          return next
        }

        next.set(clipId, patch)

        return next
      })
    },
    commitClipTiming: (clipId, patch) => {
      setDraftClipEditsById((current) => {
        if (!current.has(clipId)) return current
        const next = new Map(current)
        next.delete(clipId)

        return next
      })
      setCommittedClipEditsById((current) => {
        const next = new Map(current)
        next.set(clipId, {
          ...current.get(clipId),
          ...patch,
        })

        return next
      })
    },
    commitClipAudioWarp: (clipId, audioWarp) => {
      clearDraftClipAudioWarp(clipId)
      setCommittedClipEditsById((current) => {
        const next = new Map(current)
        next.set(clipId, {
          ...current.get(clipId),
          audioWarp,
        })

        return next
      })
    },
    commitClipGain,
    commitClipFades,
    replaceDraftClipMoves: (moves) => {
      const moveIds = new Set(moves.map((move) => move.clipId))
      setDraftClipEditsById((current) => {
        let next: Map<string, ClipTimelinePatch> | null = null

        for (const [clipId, patch] of current) {
          if (!moveIds.has(clipId)) continue

          if (patch.duration !== undefined || patch.leftPadSec !== undefined || patch.bufferOffsetSec !== undefined || patch.audioWarp !== undefined || patch.midiOffsetBeats !== undefined) continue

          if (!next) next = new Map(current)
          next.delete(clipId)
        }

        for (const move of moves) {
          const previous = current.get(move.clipId)

          if (previous?.trackId === move.trackId && previous.startSec === move.startSec) continue

          if (!next) next = new Map(current)
          next.set(move.clipId, {
            ...previous,
            trackId: move.trackId,
            startSec: move.startSec,
          })
        }

        return next ?? current
      })
    },
    clearDraftClipMoves,
    commitClipMoves: (moves) => {
      clearDraftClipMoves(moves.map((move) => move.clipId))
      setCommittedClipEditsById((current) => {
        const next = new Map(current)

        for (const move of moves) {
          const previous = current.get(move.clipId)
          next.set(move.clipId, {
            ...previous,
            trackId: move.trackId,
            startSec: move.startSec,
          })
        }

        return next
      })
    },
    setPreviewClipsByTrackId: setPreviewClipsByTrackId,
    setTrackLock: (trackId, lockedBy) => {
      setPendingTrackLocksById((current) => {
        const next = new Map(current)
        next.set(trackId, lockedBy)

        return next
      })
    },
    clearTrackLock: (trackId) => {
      setPendingTrackLocksById((current) => {
        if (!current.has(trackId)) return current
        const next = new Map(current)
        next.delete(trackId)

        return next
      })
    },
  }
}
