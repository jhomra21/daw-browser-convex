import type { FunctionReturnType } from 'convex/server'

import type { convexApi } from '~/lib/convex'
import {
  isLocalId,
  normalizeAudioWarp,
  normalizeLegacyMidiClip,
  normalizeTrackChannelRole,
  sanitizeAudioSourceKind,
} from '@daw-browser/shared'
import { createLocalProjectEntityRow, openLocalProjectDb, type LocalProjectAssetRow, type LocalProjectStoredValue } from '~/lib/local-project-db'
import { notifyLocalProjectChanged } from '~/lib/local-project-changes'
import { withLocalProjectAssetLock, withLocalStorageRootLock } from '~/lib/local-project-asset-lock'
import { normalizeProjectMixState } from '~/lib/project-mix-state'
import type { TimelineClipRow, TimelineTrackRow } from '~/lib/timeline-repository/types'
import { getDefaultClipColor } from '~/lib/clip-color'
import { localSidechainRouteRowId } from '~/lib/local-effects'
import { normalizeClipFades } from '@daw-browser/timeline-core/clip-fades'
import { z } from 'zod'
import { CLIP_ROW_KIND, SIDECHAIN_ROW_KIND, TRACK_ROW_KIND } from '~/lib/local-project-rows'
import { createEffect, deep, type Accessor } from 'solid-js'

type FullTimelineView = FunctionReturnType<typeof convexApi.timeline.fullView>

const REMOTE_CACHE_KEY = 'remote-timeline-cache'
const MIME_TYPE = 'audio/*'

const now = () => Date.now()

const sanitizeStoragePath = (assetKey: string) => assetKey.replace(/[/\\:]/g, '-')

const storedRecordSchema = z.record(z.string(), z.custom<LocalProjectStoredValue>())

const readSignature = (value: LocalProjectStoredValue, key: string) => {
  const parsed = storedRecordSchema.safeParse(value)

  if (!parsed.success) return undefined
  const signature = z.string().safeParse(parsed.data[key])

  return signature.success ? signature.data : undefined
}

const normalizeTrackKind = (value: string | undefined): TimelineTrackRow['kind'] => (
  value === 'instrument' ? 'instrument' : 'audio'
)

const normalizeMidi = (value: FullTimelineView['clips'][number]['midi']): TimelineClipRow['midi'] => {
  if (!value) return undefined

  try {
    return normalizeLegacyMidiClip(value)
  } catch {
    return undefined
  }
}

const toTrackRow = (track: FullTimelineView['tracks'][number], index: number, updatedAt: number): TimelineTrackRow => {
  const trackId = String(track._id)

  return {
    id: trackId,
    historyRef: track.historyRef ?? trackId,
    name: track.name,
    index: track.index ?? index,
    volume: track.volume,
    pan: track.pan ?? 0,
    muted: track.muted ?? false,
    soloed: track.soloed ?? false,
    kind: normalizeTrackKind(track.kind),
    channelRole: normalizeTrackChannelRole(track.channelRole),
    color: track.color,
    outputTargetId: track.outputTargetId ? String(track.outputTargetId) : undefined,
    sends: track.sends.map((send) => ({
      targetId: String(send.targetId),
      amount: send.amount,
      tap: send.tap,
    })),
    createdAt: updatedAt,
    updatedAt,
  }
}

const toClipRow = (clip: FullTimelineView['clips'][number], updatedAt: number): TimelineClipRow => {
  const clipId = String(clip._id)
  const sourceKind = sanitizeAudioSourceKind(clip.sourceKind)
  const midi = normalizeMidi(clip.midi)

  return {
    id: clipId,
    trackId: String(clip.trackId),
    historyRef: clipId,
    name: clip.name ?? 'Clip',
    startSec: clip.startSec,
    duration: clip.duration,
    color: clip.color ?? getDefaultClipColor({ sourceKind, midi }),
    sourceAssetKey: clip.sourceAssetKey,
    sourceKind,
    sourceDurationSec: clip.sourceDurationSec,
    sourceSampleRate: clip.sourceSampleRate,
    sourceChannelCount: clip.sourceChannelCount,
    leftPadSec: clip.leftPadSec ?? 0,
    bufferOffsetSec: clip.bufferOffsetSec ?? 0,
    audioWarp: normalizeAudioWarp(clip.audioWarp),
    gain: clip.gain,
    fades: clip.fades ? normalizeClipFades(clip.fades, clip.duration) : undefined,
    sampleUrl: clip.sampleUrl,
    midi,
    midiOffsetBeats: clip.midiOffsetBeats ?? 0,
    createdAt: updatedAt,
    updatedAt,
  }
}

const toAssetRows = (clips: TimelineClipRow[], updatedAt: number): LocalProjectAssetRow[] => {
  const rowsById = new Map<string, LocalProjectAssetRow>()

  for (const clip of clips) {
    if (!clip.sourceAssetKey) continue
    rowsById.set(clip.sourceAssetKey, {
      id: clip.sourceAssetKey,
      name: clip.name || clip.sourceAssetKey,
      mimeType: MIME_TYPE,
      sizeBytes: 0,
      storagePath: sanitizeStoragePath(clip.sourceAssetKey),
      missing: true,
      durationSec: clip.sourceDurationSec,
      sampleRate: clip.sourceSampleRate,
      createdAt: updatedAt,
      updatedAt,
    })
  }

  return [...rowsById.values()]
}

const timelineCacheSignature = (input: {
  tracks: TimelineTrackRow[]
  clips: TimelineClipRow[]
  assets: LocalProjectAssetRow[]
  sidechainRoutes?: Array<{ sourceTrackId: string; targetTrackId: string; effectInstanceId: string }>
}) => JSON.stringify(input)

const cacheRemoteTimelineSnapshotUnlocked = async (
  projectId: string,
  data: Pick<FullTimelineView, keyof CacheableTimelineView>,
): Promise<void> => {
  const timestamp = now()
  const tracks = data.tracks.map((track, index) => toTrackRow(track, index, timestamp))
  const clips = data.clips.map((clip) => toClipRow(clip, timestamp))
  const trackIds = new Set(tracks.map((track) => track.id))
  const clipsWithExistingTracks = clips.filter((clip) => trackIds.has(clip.trackId))
  const assets = toAssetRows(clipsWithExistingTracks, timestamp)

  const sidechainRoutes = data.sidechainRoutes.map((route) => ({
    sourceTrackId: String(route.sourceTrackId),
    targetTrackId: String(route.targetTrackId),
    effectInstanceId: route.effectInstanceId,
  }))

  const signatureTimestamp = 0

  const nextTracksSignature = timelineCacheSignature({
    tracks: data.tracks.map((track, index) => toTrackRow(track, index, signatureTimestamp)),
    clips: [],
    assets: [],
    sidechainRoutes,
  })

  const nextClipsSignature = timelineCacheSignature({
    tracks: [],
    clips: data.clips.map((clip) => toClipRow(clip, signatureTimestamp)).filter((clip) => trackIds.has(clip.trackId)),
    assets: [],
    sidechainRoutes: [],
  })

  const nextAssetsSignature = timelineCacheSignature({
    tracks: [],
    clips: [],
    assets: toAssetRows(clipsWithExistingTracks.map((clip) => ({ ...clip, createdAt: signatureTimestamp, updatedAt: signatureTimestamp })), signatureTimestamp),
    sidechainRoutes: [],
  })

  const db = await openLocalProjectDb(projectId)
  await withLocalStorageRootLock(async () => {
    const tx = db.transaction(['entities', 'assets', 'projectState', 'syncState'], 'readwrite')
    const cachedSummary = await tx.objectStore('syncState').get(REMOTE_CACHE_KEY)
    const cacheValue = cachedSummary?.value

    const shouldRewriteTimelineCache =
      readSignature(cacheValue, 'tracksSignature') !== nextTracksSignature ||
      readSignature(cacheValue, 'clipsSignature') !== nextClipsSignature ||
      readSignature(cacheValue, 'assetsSignature') !== nextAssetsSignature

    const timelineWrites = shouldRewriteTimelineCache
      ? await Promise.all([
          tx.objectStore('entities').index('by-kind').getAll(TRACK_ROW_KIND),
          tx.objectStore('entities').index('by-kind').getAll(CLIP_ROW_KIND),
          tx.objectStore('entities').index('by-kind').getAll(SIDECHAIN_ROW_KIND),
        ]).then(([cachedTracks, cachedClips, cachedSidechains]) => [
          ...cachedTracks.map((row) => tx.objectStore('entities').delete([row.kind, row.id])),
          ...cachedClips.map((row) => tx.objectStore('entities').delete([row.kind, row.id])),
          ...cachedSidechains.map((row) => tx.objectStore('entities').delete([row.kind, row.id])),
          ...tracks.map((track) => tx.objectStore('entities').put(createLocalProjectEntityRow(TRACK_ROW_KIND, track.id, track, timestamp))),
          ...clipsWithExistingTracks.map((clip) => tx.objectStore('entities').put(createLocalProjectEntityRow(CLIP_ROW_KIND, clip.id, clip, timestamp))),
          ...sidechainRoutes.map((route) => tx.objectStore('entities').put(createLocalProjectEntityRow(SIDECHAIN_ROW_KIND, localSidechainRouteRowId(route.targetTrackId, route.effectInstanceId), route, timestamp))),
          ...assets.map((asset) => tx.objectStore('assets').put(asset)),
          ...clipsWithExistingTracks.flatMap((clip) => clip.sourceAssetKey && clip.sampleUrl
        ? [tx.objectStore('syncState').put({
            key: `cloud-url:asset:${clip.sourceAssetKey}`,
            value: clip.sampleUrl,
            updatedAt: timestamp,
          })]
        : []),
        ])
      : []

    await Promise.all([
      ...timelineWrites,
      tx.objectStore('projectState').put({
        key: 'projectMix',
        value: normalizeProjectMixState(data.mixerSettings),
        updatedAt: timestamp,
      }),
      tx.objectStore('syncState').put({
        key: REMOTE_CACHE_KEY,
        value: {
          cachedAt: timestamp,
          trackCount: tracks.length,
          clipCount: clipsWithExistingTracks.length,
          assetCount: assets.length,
          tracksSignature: nextTracksSignature,
          clipsSignature: nextClipsSignature,
          assetsSignature: nextAssetsSignature,
        },
        updatedAt: timestamp,
      }),
      tx.done,
    ])
  })
  notifyLocalProjectChanged(projectId)
}

export const cacheRemoteTimelineSnapshot = (
  projectId: string,
  data: Pick<FullTimelineView, keyof CacheableTimelineView>,
): Promise<void> => withLocalProjectAssetLock(
  projectId,
  () => cacheRemoteTimelineSnapshotUnlocked(projectId, data),
)

type CacheableTimelineView = {
  tracks: unknown
  clips: unknown
  sidechainRoutes: unknown
  mixerSettings: unknown
}

export const createRemoteTimelineCacheEffect = <View extends CacheableTimelineView>(options: {
  projectId: Accessor<string>
  data: Accessor<View | undefined>
  cache: (projectId: string, data: Pick<View, keyof CacheableTimelineView>) => void | Promise<void>
}) => {
  type CacheInput = { projectId: string; data: Pick<View, keyof CacheableTimelineView> }

  let writing = false
  const pending = new Map<string, CacheInput>()

  const write = async (input: CacheInput): Promise<void> => {
    try {
      await options.cache(input.projectId, input.data)
    } catch {
      // Remote cache persistence must not interrupt the live timeline.
    }

    const next = pending.entries().next()

    if (!next.done) {
      pending.delete(next.value[0])
      void write(next.value[1])
    } else {
      writing = false
    }
  }

  return createEffect(
    () => {
      const projectId = options.projectId()
      const data = options.data()

      if (!projectId || isLocalId('project', projectId) || !data) return undefined

      return {
        projectId,
        data: {
          tracks: deep(data.tracks),
          clips: deep(data.clips),
          sidechainRoutes: deep(data.sidechainRoutes),
          mixerSettings: deep(data.mixerSettings),
        },
      }
    },
    (cached) => {
      if (!cached) return

      if (writing) pending.set(cached.projectId, cached)
      else {
        writing = true
        void write(cached)
      }
    },
  )
}
