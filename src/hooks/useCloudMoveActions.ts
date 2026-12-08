import { createEffect, createMemo, createSignal, type Accessor } from 'solid-js'
import { isLocalId } from '@daw-browser/shared'
import { readCloudMoveDone, readCloudMoveState } from '~/lib/cloud-move/journal'
import {
  CloudMoveRunError,
  cloudMoveAvailability,
  type CloudMoveMenuModel,
  type CloudMovePorts,
  type CloudMoveStatus,
  type CloudMoveSummary,
} from '~/lib/cloud-move/view'
import type { LocalProjectSyncStateRow } from '~/lib/local-project-db'
import { userFacingError } from '~/lib/user-facing-error'

type Input = {
  projectId: Accessor<string>
  userId: Accessor<string | undefined>
  navigateToRoom: (projectId: string) => void
  ports: CloudMovePorts
}

/**
 * The Move to cloud flow of the open local project. The journal in the project's own database is the only record of a move:
 * a project is read-only (`active`) while it holds an unfinished journal or the move is running, and `moved` once it holds the done marker.
 */
export const useCloudMoveActions = (input: Input) => {
  const { ports } = input
  const [journal, setJournal] = createSignal<readonly LocalProjectSyncStateRow[]>([])
  const [runningProjectId, setRunningProjectId] = createSignal<string>()
  const [phase, setPhase] = createSignal(0)
  const [dialogOpen, setDialogOpen] = createSignal(false)
  const [summary, setSummary] = createSignal<CloudMoveSummary>()
  const [failure, setFailure] = createSignal<{ message: string; sections: string[] }>()

  const refreshJournal = async (projectId: string) => {
    const rows = await ports.readJournal(projectId)

    if (input.projectId() === projectId) setJournal(rows)
  }

  createEffect(
    () => input.projectId(),
    (projectId) => {
      setJournal([])
      setDialogOpen(false)
      setSummary(undefined)
      setFailure(undefined)

      if (isLocalId('project', projectId)) void refreshJournal(projectId).catch(() => undefined)
    },
  )

  const status = createMemo<CloudMoveStatus>(() => {
    if (runningProjectId() === input.projectId()) return 'running'

    if (readCloudMoveState(journal())) return 'interrupted'

    return readCloudMoveDone(journal()) ? 'moved' : 'idle'
  })

  const active = () => status() === 'running' || status() === 'interrupted'
  const signedIn = () => Boolean(input.userId())

  const moveToCloud = async () => {
    const projectId = input.projectId()

    if (!signedIn() || !isLocalId('project', projectId)) return
    setFailure(undefined)

    try {
      setSummary(await ports.summarize(projectId))
      setDialogOpen(true)
    } catch (error) {
      setFailure({ message: error instanceof Error ? error.message : 'The project could not be read.', sections: [] })
      setDialogOpen(true)
    }
  }

  const start = async () => {
    const projectId = input.projectId()

    if (!signedIn() || runningProjectId() !== undefined || (summary()?.blockers.length ?? 0) > 0) return
    setFailure(undefined)
    setPhase(0)
    setRunningProjectId(projectId)

    try {
      await ports.run(projectId, setPhase)
    } catch (error) {
      setFailure({
        message: userFacingError(error, 'The move failed.'),
        sections: error instanceof CloudMoveRunError ? error.sections : [],
      })
    }

    await refreshJournal(projectId).catch(() => undefined)
    setRunningProjectId(undefined)
  }

  const cancel = async () => {
    const projectId = input.projectId()

    if (runningProjectId() !== undefined) return

    try {
      await ports.cancel(projectId)
      setFailure(undefined)
      setDialogOpen(false)
    } catch (error) {
      setFailure({ message: error instanceof Error ? error.message : 'The move could not be cancelled.', sections: [] })
    }

    await refreshJournal(projectId).catch(() => undefined)
  }

  const cloudMove = createMemo<CloudMoveMenuModel>(() => ({
    status: status(),
    cloudProjectId: readCloudMoveDone(journal())?.cloudProjectId,
    dialogOpen: dialogOpen(),
    summary: summary(),
    phase: phase(),
    failure: failure(),
    canMove: cloudMoveAvailability({ signedIn: signedIn(), blockers: [] }),
    canStart: cloudMoveAvailability({ signedIn: signedIn(), blockers: summary()?.blockers ?? [] }),
    onMoveToCloud: moveToCloud,
    onStart: () => void start(),
    onCancel: () => void cancel(),
    onClose: () => { if (runningProjectId() === undefined) setDialogOpen(false) },
    onOpenCloudProject: () => {
      const cloudProjectId = readCloudMoveDone(journal())?.cloudProjectId

      if (cloudProjectId) input.navigateToRoom(cloudProjectId)
    },
  }))

  return { cloudMove, active, moveToCloud }
}
