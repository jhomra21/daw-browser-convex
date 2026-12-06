import type { AutomationPoint, ProjectLocator } from '@daw-browser/shared'
import { normalizeClipFades } from './clip-fades'
import type { Clip } from './types'

export type ClipTimebase = 'beats' | 'seconds'

export type LoopRange = {
  startSec: number
  endSec: number
}

export type RetempoClipPatch = Pick<Clip, 'startSec' | 'duration' | 'leftPadSec' | 'fades'>

export const secondsToBeats = (seconds: number, bpm: number) => Math.round(seconds * bpm / 60 * 1e9) / 1e9

// Seconds go through beats rounded to 1e-9, so a tempo change and its reverse come back to the same seconds.
export const retempoSeconds = (seconds: number, oldBpm: number, newBpm: number) => (
  oldBpm === newBpm
    ? seconds
    : secondsToBeats(seconds, oldBpm) * 60 / newBpm
)

export const clipTimebase = (clip: Pick<Clip, 'midi' | 'audioWarp'>): ClipTimebase => (
  clip.midi !== undefined || clip.audioWarp?.enabled === true ? 'beats' : 'seconds'
)

export const retempoClip = (
  clip: Pick<Clip, 'startSec' | 'duration' | 'leftPadSec' | 'audioWarp' | 'midi' | 'fades'>,
  oldBpm: number,
  newBpm: number,
): RetempoClipPatch => {
  const followsBeats = clipTimebase(clip) === 'beats'
  const warpedAudio = clip.midi === undefined && clip.audioWarp?.enabled === true

  const duration = followsBeats
    ? retempoSeconds(clip.duration, oldBpm, newBpm)
    : clip.duration

  const leftPadSec = clip.leftPadSec === undefined
    ? undefined
    : warpedAudio
      ? retempoSeconds(clip.leftPadSec, oldBpm, newBpm)
      : clip.leftPadSec

  const patch: RetempoClipPatch = {
    startSec: retempoSeconds(clip.startSec, oldBpm, newBpm),
    duration,
    leftPadSec,
  }

  if (clip.fades === undefined) return patch

  return { ...patch, fades: normalizeClipFades(clip.fades, duration) }
}

export const retempoLoopRange = (
  loop: LoopRange,
  oldBpm: number,
  newBpm: number,
): LoopRange => ({
  startSec: retempoSeconds(loop.startSec, oldBpm, newBpm),
  endSec: retempoSeconds(loop.endSec, oldBpm, newBpm),
})

export const retempoAutomationPoints = (
  points: readonly AutomationPoint[],
  oldBpm: number,
  newBpm: number,
): AutomationPoint[] => points.map((point) => ({ ...point, timeSec: retempoSeconds(point.timeSec, oldBpm, newBpm) }))

export const retempoLocators = (
  locators: readonly ProjectLocator[],
  oldBpm: number,
  newBpm: number,
): ProjectLocator[] => locators.map((locator) => ({ ...locator, timeSec: retempoSeconds(locator.timeSec, oldBpm, newBpm) }))
