import { z } from 'zod'
import { queuedWriteSchema, type TrackWriteResult } from '~/lib/timeline-track-write-adapter'
import { readSharedOutboxOperation } from '~/lib/shared-outbox'
import { subscribeToSharedOutboxSettlements } from '~/lib/shared-outbox-settlement'

// A queued mute or solo that the server later refused is recorded as a successful result with this status.
const deniedResultSchema = z.object({ status: z.literal('access-denied') })

// Waits, without polling, for the outbox to dead-letter an admitted write; the settlement wake says when to look.
// Returns its cancel. The wait ends, and the listener goes, on any outcome or when the outbox cannot be read.
const followQueuedWrite = (projectId: string, userId: string, operationId: string, onEnd: (refused: boolean) => void) => {
  let unsubscribe = () => {}
  let done = false

  const stop = () => {
    if (done) return
    done = true
    unsubscribe()
  }

  const look = async () => {
    try {
      const read = await readSharedOutboxOperation(projectId, userId, operationId)

      if (done || read.status === 'pending') return
      stop()
      onEnd(read.status === 'rejected' || (read.status === 'applied' && deniedResultSchema.safeParse(read.result).success))
    } catch {
      stop()
      onEnd(false)
    }
  }

  unsubscribe = subscribeToSharedOutboxSettlements(projectId, userId, () => { void look() })
  void look()

  return stop
}

export type ObserveWrite = (result: TrackWriteResult, refused: () => void) => void

// A write that returned is applied unless the outbox only admitted it for retry; then it may be refused later.
// A write is issued for one project and controller generation; its result after a dispose is not followed.
export const createWriteOutcomes = () => {
  const following = new Set<() => void>()
  let generation = 0

  const issue = ({ projectId, userId }: { projectId: string; userId: string }): ObserveWrite => {
    const issuedIn = generation

    return (result, refused) => {
      if (issuedIn !== generation) return
      const queued = queuedWriteSchema.safeParse(result)

      if (!queued.success) return

      const cancel = followQueuedWrite(projectId, userId, queued.data.queuedOperationId, (wasRefused) => {
        following.delete(cancel)

        if (wasRefused) refused()
      })

      following.add(cancel)
    }
  }

  return {
    issue,
    dispose: () => {
      generation += 1

      for (const cancel of following) cancel()
      following.clear()
    },
  }
}
