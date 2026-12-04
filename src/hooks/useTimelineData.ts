import { createEffect, createMemo, createSignal, onSettled, type Accessor, createTrackedEffect, untrack } from 'solid-js'
import type { FunctionReturnType } from 'convex/server'
import type { SettledQueryResult } from '~/lib/settled-query'

import { acceptShareInvite, createCloudProject, deleteCloudProject, revokeCloudProjectAccess } from '~/lib/cloud-projects-api'
import { useConvexQuery, convexClient, convexApi } from '~/lib/convex'
import { readControlErrorV1 } from '@daw-browser/control'
import { isLocalId, isProjectRole, type ProjectRole } from '@daw-browser/shared'
import {
  createLocalProject,
  deleteLocalProject,
  type LocalProjectMode,
  listLocalProjects,
  markLocalProjectOpened,
  purgeLocalProjectCache,
  renameLocalProject,
} from '~/lib/local-project-db'
import { flushLocalProjectPendingWrites } from '~/lib/local-project-pending-writes'
import {
  discardMidiProjectWrites,
  flushAllMidiProjectWrites,
  flushMidiProjectWrites,
} from '~/lib/midi/editor-persistence'
import { subscribeToLocalProjectChanges } from '~/lib/local-project-changes'
import { migrateLocalLegacyMidiMappings } from '~/lib/local-control/local-control-midi-migration'
import { useSessionQuery } from '~/lib/session'
import { cacheRemoteTimelineSnapshot } from '~/lib/remote-timeline-cache'
import { useTimelineProjectRoute } from './useTimelineProjectRoute'
import { clearShareTokenFromLocation } from '~/lib/location-search-param'
import { getNextUntitledProjectName } from '~/lib/project-naming'

export type TimelineProject = {
  projectId: string
  name: string
  mode?: LocalProjectMode
}

export type ProjectMutationOutcome = { status: 'success' } | { status: 'error' }

type DeleteOwnedRoomResult =
  | { status: 'deleted' }
  | { status: 'error' }

type LeaveCloudProjectResult =
  | { status: 'left' }
  | { status: 'error' }

type DeleteCurrentOwnedRoomResult =
  | { status: 'deleted'; destinationProjectId: string }
  | { status: 'error' }

type CreateOwnedRoomResult =
  | { status: 'created' }
  | { status: 'error' }

type CreateProjectWithKindInput = {
  kind: 'local' | 'cloud'
  name: string
  currentProjectId: string
  ownerUserId?: string
  createLocal: (name: string) => Promise<string>
  createCloud: (projectId: string, name: string) => Promise<void>
  flushCurrentProject: (projectId: string) => Promise<void>
  loadLocalProjects: () => Promise<void>
  navigate: (projectId: string) => Promise<void>
}

export const createProjectWithKind = async (input: CreateProjectWithKindInput) => {
  if (input.kind === 'local') {
    if (input.currentProjectId) await input.flushCurrentProject(input.currentProjectId)
    const projectId = await input.createLocal(input.name)
    await input.loadLocalProjects()
    await input.navigate(projectId)

    return projectId
  }

  if (!input.ownerUserId) throw new Error('Sign in is required to create a cloud project.')

  const projectId = crypto.randomUUID()
  await input.createCloud(projectId, input.name)

  if (input.currentProjectId) await input.flushCurrentProject(input.currentProjectId)
  await input.navigate(projectId)

  return projectId
}

export const leaveCloudProjectAccess = async (input: {
  settleActiveRecording: () => Promise<void>
  flushMidiWrites: () => Promise<void>
  revokeAccess: () => Promise<void>
  purgeCache: () => Promise<void>
  reloadProjects: () => Promise<void>
}) => {
  await input.settleActiveRecording()
  await input.flushMidiWrites()
  await input.revokeAccess()
  await input.purgeCache()
  await input.reloadProjects()
}

export const deleteCurrentCloudProjectAccess = async (input: {
  settleActiveRecording: () => Promise<void>
  deleteCurrentProject: () => Promise<DeleteCurrentOwnedRoomResult>
  navigate: (result: Extract<DeleteCurrentOwnedRoomResult, { status: 'deleted' }>) => Promise<void>
}): Promise<DeleteCurrentOwnedRoomResult> => {
  await input.settleActiveRecording()
  const result = await input.deleteCurrentProject()

  if (result.status === 'deleted') await input.navigate(result)

  return result
}

export const deleteCurrentLocalProjectAccess = async (input: {
  flushPendingWrites: () => Promise<void>
  createDestination: () => Promise<string>
  reloadProjects: () => Promise<void>
  navigate: (projectId: string) => Promise<void>
  deleteCurrentProject: () => Promise<void>
}) => {
  await input.flushPendingWrites()
  const destinationProjectId = await input.createDestination()
  await input.reloadProjects()
  await input.navigate(destinationProjectId)
  await input.flushPendingWrites()
  await input.deleteCurrentProject()
  await input.reloadProjects()
}

type EnsureOwnedRoomOptions = {
  showAlertOnError?: boolean
}

type UseTimelineDataInput = {
  notify: (title: string, message: string) => void
  bootstrapIfEmpty: boolean
}

type UseTimelineDataReturn = {
  projectId: Accessor<string>
  mountedProjectGeneration: Accessor<number>
  setProjectId: (projectId: string) => Promise<void>
  userId: () => string
  projects: Accessor<TimelineProject[]>
  currentProjectRole: Accessor<ProjectRole | null>
  fullView: SettledQueryResult<FunctionReturnType<typeof convexApi.timeline.fullViewAuthed>, Error>
  navigateToRoom: (projectId: string) => Promise<void>
  setProjectTransitionSettlement: (settle: (() => Promise<void>) | undefined) => void
  createProject: (request?: { kind: 'local' | 'cloud'; name: string }) => Promise<ProjectMutationOutcome>
  renameProject: (projectId: string, name: string) => Promise<ProjectMutationOutcome>
  deleteProject: (projectId: string) => Promise<ProjectMutationOutcome>
}

type ProjectPayload = { projectId?: unknown; name?: unknown }

const isProjectPayload = (cause: unknown): cause is ProjectPayload => (
  typeof cause === 'object' && cause !== null
)

const isString = (cause: unknown): cause is string => typeof cause === 'string'

const isProjectAccessLost = <Failure>(error: Failure) => readControlErrorV1(error)?.code === 'forbidden'

const normalizeProjects = (cause: unknown): TimelineProject[] => {
  if (!Array.isArray(cause)) return []

  return cause.flatMap((project) => {
    if (!isProjectPayload(project)) return []
    const projectId = isString(project.projectId) ? project.projectId : ''
    const name = isString(project.name) ? project.name : ''

    if (!projectId || !name) return []

    return [{ projectId, name }]
  })
}

export function useTimelineData(input: UseTimelineDataInput): UseTimelineDataReturn {
  const [localProjects, setLocalProjects] = createSignal<TimelineProject[]>([])
  const pendingOwnedRoomKeys = new Set<string>()

  const session = useSessionQuery()
  const userId = () => session.data?.user?.id ?? ''

  const loadLocalProjects = async () => {
    const rows = await listLocalProjects()
    setLocalProjects(rows.map((project) => ({
      projectId: project.id,
      name: project.name,
      mode: project.mode,
    })))
  }

  const route = useTimelineProjectRoute({
    onLocalProjectOpened: (rid) => void markLocalProjectOpened(rid).then(loadLocalProjects),
    bootstrapIfEmpty: input.bootstrapIfEmpty,
  })

  const projectId = route.projectId
  const mountedProjectGeneration = route.mountedProjectGeneration
  const bootstrapProjectId = route.bootstrapProjectId
  const acceptingShareToken = route.acceptingShareToken
  const setAcceptingShareToken = route.setAcceptingShareToken
  const setProjectId = route.setProjectId
  const replaceRoom = route.replaceRoom
  const navigateToRoom = route.navigateToRoom
  const setProjectTransitionSettlement = route.setProjectTransitionSettlement
  const clearBootstrapProjectId = route.clearBootstrapProjectId

  // Runs on mount and whenever the open project changes, so a project opened elsewhere (dashboard) lists here.
  createEffect(
    projectId,
    () => {
      void loadLocalProjects()
    },
  )

  onSettled(() => {
    const flushMidi = () => {
      void flushAllMidiProjectWrites().catch(() => undefined)
    }

    window.addEventListener('pagehide', flushMidi)

    return () => window.removeEventListener('pagehide', flushMidi)
  })

  createEffect(
    () => projectId(),
    (rid) => {
      if (!isLocalId('project', rid)) return
      const unsubscribe = subscribeToLocalProjectChanges(rid, () => void loadLocalProjects())

      return unsubscribe
    },
  )

  // Opening a project is the owner path: the migration of clip MIDI mappings runs once per project and a failure retries on the next open.
  createEffect(
    () => ({ rid: projectId(), uid: userId() }),
    ({ rid, uid }) => {
      if (isLocalId('project', rid)) void migrateLocalLegacyMidiMappings(rid).catch(() => undefined)
      else if (rid && uid) void convexClient.mutation(convexApi.midiMappingsMigration.migrateLegacy, { projectId: rid }).catch(() => undefined)
    },
  )

  const myProjects = useConvexQuery(
    convexApi.projects.listMineDetailed,
    () => userId() ? ({}) : null,
    () => ['my-projects', userId()]
  )

  const projectsLoaded = createMemo(() => myProjects.status === 'success')

  const projects = createMemo<TimelineProject[]>(() => {
    const byId = new Map<string, TimelineProject>()

    for (const project of normalizeProjects(myProjects.data)) byId.set(project.projectId, project)

    for (const project of localProjects()) byId.set(project.projectId, project)

    return [...byId.values()]
  })

  const hasLocalProject = (rid: string) => localProjects().some((project) => project.projectId === rid)

  const fullView = useConvexQuery(
    convexApi.timeline.fullViewAuthed,
    () => {
      const rid = projectId()
      const uid = userId()

      if (!rid || isLocalId('project', rid) || !uid || bootstrapProjectId() === rid || acceptingShareToken()) return null

      return { projectId: rid }
    },
    () => ['timeline-full-view-authed', projectId(), userId(), bootstrapProjectId(), acceptingShareToken()]
  )

  const projectRole = useConvexQuery(
    convexApi.projectAccess.roleForUser,
    () => {
      const rid = projectId()
      const uid = userId()

      if (!rid || isLocalId('project', rid) || !uid || bootstrapProjectId() === rid || acceptingShareToken()) return null

      return { projectId: rid }
    },
    () => ['timeline-project-role', projectId(), userId(), bootstrapProjectId(), acceptingShareToken()]
  )

  const currentProjectRole = createMemo<ProjectRole | null>(() => (
    isProjectRole(projectRole.data) ? projectRole.data : null
  ))

  createEffect(
    () => ({ rid: projectId(), data: fullView.data }),
    ({ rid, data }) => {
      if (!rid || isLocalId('project', rid) || !data) return
      void cacheRemoteTimelineSnapshot(rid, data).catch(() => undefined)
    },
  )

  createEffect(
    () => ({ token: acceptingShareToken(), uid: userId() }),
    ({ token, uid }) => {
      if (!token || !uid) return
      void acceptShareInvite(token)
        .then((acceptedProjectId) => {
          setAcceptingShareToken(null)
          clearShareTokenFromLocation()

          if (acceptedProjectId) void replaceRoom(acceptedProjectId)
        })
        .catch(() => {
          setAcceptingShareToken(null)
          clearShareTokenFromLocation()
          input.notify('Share link failed', 'This share link could not be accepted.')
        })
    },
  )

  const createOwnedRoom = async (
    rid: string,
    uid: string,
    options?: EnsureOwnedRoomOptions,
    name?: string,
  ): Promise<CreateOwnedRoomResult> => {
    const key = `${uid}:${rid}`

    if (!rid || !uid || pendingOwnedRoomKeys.has(key)) {
      return { status: 'error' }
    }

    pendingOwnedRoomKeys.add(key)

    try {
      await createCloudProject(rid, name)

      return { status: 'created' }
    } catch {
      if (options?.showAlertOnError) {
        input.notify('Project create failed', 'This project could not be created.')
      }

      return { status: 'error' }
    } finally {
      pendingOwnedRoomKeys.delete(key)
    }
  }

  createTrackedEffect(() => {
    const uid = userId()

    if (!uid) return
    const bootstrapRid = bootstrapProjectId()

    if (!bootstrapRid) return
    const accessibleProjects = projects()
    const key = `${uid}:${bootstrapRid}`

    if (pendingOwnedRoomKeys.has(key)) return

    if (!projectsLoaded()) return

    if (accessibleProjects.length > 0) {
      const target = accessibleProjects[0]?.projectId

      if (target && target !== projectId()) {
        replaceRoom(target)
      } else {
        clearBootstrapProjectId()
      }

      return
    }

    void createOwnedRoom(bootstrapRid, uid, { showAlertOnError: true }).then((result) => {
      if (bootstrapProjectId() !== bootstrapRid) return

      if (result.status === 'created' && projectId() !== bootstrapRid) {
        replaceRoom(bootstrapRid)

        return
      }

      clearBootstrapProjectId()
    })
  })

  const deleteOwnedRoom = async (
    targetProjectId: string,
    options?: { showAlertOnError?: boolean },
  ): Promise<DeleteOwnedRoomResult> => {
    try {
      await flushMidiProjectWrites(targetProjectId)
      await deleteCloudProject(targetProjectId)

      return { status: 'deleted' as const }
    } catch {
      if (options?.showAlertOnError !== false) {
        input.notify('Project delete failed', 'This project could not be deleted.')
      }

      return { status: 'error' as const }
    }
  }

  const leaveCloudProject = async (
    targetProjectId: string,
  ): Promise<LeaveCloudProjectResult> => {
    try {
      await leaveCloudProjectAccess({
        settleActiveRecording: async () => {
          if (targetProjectId === projectId()) await route.settleProjectTransition()
        },
        flushMidiWrites: async () => await flushMidiProjectWrites(targetProjectId),
        revokeAccess: async () => await revokeCloudProjectAccess(targetProjectId),
        purgeCache: async () => await purgeLocalProjectCache(targetProjectId),
        reloadProjects: async () => await loadLocalProjects(),
      })

      return { status: 'left' as const }
    } catch {
      input.notify('Project remove failed', 'This project could not be removed from your account.')

      return { status: 'error' as const }
    }
  }

  const navigateAfterAccessLoss = async (targetProjectId: string) => {
    try {
      await flushMidiProjectWrites(targetProjectId)
    } catch (error) {
      if (!isProjectAccessLost(error)) throw error

      discardMidiProjectWrites(targetProjectId)
    }

    await purgeLocalProjectCache(targetProjectId)
    await loadLocalProjects()
    const destinationProjectId = projects().find((project) => project.projectId !== targetProjectId)?.projectId

    if (destinationProjectId) {
      await navigateToRoom(destinationProjectId)

      return
    }

    const replacement = await createLocalProject(getNextUntitledProjectName(projects()))
    await loadLocalProjects()
    await navigateToRoom(replacement.id)
  }

  createEffect(
    () => {
      if (fullView.status !== 'error') return undefined
      const currentProjectId = projectId()

      if (!currentProjectId || isLocalId('project', currentProjectId)) return undefined

      return isProjectAccessLost(fullView.error) ? currentProjectId : undefined
    },
    (lostProjectId) => untrack(() => {
      if (!lostProjectId) return
      void navigateAfterAccessLoss(lostProjectId).catch(() => {
        input.notify('Project access changed', 'Pending MIDI changes could not be saved.')
      })
    }),
  )

  const deleteCurrentOwnedRoom = async (
    targetProjectId: string,
    ownerUserId: string,
  ): Promise<DeleteCurrentOwnedRoomResult> => {
    const existingDestination = projects().find((project) => project.projectId !== targetProjectId)?.projectId
    const destinationProjectId = existingDestination ?? crypto.randomUUID()
    let createdDestination = false

    if (!existingDestination) {
      const created = await createOwnedRoom(destinationProjectId, ownerUserId, { showAlertOnError: true })

      if (created.status !== 'created') {
        return { status: 'error' as const }
      }

      createdDestination = true
    }

    const result = await deleteOwnedRoom(targetProjectId)

    if (result.status !== 'deleted') {
      if (createdDestination) {
        await deleteOwnedRoom(destinationProjectId, { showAlertOnError: false })
      }

      return result
    }

    return {
      status: 'deleted' as const,
      destinationProjectId,
    }
  }

  const createProject = async (request?: { kind: 'local' | 'cloud'; name: string }): Promise<ProjectMutationOutcome> => {
    const currentProjectId = projectId()
    const ownerUserId = userId()

    try {
      const kind = request?.kind ?? 'local'
      const name = request?.name ?? getNextUntitledProjectName(projects())
      await createProjectWithKind({
        kind,
        name,
        currentProjectId,
        ownerUserId,
        createLocal: async (projectName) => (await createLocalProject(projectName)).id,
        createCloud: async (rid, projectName) => {
          if (!ownerUserId) throw new Error('Sign in is required to create a cloud project.')

          const result = await createOwnedRoom(rid, ownerUserId, { showAlertOnError: false }, projectName)

          if (result.status !== 'created') throw new Error('Project create failed')
        },
        flushCurrentProject: async (rid) => await flushMidiProjectWrites(rid),
        loadLocalProjects: async () => await loadLocalProjects(),
        navigate: async (rid) => await navigateToRoom(rid),
      })

      return { status: 'success' }
    } catch {
      input.notify('Project create failed', 'This project could not be created.')

      return { status: 'error' }
    }
  }

  const renameProject = async (targetProjectId: string, name: string): Promise<ProjectMutationOutcome> => {
    if (isLocalId('project', targetProjectId)) {
      try {
        await renameLocalProject(targetProjectId, name)
        await loadLocalProjects()

        return { status: 'success' }
      } catch {
        input.notify('Local project rename failed', 'This local project could not be renamed.')

        return { status: 'error' }
      }
    }

    const ownerUserId = userId()

    if (!ownerUserId) return { status: 'error' }

    try {
      await convexClient.mutation(convexApi.projects.setName, {
        projectId: targetProjectId,
        name,
      })

      return { status: 'success' }
    } catch {
      input.notify('Project rename failed', 'This project could not be renamed.')

      return { status: 'error' }
    }
  }

  const deleteProject = async (targetProjectId: string): Promise<ProjectMutationOutcome> => {
    if (isLocalId('project', targetProjectId) && hasLocalProject(targetProjectId)) {
      try {
        if (targetProjectId === projectId()) {
          await deleteCurrentLocalProjectAccess({
            flushPendingWrites: async () => await flushLocalProjectPendingWrites(targetProjectId),
            createDestination: async () => (await createLocalProject(getNextUntitledProjectName(projects()))).id,
            reloadProjects: async () => await loadLocalProjects(),
            navigate: async (destinationProjectId) => await navigateToRoom(destinationProjectId),
            deleteCurrentProject: async () => await deleteLocalProject(targetProjectId),
          })
        } else {
          await flushLocalProjectPendingWrites(targetProjectId)
          await deleteLocalProject(targetProjectId)
          await loadLocalProjects()
        }

        return { status: 'success' }
      } catch {
        input.notify('Local project delete failed', 'This local project could not be deleted.')

        return { status: 'error' }
      }
    }

    const ownerUserId = userId()

    if (!ownerUserId) return { status: 'error' }

    const canDeleteAsOwner = await convexClient.query(convexApi.projects.canDeleteAsOwner, {
      projectId: targetProjectId,
    }).catch(() => false)

    if (!canDeleteAsOwner) {
      const result = await leaveCloudProject(targetProjectId)

      if (result.status !== 'left') return { status: 'error' }

      if (targetProjectId !== projectId()) return { status: 'success' }
      const destinationProjectId = projects().find((project) => project.projectId !== targetProjectId)?.projectId

      if (destinationProjectId) {
        await navigateToRoom(destinationProjectId)

        return { status: 'success' }
      }

      const replacement = await createLocalProject(getNextUntitledProjectName(projects()))
      await loadLocalProjects()
      await navigateToRoom(replacement.id)

      return { status: 'success' }
    }

    if (targetProjectId !== projectId()) {
      const result = await deleteOwnedRoom(targetProjectId)

      return result.status === 'deleted' ? { status: 'success' } : { status: 'error' }
    }

    try {
      const result = await deleteCurrentCloudProjectAccess({
        settleActiveRecording: async () => await route.settleProjectTransition(),
        deleteCurrentProject: async () => await deleteCurrentOwnedRoom(targetProjectId, ownerUserId),
        navigate: async (deleted) => await navigateToRoom(deleted.destinationProjectId),
      })

      return result.status === 'deleted' ? { status: 'success' } : { status: 'error' }
    } catch {
      input.notify('Project delete failed', 'This project could not be deleted.')

      return { status: 'error' }
    }
  }

  return {
    projectId,
    mountedProjectGeneration,
    setProjectId,
    userId,
    projects,
    currentProjectRole,
    fullView,
    navigateToRoom,
    setProjectTransitionSettlement,
    createProject,
    renameProject,
    deleteProject,
  }
}
