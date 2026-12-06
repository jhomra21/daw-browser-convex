export type ScheduledTrackWrite = {
  timer: number
  write: () => Promise<void>
  afterWrite?: () => void
  settle: () => void
}

export const createTimelineMixerWriteQueue = <TTrackId extends string>() => {
  const runningWrites = new Set<Promise<void>>()

  const runScheduledWrite = (
    timers: Map<TTrackId, ScheduledTrackWrite>,
    trackId: TTrackId,
    scheduled: ScheduledTrackWrite,
  ) => (
    scheduled.write()
      .then(() => {
        scheduled.afterWrite?.()
      })
      .finally(() => {
        const current = timers.get(trackId)

        if (current === scheduled) timers.delete(trackId)
        scheduled.settle()
      })
  )

  const trackScheduledWrite = (
    timers: Map<TTrackId, ScheduledTrackWrite>,
    trackId: TTrackId,
    scheduled: ScheduledTrackWrite,
  ) => {
    const promise = runScheduledWrite(timers, trackId, scheduled)
      .finally(() => {
        runningWrites.delete(promise)
      })

    runningWrites.add(promise)

    return promise
  }

  const scheduleTrackWrite = (
    timers: Map<TTrackId, ScheduledTrackWrite>,
    trackId: TTrackId,
    write: () => Promise<void>,
    afterWrite?: () => void,
  ): Promise<void> => {
    const previous = timers.get(trackId)

    if (previous) {
      clearTimeout(previous.timer)
      previous.settle()
    }

    let settle = () => {}
    const completion = new Promise<void>((resolve) => { settle = resolve })

    const timer = window.setTimeout(() => {
      const scheduled = timers.get(trackId)

      if (!scheduled) return
      timers.delete(trackId)
      void trackScheduledWrite(timers, trackId, scheduled).catch(() => undefined)
    }, 150)

    timers.set(trackId, { timer, write, afterWrite, settle })

    return completion
  }

  const clearScheduledWrite = (
    timers: Map<TTrackId, ScheduledTrackWrite>,
    trackId: TTrackId,
  ) => {
    const timer = timers.get(trackId)

    if (!timer) return
    clearTimeout(timer.timer)
    timers.delete(trackId)
    timer.settle()
  }

  const flushTimers = async (timers: Map<TTrackId, ScheduledTrackWrite>) => {
    const writes: Promise<void>[] = Array.from(runningWrites)

    for (const [trackId, scheduled] of timers) {
      clearTimeout(scheduled.timer)
      timers.delete(trackId)
      writes.push(trackScheduledWrite(timers, trackId, scheduled))
    }

    await Promise.all(writes)
  }

  return {
    clearScheduledWrite,
    flushTimers,
    scheduleTrackWrite,
  }
}
