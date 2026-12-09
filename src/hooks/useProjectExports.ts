import { createEffect, createMemo, createSignal, type Accessor } from 'solid-js'
import { useConvexQuery, convexApi } from '~/lib/convex'
import { listLocalExportMetadata } from '~/lib/local-export-metadata'
import { subscribeToLocalProjectStateChanges } from '~/lib/local-project-changes'
import { isLocalId } from '@daw-browser/shared'

type ProjectExportItem = {
  _id: string
  projectId: string
  name: string
  url: string
  r2Key: string
  format: string
  duration?: number
  sampleRate?: number
  sizeBytes?: number
  createdAt: number
  createdBy: string
}

type UseProjectExportsArgs = {
  projectId: Accessor<string>
  userId: Accessor<string>
  enabled?: Accessor<boolean>
}

type UseProjectExportsResult = {
  exports: Accessor<ProjectExportItem[]>
  loading: Accessor<boolean>
  error: Accessor<unknown>
  retry: () => void
}

export function useProjectExports(options: UseProjectExportsArgs): UseProjectExportsResult {
  const { projectId, userId, enabled } = options
  const [localExports, setLocalExports] = createSignal<ProjectExportItem[]>([])
  const [localLoading, setLocalLoading] = createSignal(false)
  const [localError, setLocalError] = createSignal<unknown>(null)
  const [localRetry, setLocalRetry] = createSignal(0)
  // A local project lists its export metadata from IndexedDB; a cloud project lists them through a Convex query.
  const isLocalProject = createMemo(() => isLocalId('project', projectId()))

  createEffect(
    () => {
      localRetry()

      if (enabled && !enabled()) return undefined

      const rid = projectId()

      return rid && isLocalProject() ? rid : undefined
    },
    (rid) => {
      setLocalExports([])
      setLocalLoading(false)
      setLocalError(null)

      if (!rid) return

      let active = true
      setLocalLoading(true)
      const isCurrentProject = () => active && (!enabled || enabled()) && projectId() === rid

      // An export that finishes while this list is open writes its row through the project state.
      const load = () => void listLocalExportMetadata(rid).then((rows) => {
        if (!isCurrentProject()) return
        setLocalExports(rows.map((row) => ({
          _id: row.id,
          projectId: rid,
          name: row.name,
          url: '',
          r2Key: '',
          format: row.format,
          duration: row.durationSec,
          sampleRate: row.sampleRate,
          sizeBytes: row.sizeBytes,
          createdAt: row.createdAt,
          createdBy: 'local',
        })))
      }).catch((error) => {
        if (isCurrentProject()) setLocalError(error)
      }).finally(() => {
        if (isCurrentProject()) setLocalLoading(false)
      })

      load()
      const unsubscribe = subscribeToLocalProjectStateChanges(rid, load)

      return () => {
        active = false
        unsubscribe()
      }
    },
  )

  const raw = useConvexQuery(
    convexApi.exports.listByRoom,
    () => {
      if (enabled && !enabled()) return null
      const rid = projectId()

      if (isLocalProject()) return null
      const uid = userId()

      return rid && uid ? ({ projectId: rid }) : null
    },
    () => ['exports', 'by_room', projectId(), userId()]
  )

  const list = createMemo<ProjectExportItem[]>(() => {
    if (isLocalProject()) return localExports()

    return Array.isArray(raw.data) ? raw.data : []
  })

  const cloudQueryEnabled = () => Boolean(
    (!enabled || enabled())
    && projectId()
    && !isLocalProject()
    && userId(),
  )

  return {
    exports: list,
    loading: () => isLocalProject() ? localLoading() : cloudQueryEnabled() && raw.isLoading,
    error: () => isLocalProject() ? localError() : cloudQueryEnabled() ? raw.error : null,
    retry: () => {
      if (isLocalProject()) setLocalRetry((version) => version + 1)
      else void raw.refetch()
    },
  }
}
