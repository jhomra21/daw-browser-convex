// The one requestAnimationFrame loop of the page's painters. Painters (device meters, gain-reduction bars, pad flashes) write a
// transform or an opacity per frame, so they share one frame request, and the loop asks for none while nothing listens.
// The listener set and the handle are module state shared by every subscriber; subscribeFrame is the only way in.
type FrameListener = (nowMs: number) => void

const listeners = new Set<FrameListener>()
let handle: number | undefined

const tick = (nowMs: number) => {
  handle = undefined

  for (const listener of listeners) listener(nowMs)

  if (listeners.size > 0 && handle === undefined) handle = requestAnimationFrame(tick)
}

export const subscribeFrame = (listener: FrameListener) => {
  listeners.add(listener)

  if (handle === undefined) handle = requestAnimationFrame(tick)

  return () => {
    listeners.delete(listener)

    if (listeners.size === 0 && handle !== undefined) {
      cancelAnimationFrame(handle)
      handle = undefined
    }
  }
}
