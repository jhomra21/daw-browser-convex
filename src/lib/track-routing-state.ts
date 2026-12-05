import type { FunctionArgs } from 'convex/server'
import { toCloudTrackId } from '~/lib/cloud-id-args'
import type { convexApi } from '~/lib/convex'
import type { TrackRoutingSnapshot } from '~/lib/undo/types'
import type { TrackId, TrackRouting } from '@daw-browser/timeline-core/types'

export function isTrackRoutingEqual(left: TrackRoutingSnapshot, right: TrackRoutingSnapshot) {
  if (left.outputTargetId !== right.outputTargetId) return false

  if (left.sends.length !== right.sends.length) return false

  for (let index = 0; index < left.sends.length; index++) {
    const leftSend = left.sends[index]
    const rightSend = right.sends[index]

    if (!rightSend) return false

    if (leftSend.targetId !== rightSend.targetId) return false

    if (Math.abs(leftSend.amount - rightSend.amount) > 1e-6) return false

    if ((leftSend.tap ?? 'post-fader') !== (rightSend.tap ?? 'post-fader')) return false
  }

  return true
}

// The one send a routing change sets, when nothing else differs, so a cloud undo can write that send alone.
export function readSoleSendChange(before: TrackRouting, after: TrackRouting): { targetId: TrackId; amount: number } | undefined {
  if (before.outputTargetId !== after.outputTargetId) return undefined
  const beforeSends = before.sends ?? []
  const afterSends = after.sends ?? []
  const targetIds = new Set([...beforeSends, ...afterSends].map((send) => send.targetId))
  let change: { targetId: TrackId; amount: number } | undefined

  for (const targetId of targetIds) {
    const was = beforeSends.find((send) => send.targetId === targetId)
    const now = afterSends.find((send) => send.targetId === targetId)

    if (was && now && was.amount === now.amount && was.tap === now.tap) continue

    // The server keeps a send's tap while the send exists, and has none for a send it dropped, so a tap change or a
    // restored send with a tap needs the whole routing.
    const tapChanged = was && now ? was.tap !== now.tap : !was && now?.tap !== undefined && now.tap !== 'post-fader'

    if (change || tapChanged) return undefined
    change = { targetId, amount: now?.amount ?? 0 }
  }

  return change
}

export function buildTrackRoutingMutationInput(input: {
  trackId: TrackId
  routing: TrackRoutingSnapshot
}): FunctionArgs<typeof convexApi.tracks.setRouting> {
  return {
    trackId: toCloudTrackId(input.trackId),
    outputTargetId: input.routing.outputTargetId ? toCloudTrackId(input.routing.outputTargetId) : null,
    sends: input.routing.sends.map(send => ({
      targetId: toCloudTrackId(send.targetId),
      amount: send.amount,
      tap: send.tap,
    })),
  }
}
