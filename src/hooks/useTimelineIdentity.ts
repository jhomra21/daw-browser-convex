import { createEffect, createSignal, type Accessor } from 'solid-js'

import type { Track } from '@daw-browser/timeline-core/types'

type TimelineIdentityView = {
  tracks: Array<{ _id: Track['id']; name?: string }>
  clips: Array<{ _id: string }>
}

type UseTimelineIdentityOptions = {
  projectId: Accessor<string>
  serverData: Accessor<TimelineIdentityView | undefined>
}

type UseTimelineIdentityReturn = {
  trackHistoryRefsById: Accessor<Map<Track['id'], string>>
  trackNamesByHistoryRef: Accessor<Map<string, string>>
  clipHistoryRefsById: Accessor<Map<string, string>>
  rememberTrackProjection: (track: Pick<Track, 'id' | 'historyRef' | 'name'> | null | undefined) => void
  rememberClipHistoryRef: (clip: Pick<Track['clips'][number], 'id' | 'historyRef'> | null | undefined) => void
}

export function useTimelineIdentity(
  options: UseTimelineIdentityOptions,
): UseTimelineIdentityReturn {
  const [trackHistoryRefsById, setTrackHistoryRefsById] = createSignal<Map<Track['id'], string>>(new Map())
  const [trackNamesByHistoryRef, setTrackNamesByHistoryRef] = createSignal<Map<string, string>>(new Map())
  const [clipHistoryRefsById, setClipHistoryRefsById] = createSignal<Map<string, string>>(new Map())

  const rememberTrackHistoryRef = (track: Pick<Track, 'id' | 'historyRef'> | null | undefined) => {
    const trackId = track?.id
    const historyRef = track?.historyRef

    if (!trackId || !historyRef) return
    setTrackHistoryRefsById((current) => {
      if (current.get(trackId) === historyRef) return current
      const next = new Map(current)
      next.set(trackId, historyRef)

      return next
    })
  }

  const rememberTrackName = (track: Pick<Track, 'historyRef' | 'name'> | null | undefined) => {
    const historyRef = track?.historyRef
    const name = track?.name

    if (!historyRef || !name) return
    setTrackNamesByHistoryRef((current) => {
      if (current.get(historyRef) === name) return current
      const next = new Map(current)
      next.set(historyRef, name)

      return next
    })
  }

  const rememberTrackProjection = (track: Pick<Track, 'id' | 'historyRef' | 'name'> | null | undefined) => {
    rememberTrackHistoryRef(track)
    rememberTrackName(track)
  }

  const rememberClipHistoryRef = (clip: Pick<Track['clips'][number], 'id' | 'historyRef'> | null | undefined) => {
    const clipId = clip?.id
    const historyRef = clip?.historyRef

    if (!clipId || !historyRef) return
    setClipHistoryRefsById((current) => {
      if (current.get(clipId) === historyRef) return current
      const next = new Map(current)
      next.set(clipId, historyRef)

      return next
    })
  }

  createEffect(
    options.projectId,
    () => {
      setTrackHistoryRefsById(new Map())
      setTrackNamesByHistoryRef(new Map<string, string>())
      setClipHistoryRefsById(new Map<string, string>())
    },
  )

  createEffect(
    () => {
      const data = options.serverData()

      if (!data) return undefined
      const historyRefs = trackHistoryRefsById()

      return {
        tracks: data.tracks.map((track) => ({
          trackId: track._id,
          historyRef: historyRefs.get(track._id) ?? track._id,
          name: track.name,
        })),
        clipIds: data.clips.map((clip) => String(clip._id)),
      }
    },
    (server) => {
      if (!server) return

      setTrackHistoryRefsById((current) => {
        let next: Map<Track['id'], string> | null = null

        for (const { trackId } of server.tracks) {

          if (current.has(trackId)) continue

          if (!next) next = new Map(current)
          next.set(trackId, trackId)
        }

        return next ?? current
      })

      setTrackNamesByHistoryRef((current) => {
        let next: Map<string, string> | null = null

        for (const { historyRef, name } of server.tracks) {

          if (!name || current.get(historyRef) === name) continue

          if (!next) next = new Map(current)
          next.set(historyRef, name)
        }

        return next ?? current
      })

      setClipHistoryRefsById((current) => {
        let next: Map<string, string> | null = null

        for (const clipId of server.clipIds) {

          if (current.has(clipId)) continue

          if (!next) next = new Map(current)
          next.set(clipId, clipId)
        }

        return next ?? current
      })
    },
  )

  return {
    trackHistoryRefsById,
    trackNamesByHistoryRef,
    clipHistoryRefsById,
    rememberTrackProjection,
    rememberClipHistoryRef,
  }
}
