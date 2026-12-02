type AuditionReleaseTimerScheduler = {
  schedule: (callback: () => void, delayMs: number) => number
  clear: (timer: number) => void
}

export function createAuditionReleaseTimerOwnership<Key = number>(scheduler: AuditionReleaseTimerScheduler) {
  const timers = new Map<Key, number>()

  const schedule = (pitch: Key, delayMs: number, release: () => void) => {
    const previous = timers.get(pitch)

    if (previous !== undefined) scheduler.clear(previous)

    const timer = scheduler.schedule(() => {
      if (timers.get(pitch) !== timer) return
      timers.delete(pitch)
      release()
    }, delayMs)

    timers.set(pitch, timer)
  }

  return {
    cancel: (pitch: Key) => {
      const timer = timers.get(pitch)

      if (timer === undefined) return
      scheduler.clear(timer)
      timers.delete(pitch)
    },
    clear: () => {
      for (const timer of timers.values()) scheduler.clear(timer)
      timers.clear()
    },
    has: (pitch: Key) => timers.has(pitch),
    schedule,
    size: () => timers.size,
  }
}
