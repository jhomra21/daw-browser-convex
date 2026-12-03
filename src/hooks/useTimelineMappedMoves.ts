import { onCleanup } from 'solid-js'

import type { MappedMove } from '~/lib/midi/project-midi-mapping-router'
import { createMappedMoveFollower, MAPPED_MOVE_SETTLE_MS } from '~/lib/midi/mapped-move-follower'

type UseTimelineMappedMovesOptions = {
  // Where the held values are shown, by automation target key.
  show: (values: ReadonlyMap<string, number>) => void
  // The automation lane of the target yields to the controller until it is re-enabled.
  overrideTarget: (targetKey: string) => void
  // A fader's own commit path.
  saveVolume: (move: MappedMove) => void
  // Every other target is saved to its processor through project control, without an undo entry.
  saveProcessor: (move: MappedMove) => Promise<void>
  notify: (title: string, message: string) => void
}

// What a controller does to a mapped parameter that the live sound path does not: it overrides the target's automation, the
// control follows it, and the value it settles at is saved once, with no undo entry.
export const useTimelineMappedMoves = (options: UseTimelineMappedMovesOptions) => {
  const follower = createMappedMoveFollower({
    settleMs: MAPPED_MOVE_SETTLE_MS,
    // A controller streams a move with no end marker; the settle timer is its only end. Each timer is per parameter and is
    // cleared when it fires, when the follower is cancelled, and when this owner is disposed.
    scheduler: {
      schedule: (callback, delayMs) => window.setTimeout(callback, delayMs),
      clear: (timer) => window.clearTimeout(timer),
    },
    show: options.show,
    save: (move) => {
      if (move.parameter.descriptor.owner === 'mixer') return options.saveVolume(move)

      return options.saveProcessor(move)
    },
    failed: (cause) => options.notify('Mapped parameter not saved', cause instanceof Error ? cause.message : 'The value a controller set could not be saved.'),
  })

  onCleanup(follower.cancel)

  return {
    cancel: follower.cancel,
    move: (move: MappedMove, details: { immediate: boolean }) => {
      options.overrideTarget(move.targetKey)
      follower.move(move, details)
    },
  }
}
