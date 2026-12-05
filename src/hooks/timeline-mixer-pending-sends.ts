import type { Track } from '@daw-browser/timeline-core/types'
import type { LocalTrackRouting } from './timeline-mixer-controller-types'

// The parts of a track's routing this client changed and the server has not confirmed yet.
export type OwnRouting = { output: boolean; sends: ReadonlySet<Track['id']> }

type Send = LocalTrackRouting['sends'][number] | undefined

const sendOf = (routing: LocalTrackRouting, targetId: Track['id']): Send => routing.sends.find((send) => send.targetId === targetId)

const isSameSend = (left: Send, right: Send) => (
  Math.abs((left?.amount ?? 0) - (right?.amount ?? 0)) <= 1e-6
  && (!left || !right || (left.tap ?? 'post-fader') === (right.tap ?? 'post-fader'))
)

// The parts of a routing that a change touched.
export const changedRouting = (before: LocalTrackRouting, after: LocalTrackRouting): OwnRouting => {
  const targetIds = new Set([...before.sends, ...after.sends].map((send) => send.targetId))

  return {
    output: before.outputTargetId !== after.outputTargetId,
    sends: new Set([...targetIds].filter((targetId) => !isSameSend(sendOf(before, targetId), sendOf(after, targetId)))),
  }
}

export const markOwnRouting = (own: OwnRouting | undefined, changed: OwnRouting): OwnRouting => ({
  output: (own?.output ?? false) || changed.output,
  sends: new Set([...(own?.sends ?? []), ...changed.sends]),
})


// A pending routing shows this client's changes over the server's. The server confirms each change when it holds the
// same value, whatever a collaborator changed meanwhile; a change whose write `finished` also goes, so the server's value
// (a collaborator's, or the one a refused write left) shows. What is still waiting stays on top of the server's routing.
export const settlePendingRouting = (pending: LocalTrackRouting, server: LocalTrackRouting, own: OwnRouting, finished: OwnRouting) => {
  const output = own.output && !finished.output && pending.outputTargetId !== server.outputTargetId
  const sends = new Set([...own.sends].filter((targetId) => !finished.sends.has(targetId) && !isSameSend(sendOf(pending, targetId), sendOf(server, targetId))))

  if (!output && sends.size === 0) return undefined

  return {
    own: { output, sends },
    routing: {
      outputTargetId: output ? pending.outputTargetId : server.outputTargetId,
      sends: [
        ...server.sends.filter((send) => !sends.has(send.targetId)),
        ...pending.sends.filter((send) => sends.has(send.targetId)),
      ],
    },
  }
}
