import { convexClient } from '~/lib/convex'
import { disableProjectBackup } from '~/lib/cloud-backup'
import { deleteCloudProject } from '~/lib/cloud-projects-api'
import { exportLocalProjectRows, getLocalProject, openLocalProjectDb } from '~/lib/local-project-db'
import { notifyLocalProjectChanged } from '~/lib/local-project-changes'
import { flushLocalProjectPendingWrites } from '~/lib/local-project-pending-writes'
import { cancelCloudMove, CloudMoveBlockedError, CloudMoveVerifyError, runCloudMove } from './execute'
import { CLOUD_MOVE_JOURNAL_KEYS } from './journal'
import { summarizeCloudMove } from './summary'
import { uploadMovedAsset } from './upload'
import { CloudMoveRunError, describeCloudMoveBlocker, type CloudMovePorts } from './view'

const readJournal: CloudMovePorts['readJournal'] = async (projectId) => {
  const db = await openLocalProjectDb(projectId)
  const rows = await Promise.all(CLOUD_MOVE_JOURNAL_KEYS.map((key) => db.get('syncState', key)))

  return rows.flatMap((row) => (row ? [row] : []))
}

const toRunError = (error: Error) => {
  if (error instanceof CloudMoveVerifyError) return new CloudMoveRunError(error.message, [...new Set(error.differences.map((difference) => difference.section))])

  if (error instanceof CloudMoveBlockedError) return new CloudMoveRunError(error.blockers.map(describeCloudMoveBlocker).join(' '), [])

  return error
}

/** The app's move ports: the real executor, the real upload and the app's cloud project delete. */
export const cloudMovePorts: CloudMovePorts = {
  readJournal,
  summarize: async (projectId) => {
    await flushLocalProjectPendingWrites(projectId)

    return summarizeCloudMove(await exportLocalProjectRows(projectId))
  },
  run: async (projectId, onPhase) => {
    try {
      await flushLocalProjectPendingWrites(projectId)

      const { cloudProjectId } = await runCloudMove({
        projectId,
        name: (await getLocalProject(projectId))?.name ?? 'Untitled',
        convex: convexClient,
        upload: uploadMovedAsset,
        createCloudId: () => crypto.randomUUID(),
        onPhase,
      })

      // The cloud project is the live copy now: a background backup of this one would only upload a diverging second copy.
      await disableProjectBackup(projectId)

      return { cloudProjectId }
    } catch (error) {
      throw error instanceof Error ? toRunError(error) : error
    } finally {
      notifyLocalProjectChanged(projectId)
    }
  },
  cancel: async (projectId) => {
    try {
      await cancelCloudMove({ projectId, deleteCloudProject })
    } finally {
      notifyLocalProjectChanged(projectId)
    }
  },
}
