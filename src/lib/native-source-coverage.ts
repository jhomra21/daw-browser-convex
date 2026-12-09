import { audioCoreResamplerMarginFrames } from '@daw-browser/audio-core-contract'

/** The asset frames a mapped source reads: its region, the frame past its last position, and the kernel's margin either side. */
export const nativeMappedSourceCoverage = (
  sourceStart: number,
  sourceFrameCount: number,
  totalFrames: number,
) => {
  if (
    !Number.isFinite(sourceStart)
    || sourceStart < 0
    || !Number.isSafeInteger(sourceFrameCount)
    || sourceFrameCount < 0
    || !Number.isSafeInteger(totalFrames)
    || totalFrames <= 0
  ) return undefined

  if (sourceFrameCount === 0) {
    if (sourceStart > totalFrames) return undefined

    return {
      startFrame: Math.min(totalFrames, Math.floor(sourceStart)),
      frameCount: 0,
    }
  }

  const lastSamplePosition = sourceStart + sourceFrameCount - 1

  if (
    !Number.isFinite(lastSamplePosition)
    || lastSamplePosition >= totalFrames
  ) return undefined
  const startFrame = Math.max(0, Math.floor(sourceStart) - audioCoreResamplerMarginFrames)
  const endFrame = Math.min(totalFrames, Math.floor(lastSamplePosition) + 2 + audioCoreResamplerMarginFrames)

  if (endFrame <= startFrame) return undefined

  return { startFrame, frameCount: endFrame - startFrame }
}
