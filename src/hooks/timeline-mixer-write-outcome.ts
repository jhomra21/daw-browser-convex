import { queuedWriteSchema, type TrackWriteResult } from '~/lib/timeline-track-write-adapter'
import { readSharedOutboxOperation } from '~/lib/shared-outbox'
import { subscribeToSharedOutboxSettlements } from '~/lib/shared-outbox-settlement'

// Waits, without polling, for the outbox to apply or dead-letter an admitted write; the settlement wake says when to look.
const followQueuedWrite = (projectId: string, userId: string, operationId: string) => new Promise<'applied' | 'refused'>((resolve) => {
  let unsubscribe = () => {}

  const look = async () => {
    const read = await readSharedOutboxOperation(projectId, userId, operationId)

    if (read.status === 'pending') return
    unsubscribe()
    resolve(read.status === 'rejected' ? 'refused' : 'applied')
  }

  unsubscribe = subscribeToSharedOutboxSettlements(projectId, userId, () => { void look() })
  void look()
})

type WriteOutcome = { applied: () => void; refused: () => void }

export type ObserveWrite = (result: TrackWriteResult, outcome: WriteOutcome) => void

// A write that returned is applied unless the outbox only admitted it for retry; then it is applied or refused later.
export const onWriteOutcome = (result: TrackWriteResult, project: { projectId: string; userId: string }, outcome: WriteOutcome) => {
  const queued = queuedWriteSchema.safeParse(result)

  if (!queued.success) return outcome.applied()
  void followQueuedWrite(project.projectId, project.userId, queued.data.queuedOperationId).then((settled) => outcome[settled]())
}
