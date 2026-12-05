import { createEffect, createMemo, createSignal, type Accessor } from 'solid-js'
import type { FunctionReturnType } from 'convex/server'

import { convexApi, useConvexQuery } from '~/lib/convex'
import { assert, assertDefined, isLocalId } from '@daw-browser/shared'
import {
  buildOptimisticGrantScopeKey,
  isOptimisticGrantScopeCurrent,
  type OptimisticGrantScope,
} from '~/lib/optimistic-grant-scope'
import type { PendingTrackEntry } from '~/lib/resolve-timeline-tracks'
import type { TimelineSnapshot } from '~/lib/timeline-repository/types'
import type { Track, TrackRouting, TrackSend } from '@daw-browser/timeline-core/types'

type ProjectedTimelineRouting = TrackRouting & { sends: TrackSend[] }

type OptimisticGrantState = 'pending' | 'seen'

type PendingClipCreate = { trackId: Track['id']; clip: Track['clips'][number] }

type UseProjectedTimelineModelOptions = {
  projectId: Accessor<string>
  userId: Accessor<string>
  fullViewData: Accessor<FunctionReturnType<typeof convexApi.timeline.fullView> | undefined>
  localSnapshot: Accessor<TimelineSnapshot | null>
  pendingTrackEntriesById: Accessor<Map<Track['id'], PendingTrackEntry>>
  pendingClipCreatesById: Accessor<Map<string, PendingClipCreate>>
  removedTrackIds: Accessor<Set<Track['id']>>
  removedClipIds: Accessor<Set<string>>
  /** A project that refuses every track and clip write, such as a local project that is being moved to the cloud. */
  readOnly?: Accessor<boolean>
}

type UseProjectedTimelineModelReturn = {
  writableTrackIds: Accessor<Set<Track['id']>>
  writableClipIds: Accessor<Set<string>>
  optimisticTrackIds: Accessor<Set<Track['id']>>
  canWriteTrack: (trackId: Track['id']) => boolean
  canWriteClip: (clipId: string) => boolean
  grantTrackWrite: (trackId: Track['id'] | null | undefined, scope?: OptimisticGrantScope | null) => void
  grantClipWrite: (clipId: string | null | undefined, scope?: OptimisticGrantScope | null) => void
  grantClipWrites: (clipIds: Iterable<string>, scope?: OptimisticGrantScope | null) => void
  serverTrackState: Accessor<{
    serverVolumes: Map<Track['id'], number>
    serverPans: Map<Track['id'], number>
    serverMuted: Map<Track['id'], boolean>
    serverSoloed: Map<Track['id'], boolean>
    serverRouting: Map<Track['id'], ProjectedTimelineRouting>
  } | null>
}

const addIdsToMap = <TId extends string>(current: Map<TId, OptimisticGrantState>, ids: Iterable<TId>) => {
  let next: Map<TId, OptimisticGrantState> | null = null

  for (const id of ids) {
    if (!id) continue
    const existing = (next ?? current).get(id)

    if (existing) continue

    if (!next) next = new Map(current)
    next.set(id, 'pending')
  }

  return next ?? current
}

const mergeIdSets = <TId extends string>(serverIds: Set<TId>, optimisticIds: Iterable<TId>) => {
  const merged = new Set(serverIds)

  for (const id of optimisticIds) {
    merged.add(id)
  }

  return merged
}

const reconcileOptimisticGrants = <TId extends string>(
  current: Map<TId, OptimisticGrantState>,
  existingIds: Set<TId>,
  serverIds: Set<TId>,
) => {
  let next: Map<TId, OptimisticGrantState> | null = null

  for (const [id, state] of current) {
    if (serverIds.has(id)) {
      if (!next) next = new Map(current)
      next.delete(id)
      continue
    }

    if (state === 'pending' && existingIds.has(id)) {
      if (!next) next = new Map(current)
      next.set(id, 'seen')
      continue
    }

    if (state === 'seen' && !existingIds.has(id)) {
      if (!next) next = new Map(current)
      next.delete(id)
    }
  }

  if (!next) return current

  if (next.size === current.size) {
    let unchanged = true

    for (const [id, state] of next) {
      if (current.get(id) !== state) {
        unchanged = false
        break
      }
    }

    if (unchanged) return current
  }

  return next
}

export function useProjectedTimelineModel(
  options: UseProjectedTimelineModelOptions,
): UseProjectedTimelineModelReturn {
  const [optimisticTrackWriteIds, setOptimisticTrackWriteIds] = createSignal<Map<Track['id'], OptimisticGrantState>>(new Map())
  const [optimisticClipWriteIds, setOptimisticClipWriteIds] = createSignal<Map<string, OptimisticGrantState>>(new Map<string, OptimisticGrantState>())

  const ownedTracksQ = useConvexQuery(
    convexApi.ownerships.listOwnedTrackIds,
    () => {
      const projectId = options.projectId()
      const userId = options.userId()

      if (isLocalId('project', projectId)) return null

      return projectId && userId ? { projectId } : null
    },
    () => ['owned-tracks', options.projectId(), options.userId()],
  )

  const ownedClipsQ = useConvexQuery(
    convexApi.ownerships.listOwnedClipIds,
    () => {
      const projectId = options.projectId()
      const userId = options.userId()

      if (isLocalId('project', projectId)) return null

      return projectId && userId ? { projectId } : null
    },
    () => ['owned-clips', options.projectId(), options.userId()],
  )

  const existingTrackIds = createMemo(() => {
    const trackIds = new Set<Track['id']>()
    const data = options.fullViewData()

    if (data) {
      for (const track of data.tracks) {
        if (!options.removedTrackIds().has(track._id)) {
          trackIds.add(track._id)
        }
      }
    }

    if (isLocalId('project', options.projectId())) {
      const localSnapshot = options.localSnapshot()

      if (localSnapshot) {
        for (const track of localSnapshot.tracks) {
          if (!options.removedTrackIds().has(track.id)) {
            trackIds.add(track.id)
          }
        }
      }
    }

    for (const [trackId] of options.pendingTrackEntriesById()) {
      trackIds.add(trackId)
    }

    return trackIds
  })

  const existingClipIds = createMemo(() => {
    const clipIds = new Set<string>()
    const data = options.fullViewData()

    if (data) {
      for (const clip of data.clips) {
        const clipId = String(clip._id)

        if (!options.removedClipIds().has(clipId)) {
          clipIds.add(clipId)
        }
      }
    }

    if (isLocalId('project', options.projectId())) {
      const localSnapshot = options.localSnapshot()

      if (localSnapshot) {
        for (const clip of localSnapshot.clips) {
          if (!options.removedClipIds().has(clip.id)) {
            clipIds.add(clip.id)
          }
        }
      }
    }

    for (const [clipId] of options.pendingClipCreatesById()) {
      clipIds.add(clipId)
    }

    return clipIds
  })

  const ownedTrackIds = createMemo(() => {
    if (isLocalId('project', options.projectId())) return existingTrackIds()

    return new Set<Track['id']>(ownedTracksQ.data ?? [])
  })

  const ownedClipIds = createMemo(() => {
    if (isLocalId('project', options.projectId())) return existingClipIds()

    return new Set<string>((ownedClipsQ.data ?? []).map((value: string) => String(value)))
  })

  const noWrites = new Set<never>()

  const writableTrackIds = createMemo(() => {
    if (options.readOnly?.()) return noWrites

    const optimistic = optimisticTrackWriteIds()

    return optimistic.size === 0 ? ownedTrackIds() : mergeIdSets(ownedTrackIds(), optimistic.keys())
  })

  const writableClipIds = createMemo(() => {
    if (options.readOnly?.()) return noWrites

    const optimistic = optimisticClipWriteIds()

    return optimistic.size === 0 ? ownedClipIds() : mergeIdSets(ownedClipIds(), optimistic.keys())
  })

  const optimisticTrackIds = createMemo(() => new Set<Track['id']>(optimisticTrackWriteIds().keys()))

  const currentGrantScopeKey = createMemo(() => buildOptimisticGrantScopeKey({
    projectId: options.projectId(),
    userId: options.userId(),
  }))

  const grantTrackWrite = (trackId: Track['id'] | null | undefined, scope?: OptimisticGrantScope | null) => {
    if (!trackId || !isOptimisticGrantScopeCurrent(currentGrantScopeKey(), scope)) return
    setOptimisticTrackWriteIds((current) => addIdsToMap(current, [trackId]))
  }

  const grantClipWrite = (clipId: string | null | undefined, scope?: OptimisticGrantScope | null) => {
    if (!clipId || !isOptimisticGrantScopeCurrent(currentGrantScopeKey(), scope)) return
    setOptimisticClipWriteIds((current) => addIdsToMap(current, [clipId]))
  }

  const grantClipWrites = (clipIds: Iterable<string>, scope?: OptimisticGrantScope | null) => {
    if (!isOptimisticGrantScopeCurrent(currentGrantScopeKey(), scope)) return
    setOptimisticClipWriteIds((current) => addIdsToMap(current, clipIds))
  }

  createEffect(
    () => currentGrantScopeKey(),
    () => {
      setOptimisticTrackWriteIds(new Map())
      setOptimisticClipWriteIds(new Map<string, OptimisticGrantState>())
    },
  )

  createEffect(
    () => ({ existing: existingTrackIds(), owned: ownedTrackIds() }),
    ({ existing, owned }) => {
      setOptimisticTrackWriteIds((current) => reconcileOptimisticGrants(current, existing, owned))
    },
  )

  createEffect(
    () => ({ existing: existingClipIds(), owned: ownedClipIds() }),
    ({ existing, owned }) => {
      setOptimisticClipWriteIds((current) => reconcileOptimisticGrants(current, existing, owned))
    },
  )

  const serverTrackState = createMemo(() => {
    const data = options.fullViewData()

    if (!data) return null
    const serverVolumes = new Map<Track['id'], number>()
    const serverPans = new Map<Track['id'], number>()
    const serverMuted = new Map<Track['id'], boolean>()
    const serverSoloed = new Map<Track['id'], boolean>()
    const serverRouting = new Map<Track['id'], ProjectedTimelineRouting>()

    for (const track of data.tracks) {
      assert(track.volume !== undefined, `Missing mixer channel volume for track ${String(track._id)}`)
      assert(track.sends !== undefined, `Missing mixer channel sends for track ${String(track._id)}`)
      serverVolumes.set(track._id, track.volume)

      if (track.pan !== undefined) serverPans.set(track._id, track.pan)

      if (track.muted !== undefined) {
        serverMuted.set(track._id, track.muted)
      }

      if (track.soloed !== undefined) {
        serverSoloed.set(track._id, track.soloed)
      }

      serverRouting.set(track._id, {
        outputTargetId: track.outputTargetId,
        sends: track.sends.map((send) => {
          const targetId = assertDefined(send?.targetId, `Missing mixer send target for track ${String(track._id)}`)
          const amount = Number(send.amount)
          assert(Number.isFinite(amount), `Invalid mixer send amount for track ${String(track._id)}`)

          return { targetId, amount, tap: send.tap }
        }),
      })
    }

    return {
      serverVolumes,
      serverPans,
      serverMuted,
      serverSoloed,
      serverRouting,
    }
  })

  return {
    writableTrackIds,
    writableClipIds,
    optimisticTrackIds,
    canWriteTrack: (trackId) => writableTrackIds().has(trackId),
    canWriteClip: (clipId) => writableClipIds().has(clipId),
    grantTrackWrite,
    grantClipWrite,
    grantClipWrites,
    serverTrackState,
  }
}
