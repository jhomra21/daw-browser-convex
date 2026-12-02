type KeyedTimerScheduler = {
  schedule: (callback: () => void, delayMs: number) => number
  clear: (timer: number) => void
}

export function createKeyedTimers<Key = number>(scheduler: KeyedTimerScheduler) {
  const timers = new Map<Key, number>()

  const schedule = (key: Key, delayMs: number, callback: () => void) => {
    const previous = timers.get(key)

    if (previous !== undefined) scheduler.clear(previous)

    const timer = scheduler.schedule(() => {
      if (timers.get(key) !== timer) return
      timers.delete(key)
      callback()
    }, delayMs)

    timers.set(key, timer)
  }

  return {
    cancel: (key: Key) => {
      const timer = timers.get(key)

      if (timer === undefined) return
      scheduler.clear(timer)
      timers.delete(key)
    },
    clear: () => {
      for (const timer of timers.values()) scheduler.clear(timer)
      timers.clear()
    },
    has: (key: Key) => timers.has(key),
    schedule,
    size: () => timers.size,
  }
}
