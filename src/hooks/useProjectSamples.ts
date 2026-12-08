import type { FunctionReturnType } from 'convex/server'
import { createEffect, createMemo, createSignal, type Accessor, untrack } from 'solid-js'
import { useConvexQuery, convexApi } from '~/lib/convex'
import { useQuery } from '@tanstack/solid-query'
import { getPersistedAudioSource, type AudioSourceKind, type AudioSourceMetadata } from '~/lib/audio-source'
import { isLocalId, sanitizeAudioSourceKind } from '@daw-browser/shared'
import { loadCachedDefaultSampleMetadata } from '~/lib/default-sample-cache'
import { listLocalAssets } from '~/lib/local-assets'
import { listLocalAssetFolders } from '~/lib/local-asset-folders'
import { getProjectDirectoryHandle } from '~/lib/local-project-db'
import {
  resolveDefaultSampleMediaUrlForRuntime,
  resolveRendererApiUrlForRuntime,
} from '~/lib/renderer-api-url'
import { subscribeToLocalProjectChanges } from '~/lib/local-project-changes'
import { reuseIfSame } from '~/lib/reuse-equal'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'

type SampleRow = FunctionReturnType<typeof convexApi.samples.listByRoom>[number]

type SampleInventoryRow = Pick<SampleRow, 'assetKey' | 'sourceKind' | 'url' | 'name' | 'duration' | 'sampleRate' | 'channelCount' | 'ownerUserId' | 'createdAt' | 'folderId'>

type AssetFolderRow = FunctionReturnType<typeof convexApi.assetFolders.listByProject>[number]

type ClipRow = FunctionReturnType<typeof convexApi.clips.listByRoom>[number]

type ProjectSampleInventoryItem = {
  assetKey: string
  sourceKind: AudioSourceKind
  url: string
  name?: string
  source: AudioSourceMetadata
  ownerUserId?: string
  createdAt?: number
  folderId?: string
}

type ProjectSampleUsage = {
  assetKey: string
  sourceKind: AudioSourceKind
  clipId: string
  trackId: string
  startSec: number
  name?: string
  source: AudioSourceMetadata
}

export type ProjectSampleListItem = {
  key: string
  assetKey: string
  sourceKind: AudioSourceKind
  url: string
  filePath: string
  name: string
  duration: number
  source: AudioSourceMetadata
  createdAt: number
  ownerUserId: string
  folderId?: string
  count: number
  earliestClip?: ProjectSampleUsage
}

type DefaultSampleCatalogItem = {
  key: string
  assetKey: string
  sourceKind: AudioSourceKind
  url: string
  name: string
  duration?: number
  source?: AudioSourceMetadata
  sizeBytes?: number
  mimeType?: string
  uploadedAt?: string
}

type DefaultSampleListItem = {
  key: string
  assetKey: string
  sourceKind: AudioSourceKind
  url: string
  name: string
  duration?: number
  source?: AudioSourceMetadata
  sizeBytes?: number
  mimeType?: string
  uploadedAt?: string
}

type UseProjectSamplesArgs = {
  projectId: Accessor<string>
  userId?: Accessor<string>
  enabled?: Accessor<boolean>
  includeFilePath?: Accessor<boolean>
  includeUsage?: Accessor<boolean>
  sampleLimit?: Accessor<number | undefined>
  defaultSampleLimit?: Accessor<number | undefined>
}

type UseProjectSamplesResult = {
  samples: Accessor<ProjectSampleListItem[]>
  defaultSamples: Accessor<DefaultSampleListItem[]>
  refreshSamples: () => void
}

export type ProjectAssetFolder = {
  id: string
  name: string
  createdAt: number
  updatedAt: number
}

type UseProjectAssetFoldersArgs = {
  projectId: Accessor<string>
  userId?: Accessor<string>
  enabled?: Accessor<boolean>
}

type UseProjectAssetFoldersResult = {
  folders: Accessor<ProjectAssetFolder[]>
  refreshFolders: () => void
}

type ProjectSamplePayload = {
  key?: unknown
  assetKey?: unknown
  sourceKind?: unknown
  url?: unknown
  name?: unknown
  duration?: unknown
  source?: unknown
  sizeBytes?: unknown
  mimeType?: unknown
  uploadedAt?: unknown
  durationSec?: unknown
  sampleRate?: unknown
  channelCount?: unknown
  samples?: unknown
}

const isProjectSamplePayload = (cause: unknown): cause is ProjectSamplePayload => {
  return typeof cause === 'object' && cause !== null
}

const isFiniteNumber = (cause: unknown): cause is number => {
  return typeof cause === 'number' && Number.isFinite(cause)
}

const isString = (cause: unknown): cause is string => typeof cause === 'string'

const readFiniteNumber = (cause: unknown) => {
  return isFiniteNumber(cause) ? cause : undefined
}

const readString = (cause: unknown) => {
  return isString(cause) ? cause : undefined
}

const readAudioSourceKind = (cause: unknown): AudioSourceKind | undefined => {
  return isString(cause) ? sanitizeAudioSourceKind(cause) : undefined
}

export const readAudioSourceMetadata = (cause: unknown): AudioSourceMetadata | undefined => {
  if (!isProjectSamplePayload(cause)) return undefined
  const durationSec = readFiniteNumber(cause.durationSec)
  const sampleRate = readFiniteNumber(cause.sampleRate)
  const channelCount = readFiniteNumber(cause.channelCount)

  if (durationSec === undefined || sampleRate === undefined || channelCount === undefined) {
    return undefined
  }

  return { durationSec, sampleRate, channelCount }
}

function isAudioSourceMetadataEqual(a: AudioSourceMetadata | undefined, b: AudioSourceMetadata | undefined): boolean {
  if (!a || !b) return a === b

  return a.durationSec === b.durationSec
    && a.sampleRate === b.sampleRate
    && a.channelCount === b.channelCount
}

function isAudioSourceMetadataMapEqual(
  a: Map<string, AudioSourceMetadata>,
  b: Map<string, AudioSourceMetadata>,
): boolean {
  if (a.size !== b.size) return false

  for (const [key, value] of a) {
    if (!isAudioSourceMetadataEqual(value, b.get(key))) return false
  }

  return true
}

const buildProjectSampleInventoryItem = (item: SampleInventoryRow): ProjectSampleInventoryItem => {
  const sourceKind = readAudioSourceKind(item.sourceKind)
  const durationSec = readFiniteNumber(item.duration)
  const sampleRate = readFiniteNumber(item.sampleRate)
  const channelCount = readFiniteNumber(item.channelCount)

  if (
    !item.assetKey
    || !sourceKind
    || !item.url
    || durationSec === undefined
    || sampleRate === undefined
    || channelCount === undefined
  ) {
    throw new Error('Invalid sample inventory row')
  }

  return {
    assetKey: item.assetKey,
    sourceKind,
    url: item.url,
    name: readString(item.name),
    source: {
      durationSec,
      sampleRate,
      channelCount,
    },
    ownerUserId: readString(item.ownerUserId),
    createdAt: readFiniteNumber(item.createdAt),
    folderId: readString(item.folderId),
  }
}

// A freeze render is internal audio of its track, not a sample the user browses. Frozen playback reads it by asset key
// through the content locator, never through this inventory.
export const buildProjectSampleInventory = (rows: readonly SampleInventoryRow[]): ProjectSampleInventoryItem[] => (
  rows.flatMap((row) => row.sourceKind === 'freeze' ? [] : [buildProjectSampleInventoryItem(row)])
)

const buildProjectSampleUsage = (clip: ClipRow): ProjectSampleUsage | null => {
  const sourceKind = readAudioSourceKind(clip.sourceKind)

  const source = getPersistedAudioSource({
    sourceAssetKey: clip.sourceAssetKey,
    sourceKind,
    sourceDurationSec: clip.sourceDurationSec,
    sourceSampleRate: clip.sourceSampleRate,
    sourceChannelCount: clip.sourceChannelCount,
  })

  if (!source) return null

  return {
    assetKey: source.assetKey,
    sourceKind: source.sourceKind,
    clipId: clip._id,
    trackId: clip.trackId,
    startSec: Number(clip.startSec ?? 0),
    name: readString(clip.name),
    source: source.source,
  }
}

function buildDefaultSampleCatalogItem(cause: unknown): DefaultSampleCatalogItem {
  if (!isProjectSamplePayload(cause)) {
    throw new Error('Invalid default sample payload')
  }

  const key = readString(cause.key)
  const assetKey = readString(cause.assetKey)
  const sourceKind = readAudioSourceKind(cause.sourceKind)
  const url = readString(cause.url)
  const name = readString(cause.name)

  if (!key || !assetKey || !sourceKind || !url || !name) {
    throw new Error('Invalid default sample payload')
  }

  return {
    key,
    assetKey,
    sourceKind,
    url,
    name,
    duration: readFiniteNumber(cause.duration),
    source: readAudioSourceMetadata(cause.source),
    sizeBytes: readFiniteNumber(cause.sizeBytes),
    mimeType: readString(cause.mimeType),
    uploadedAt: readString(cause.uploadedAt),
  }
}

export const normalizeDefaultSampleCatalogItem = (
  cause: unknown,
  resolveUrl: (value: string) => string | null = resolveDefaultSampleMediaUrlForRuntime,
): DefaultSampleCatalogItem => {
  const sample = buildDefaultSampleCatalogItem(cause)
  const url = resolveUrl(sample.url)

  if (!url) throw new Error('Invalid default sample URL')

  return { ...sample, url }
}

function mergeDefaultSampleMetadata(
  sample: DefaultSampleCatalogItem,
  source: AudioSourceMetadata,
): DefaultSampleListItem {
  return {
    ...sample,
    duration: sample.duration ?? source.durationSec,
    source,
  }
}

const sortProjectAssetFolders = (folders: ProjectAssetFolder[]) => (
  [...folders].sort((left, right) => left.name.localeCompare(right.name))
)

const buildProjectAssetFolder = (folder: AssetFolderRow): ProjectAssetFolder => ({
  id: String(folder._id),
  name: folder.name,
  createdAt: folder.createdAt,
  updatedAt: folder.updatedAt,
})

export function useProjectAssetFolders(options: UseProjectAssetFoldersArgs): UseProjectAssetFoldersResult {
  const { projectId, enabled, userId } = options
  const [refreshKey, setRefreshKey] = createSignal(0)
  const [localFolders, setLocalFolders] = createSignal<ProjectAssetFolder[]>([])
  const [localFoldersProjectId, setLocalFoldersProjectId] = createSignal('')

  const isLocalProject = createMemo(() => {
    const id = projectId()

    return Boolean(id && isLocalId('project', id))
  })

  const cloudFolders = useConvexQuery(
    convexApi.assetFolders.listByProject,
    () => {
      if (enabled && !enabled()) return null
      const rid = projectId()

      if (isLocalProject()) return null
      const uid = userId ? userId() : ''

      return rid && uid ? ({ projectId: rid }) : null
    },
    () => ['asset-folders', 'by_project', projectId(), userId ? userId() : '']
  )

  createEffect(
    () => ({
      projectId: projectId(),
      enabled: enabled ? enabled() : true,
      refreshKey: refreshKey(),
    }),
    ({ projectId: rid, enabled: isEnabled }) => untrack(() => {
      if (!rid || !isLocalProject()) {
        setLocalFolders([])
        setLocalFoldersProjectId('')

        return
      }

      if (!isEnabled) return

      const isCurrentProject = () => projectId() === rid && (!enabled || enabled())
      void listLocalAssetFolders(rid)
        .then((folders) => {
          if (isCurrentProject()) {
            setLocalFolders(sortProjectAssetFolders(folders))
            setLocalFoldersProjectId(rid)
          }
        })
        .catch(() => {
          if (isCurrentProject()) setLocalFolders([])
        })
    }),
  )

  const folders = createMemo<ProjectAssetFolder[]>(() => {
    if (isLocalProject()) return localFoldersProjectId() === projectId() ? localFolders() : []
    const data = cloudFolders.data

    if (!Array.isArray(data)) return []

    return sortProjectAssetFolders(data.map(buildProjectAssetFolder))
  })

  return {
    folders,
    refreshFolders: () => setRefreshKey((value) => value + 1),
  }
}

export function useProjectSamples(options: UseProjectSamplesArgs): UseProjectSamplesResult {
  const { projectId, enabled, includeFilePath, includeUsage, sampleLimit, defaultSampleLimit, userId } = options
  const [refreshKey, setRefreshKey] = createSignal(0)
  const [localSamples, setLocalSamples] = createSignal<ProjectSampleListItem[]>([])
  const [localSamplesProjectId, setLocalSamplesProjectId] = createSignal('')

  const isLocalProject = createMemo(() => {
    const id = projectId()

    return Boolean(id && isLocalId('project', id))
  })

  const inventory = useConvexQuery(
    convexApi.samples.listByRoom,
    () => {
      if (enabled && !enabled()) return null
      const rid = projectId()

      if (isLocalProject()) return null
      const uid = userId ? userId() : ''
      const limit = sampleLimit ? sampleLimit() : undefined

      return rid && uid ? ({ projectId: rid, limit }) : null
    },
    () => ['samples', 'by_room', projectId(), userId ? userId() : '', sampleLimit ? sampleLimit() : 'all']
  )

  const clips = useConvexQuery(
    convexApi.clips.listByRoom,
    () => {
      if (enabled && !enabled()) return null

      if (includeUsage && !includeUsage()) return null
      const rid = projectId()

      if (isLocalProject()) return null
      const uid = userId ? userId() : ''

      return rid && uid ? ({ projectId: rid }) : null
    },
    () => ['clips', 'by_room', projectId(), userId ? userId() : '', includeUsage ? includeUsage() : true]
  )

  const [cachedDefaultSampleMetadataByKey, setCachedDefaultSampleMetadataByKey] = createSignal<Map<string, AudioSourceMetadata>>(new Map())

  const defaultSamplesQuery = useQuery(() => ({
    queryKey: ['default-samples'],
    enabled: enabled ? enabled() : true,
    queryFn: async (): Promise<DefaultSampleCatalogItem[]> => {
      const catalogUrl = resolveRendererApiUrlForRuntime('/api/default-samples')

      if (!catalogUrl) return []
      const res = await fetch(catalogUrl).catch(() => null)

      if (!res || !res.ok) return []
      const data = await res.json().catch(() => null)
      const list = isProjectSamplePayload(data) && Array.isArray(data.samples) ? data.samples : []

      return list.flatMap((sample) => {
        try {
          return [normalizeDefaultSampleCatalogItem(sample)]
        } catch {
          return []
        }
      })
    },
    staleTime: 1000 * 60 * 60,
    gcTime: 1000 * 60 * 60 * 24,
    refetchOnWindowFocus: false,
    placeholderData: (prev: DefaultSampleCatalogItem[] | undefined) => prev ?? [],
  }))

  const limitedDefaultSamples = createMemo(() => {
    return Array.isArray(defaultSamplesQuery.data)
      ? defaultSamplesQuery.data.slice(0, defaultSampleLimit ? defaultSampleLimit() : undefined)
      : []
  })

  // Imports, bounces and restores store assets beside this list, so a local project reads them again on every stored change.
  createEffect(
    () => ({ rid: projectId(), active: isLocalProject() && (enabled ? enabled() : true) }),
    ({ rid, active }) => active ? subscribeToLocalProjectChanges(rid, () => setRefreshKey((value) => value + 1)) : undefined,
  )

  let latestLocalRead = 0

  createEffect(
    () => [projectId(), enabled ? enabled() : true, includeFilePath ? includeFilePath() : false, includeUsage ? includeUsage() : true, sampleLimit ? sampleLimit() : undefined, refreshKey()] as const,
    ([rid, isEnabled, shouldIncludeFilePath, shouldIncludeUsage, maxSamples]) => untrack(() => {
      if (!rid || !isLocalProject()) {
        setLocalSamples([])
        setLocalSamplesProjectId('')

        return
      }

      if (!isEnabled) {
        return
      }

      const read = ++latestLocalRead
      const isCurrentProject = () => projectId() === rid && (!enabled || enabled()) && read === latestLocalRead
      void (async () => {
        const [assets, snapshot, directoryHandle] = await Promise.all([
          listLocalAssets(rid),
          shouldIncludeUsage ? createLocalTimelineRepository(rid).loadSnapshot() : Promise.resolve({ clips: [] }),
          shouldIncludeFilePath ? getProjectDirectoryHandle(rid) : Promise.resolve(null),
        ])

        const rootPath = directoryHandle?.name ?? rid
        const usagesByAsset = new Map<string, ProjectSampleUsage[]>()

        for (const clip of snapshot.clips) {
          if (!clip.sourceAssetKey || !clip.sourceKind || !clip.sourceDurationSec || !clip.sourceSampleRate || !clip.sourceChannelCount) continue

          const usage: ProjectSampleUsage = {
            assetKey: clip.sourceAssetKey,
            sourceKind: clip.sourceKind,
            clipId: clip.id,
            trackId: clip.trackId,
            startSec: clip.startSec,
            name: clip.name,
            source: {
              durationSec: clip.sourceDurationSec,
              sampleRate: clip.sourceSampleRate,
              channelCount: clip.sourceChannelCount,
            },
          }

          const list = usagesByAsset.get(clip.sourceAssetKey)

          if (list) list.push(usage); else usagesByAsset.set(clip.sourceAssetKey, [usage])
        }

        const items: ProjectSampleListItem[] = []

        for (const asset of assets) {
          // A freeze render is internal audio of its track, not a sample the user browses.
          if (asset.sourceKind === 'freeze') continue

          if (maxSamples && maxSamples > 0 && items.length >= maxSamples) break
          const source = readAudioSourceMetadata(asset)

          if (!source) continue
          const usages = usagesByAsset.get(asset.id) ?? []

          const earliest = usages.reduce<ProjectSampleUsage | undefined>((current, candidate) => {
            if (!current) return candidate

            return candidate.startSec < current.startSec ? candidate : current
          }, undefined)

          items.push({
            key: asset.id,
            assetKey: asset.id,
            sourceKind: earliest?.sourceKind ?? 'upload',
            url: `local-asset:${asset.id}`,
            filePath: `${rootPath}/assets/${asset.storagePath}`,
            name: asset.name || earliest?.name || 'Sample',
            duration: source.durationSec,
            source,
            createdAt: asset.createdAt,
            ownerUserId: 'local',
            folderId: asset.folderId,
            count: usages.length,
            earliestClip: earliest,
          })
        }

        if (!isCurrentProject()) return
        setLocalSamples((previous) => reuseIfSame(previous, items))
        setLocalSamplesProjectId(rid)
      })().catch(() => {
        if (isCurrentProject()) setLocalSamples([])
      })
    }),
  )

  createEffect(
    limitedDefaultSamples,
    (list) => untrack(() => {
      if (list.length === 0) return

      void (async () => {
        const cachedSources = await Promise.all(list.map(async (sample) => ({
          sample,
          source: sample.source ?? await loadCachedDefaultSampleMetadata(sample.assetKey),
        })))

        const next = new Map<string, AudioSourceMetadata>()

        for (const { sample, source } of cachedSources) {
          if (source) {
            next.set(sample.key, source)
          }
        }

        setCachedDefaultSampleMetadataByKey((current) => {
          const merged = new Map(current)

          for (const [key, source] of next) {
            merged.set(key, source)
          }

          return isAudioSourceMetadataMapEqual(current, merged) ? current : merged
        })
      })()
    }),
  )

  const defaultSamples = createMemo<DefaultSampleListItem[]>(() => {
    const list = limitedDefaultSamples()
    const metadataByKey = cachedDefaultSampleMetadataByKey()
    const items: DefaultSampleListItem[] = []

    for (const sample of list) {
      const source = sample.source ?? metadataByKey.get(sample.key)

      items.push(source ? mergeDefaultSampleMetadata(sample, source) : sample)
    }

    return items
  })

  const samples = createMemo<ProjectSampleListItem[]>(() => {
    if (isLocalProject()) return localSamplesProjectId() === projectId() ? localSamples() : []
    const inventoryData = inventory.data
    const clipsData = includeUsage && !includeUsage() ? [] : clips.data

    if (!Array.isArray(inventoryData)) return []

    if (!Array.isArray(clipsData)) return []

    const invList: ProjectSampleInventoryItem[] = buildProjectSampleInventory(inventoryData)

    const clipList: ProjectSampleUsage[] = []

    for (const clip of clipsData) {
      const usage = buildProjectSampleUsage(clip)

      if (usage) clipList.push(usage)
    }

    const inventoryByKey = new Map<string, ProjectSampleInventoryItem>()

    for (const item of invList) {
      if (inventoryByKey.has(item.assetKey)) continue
      inventoryByKey.set(item.assetKey, item)
    }

    const usageByKey = new Map<string, ProjectSampleUsage[]>()

    for (const clip of clipList) {
      const list = usageByKey.get(clip.assetKey)

      if (list) list.push(clip); else usageByKey.set(clip.assetKey, [clip])
    }

    const defaultInventoryByKey = usageByKey.size > 0 ? new Map<string, DefaultSampleListItem>() : undefined

    if (defaultInventoryByKey) {
      for (const sample of defaultSamples()) {
        defaultInventoryByKey.set(sample.assetKey, sample)
      }
    }

    const allKeys = new Set<string>([...inventoryByKey.keys(), ...usageByKey.keys()])

    const items: ProjectSampleListItem[] = []

    for (const key of allKeys) {
      const inv = inventoryByKey.get(key)
      const fallback = defaultInventoryByKey?.get(key)
      const usages = usageByKey.get(key) ?? []

      const earliest = usages.reduce<ProjectSampleUsage | undefined>((current, candidate) => {
        if (!current) return candidate

        return candidate.startSec < current.startSec ? candidate : current
      }, undefined)

      const source = inv?.source ?? fallback?.source ?? earliest?.source

      if (!source) continue
      const url = inv?.url ?? fallback?.url

      if (!url) continue
      const sourceKind = inv?.sourceKind ?? fallback?.sourceKind ?? earliest?.sourceKind

      if (!sourceKind) continue
      const name = inv?.name || fallback?.name || earliest?.name || 'Sample'
      items.push({
        key,
        assetKey: inv?.assetKey ?? fallback?.assetKey ?? key,
        sourceKind,
        url,
        filePath: url,
        name,
        duration: source.durationSec,
        source,
        createdAt: inv?.createdAt ?? 0,
        ownerUserId: inv?.ownerUserId ?? '',
        folderId: inv?.folderId,
        count: usages.length,
        earliestClip: earliest,
      })
    }

    items.sort((a, b) => {
      const aTime = a.earliestClip?.startSec ?? 0
      const bTime = b.earliestClip?.startSec ?? 0

      if (aTime !== bTime) return aTime - bTime

      return a.name.localeCompare(b.name)
    })

    return items
  })

  return {
    samples,
    defaultSamples,
    refreshSamples: () => setRefreshKey((value) => value + 1),
  }
}
