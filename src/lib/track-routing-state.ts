import type { FunctionArgs } from 'convex/server'
import { toCloudTrackId } from '~/lib/cloud-id-args'
import type { convexApi } from '~/lib/convex'
import type { TrackRoutingSnapshot } from '~/lib/undo/types'
import type { TrackId, TrackRouting, TrackSend } from '@daw-browser/timeline-core/types'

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

export type SendChange = { targetId: TrackId; amount: number; tap?: TrackSend['tap'] }

const tapOf = (send: TrackSend) => send.tap ?? 'post-fader'

// The one send a routing change sets, when nothing else differs, so a cloud undo can write that send alone. A send
// that stays carries its tap explicitly, because the server keeps the tap it has when none is given.
export function readSoleSendChange(before: TrackRouting, after: TrackRouting): SendChange | undefined {
  if (before.outputTargetId !== after.outputTargetId) return undefined
  const beforeSends = before.sends ?? []
  const afterSends = after.sends ?? []
  const targetIds = new Set([...beforeSends, ...afterSends].map((send) => send.targetId))
  let change: SendChange | undefined

  for (const targetId of targetIds) {
    const was = beforeSends.find((send) => send.targetId === targetId)
    const now = afterSends.find((send) => send.targetId === targetId)

    if (was && now && was.amount === now.amount && tapOf(was) === tapOf(now)) continue

    if (change) return undefined
    change = { targetId, amount: now?.amount ?? 0, tap: now && tapOf(now) }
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
