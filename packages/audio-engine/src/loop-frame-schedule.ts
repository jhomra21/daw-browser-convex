export type LoopTransport = {
  loopEnabled: boolean
  loopStartSec: number
  loopEndSec: number
}

export type LoopFrames = {
  startFrame: number
  endFrame: number
  lengthFrames: number
}

export const loopFramesForTransport = (
  transport: LoopTransport,
  sampleRateHz: number,
): LoopFrames | undefined => {
  if (!transport.loopEnabled) return undefined
  const startFrame = Math.round(transport.loopStartSec * sampleRateHz)
  const endFrame = Math.round(transport.loopEndSec * sampleRateHz)

  if (!Number.isSafeInteger(startFrame) || !Number.isSafeInteger(endFrame)
    || startFrame < 0 || endFrame <= startFrame) return undefined

  return { startFrame, endFrame, lengthFrames: endFrame - startFrame }
}

// A schedule counts raw frames, which run on through a loop, so its timeline origin can sit at a raw frame other than its
// own. The offset translates arrangement frames to raw ones.
export const originOffsetFrames = (timeOrigin: { timelineSec: number; frame: number }, sampleRateHz: number) =>
  timeOrigin.frame - Math.round(timeOrigin.timelineSec * sampleRateHz)

// A project loop, already validated in arrangement frames, read in raw frames: its start can be negative.
export const rawLoopFrames = (
  transport: LoopTransport,
  sampleRateHz: number,
  offsetFrames: number,
): LoopFrames | undefined => {
  const loop = loopFramesForTransport(transport, sampleRateHz)

  return loop && { ...loop, startFrame: loop.startFrame + offsetFrames, endFrame: loop.endFrame + offsetFrames }
}

// A locate at/past the loop end starts a linear run, without changing the
// configured loop. Keep this decision fixed for that run, not each callback.
export const effectiveLoopForStart = <T extends LoopTransport>(
  configured: T,
  startFrame: number,
  sampleRateHz: number,
): Omit<T, 'loopEnabled'> & { loopEnabled: boolean } => {
  const loop = loopFramesForTransport(configured, sampleRateHz)

  return loop && startFrame < loop.endFrame
    ? configured
    : { ...configured, loopEnabled: false }
}

export const arrangementFrameForLoop = (
  frame: number,
  loop: LoopFrames | undefined,
) => {
  if (!loop || frame < loop.endFrame) return frame

  return loop.startFrame + ((frame - loop.startFrame) % loop.lengthFrames + loop.lengthFrames) % loop.lengthFrames
}

export type LoopScheduleSlice = {
  nativeStartFrame: number
  nativeEndFrame: number
  arrangementStartFrame: number
  arrangementEndFrame: number
  iteration: number
}

export const splitLoopScheduleRange = (
  startFrame: number,
  endFrame: number,
  loop: LoopFrames | undefined,
): readonly LoopScheduleSlice[] => {
  if (!loop) return [{
    nativeStartFrame: startFrame,
    nativeEndFrame: endFrame,
    arrangementStartFrame: startFrame,
    arrangementEndFrame: endFrame,
    iteration: 0,
  }]
  const slices: LoopScheduleSlice[] = []
  let cursor = startFrame

  while (cursor < endFrame) {
    const beforeLoop = cursor < loop.startFrame
    const arrangementStartFrame = beforeLoop ? cursor : arrangementFrameForLoop(cursor, loop)

    const boundary = beforeLoop
      ? loop.startFrame
      : cursor + loop.endFrame - arrangementStartFrame

    const nativeEndFrame = Math.min(endFrame, boundary)
    slices.push({
      nativeStartFrame: cursor,
      nativeEndFrame,
      arrangementStartFrame,
      arrangementEndFrame: arrangementStartFrame + nativeEndFrame - cursor,
      iteration: beforeLoop ? 0 : Math.floor((cursor - loop.startFrame) / loop.lengthFrames) + 1,
    })
    cursor = nativeEndFrame
  }

  return slices
}
