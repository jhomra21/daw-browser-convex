import { createAuditionReleaseTimerOwnership } from '~/lib/audition-release-timer-ownership'
import type { MappedMove } from '~/lib/midi/project-midi-mapping-router'

// Long enough to span the pauses inside one slow sweep of a knob, short enough that the value is saved before the player looks away.
export const MAPPED_MOVE_SETTLE_MS = 250

type MappedMoveFollowerOptions = {
  // How long a parameter must stay still before its final value is saved. A controller sends a move as a stream of events with
  // no end marker, and one save per event would write the project hundreds of times a second, so stillness is the only end
  // there is. The timer is per parameter and owned here: it is cleared when its parameter settles, on cancel, and on dispose.
  settleMs: number
  scheduler: { schedule: (callback: () => void, delayMs: number) => number; clear: (timer: number) => void }
  // The values the controller holds right now, by automation target key; the controls that show automation show these instead.
  show: (values: ReadonlyMap<string, number>) => void
  // Saves a settled value through the parameter's normal commit path.
  save: (move: MappedMove) => void
}

// Shows a mapped parameter moving with its controller and saves the value it stops at, once.
export const createMappedMoveFollower = (options: MappedMoveFollowerOptions) => {
  const timers = createAuditionReleaseTimerOwnership<string>({ schedule: options.scheduler.schedule, clear: options.scheduler.clear })
  const latest = new Map<string, MappedMove>()

  const publish = () => options.show(new Map([...latest].map(([key, move]) => [key, move.value])))

  const settle = (key: string) => {
    const move = latest.get(key)

    if (!move) return
    latest.delete(key)
    options.save(move)
    publish()
  }

  const cancel = () => {
    timers.clear()
    latest.clear()
    publish()
  }

  return {
    // A discrete move, such as a note toggle, has no stream to wait out: it saves as it arrives.
    move: (move: MappedMove, { immediate = false } = {}) => {
      latest.set(move.targetKey, move)
      publish()

      if (immediate) {
        timers.cancel(move.targetKey)
        settle(move.targetKey)
      } else timers.schedule(move.targetKey, options.settleMs, () => settle(move.targetKey))
    },
    cancel,
  }
}
