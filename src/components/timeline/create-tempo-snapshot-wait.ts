import { createEffect, onCleanup, type Accessor } from 'solid-js'

type Waiter = { fromBpm: number; toBpm: number; resolve: (reached: boolean) => void }

// Waits for the project subscription to leave the old tempo. It resolves true when the new tempo arrives, and false
// when a different tempo arrives first or the timeline closes, so a tempo write never waits for a value that may not come.
export const createTempoSnapshotWait = (bpm: Accessor<number>) => {
  const waiters = new Set<Waiter>()

  createEffect(bpm, (current) => {
    for (const waiter of waiters) {
      if (current === waiter.fromBpm) continue
      waiters.delete(waiter)
      waiter.resolve(current === waiter.toBpm)
    }
  })

  onCleanup(() => {
    for (const waiter of waiters) waiter.resolve(false)
    waiters.clear()
  })

  return (fromBpm: number, toBpm: number) => {
    const current = bpm()

    if (current !== fromBpm) return Promise.resolve(current === toBpm)

    return new Promise<boolean>((resolve) => waiters.add({ fromBpm, toBpm, resolve }))
  }
}
