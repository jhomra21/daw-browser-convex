import {
  clipFadesForFragment,
  transformClipFadesForDuration,
} from './clip-fades'
import { calculateAudioTimelineTrimOffsets } from './audio-timeline-trim'
import type { Clip } from './types'

type SplitClipInput = Pick<
  Clip,
  | 'startSec'
  | 'duration'
  | 'leftPadSec'
  | 'bufferOffsetSec'
  | 'midiOffsetBeats'
  | 'sourceDurationSec'
  | 'audioWarp'
  | 'fades'
  | 'midi'
> & {
  bufferDurationSec?: number
}

type SplitClipHalf = Pick<
  Clip,
  | 'startSec'
  | 'duration'
  | 'leftPadSec'
  | 'bufferOffsetSec'
  | 'midiOffsetBeats'
  | 'audioWarp'
  | 'fades'
  | 'midi'
>

export type ClipSplit = {
  left: SplitClipHalf
  right: SplitClipHalf
}

export const splitClip = (
  clip: SplitClipInput,
  atSec: number,
  bpm: number,
  rightFadeMode: 'fragment' | 'trim' = 'fragment',
): ClipSplit | null => {
  const endSec = clip.startSec + clip.duration

  if (atSec <= clip.startSec || atSec >= endSec) return null

  const leftDuration = atSec - clip.startSec
  const rightDuration = endSec - atSec
  const shiftSec = atSec - clip.startSec

  const audioTiming = clip.midi ? undefined : calculateAudioTimelineTrimOffsets({
    clip,
    bufferDurationSec: clip.bufferDurationSec
      ?? clip.sourceDurationSec
      ?? Math.max(0, (clip.bufferOffsetSec ?? 0) + Math.max(0, clip.duration - (clip.leftPadSec ?? 0))),
    timelineTrimSec: shiftSec,
    projectBpm: bpm,
  })

  const rightFades = clip.fades === undefined
    ? undefined
    : rightFadeMode === 'fragment'
      ? clipFadesForFragment(clip.fades, clip.duration, rightDuration, true, false)
      : transformClipFadesForDuration(clip.fades, clip.duration, rightDuration, shiftSec)

  return {
    left: {
      startSec: clip.startSec,
      duration: leftDuration,
      leftPadSec: clip.leftPadSec,
      bufferOffsetSec: clip.bufferOffsetSec,
      midiOffsetBeats: clip.midiOffsetBeats,
      audioWarp: clip.audioWarp,
      midi: clip.midi,
      fades: clip.fades === undefined
        ? undefined
        : clipFadesForFragment(clip.fades, clip.duration, leftDuration, false, true),
    },
    right: {
      startSec: atSec,
      duration: rightDuration,
      leftPadSec: audioTiming?.leftPadSec ?? clip.leftPadSec,
      bufferOffsetSec: audioTiming?.bufferOffsetSec ?? clip.bufferOffsetSec,
      midiOffsetBeats: clip.midi
        ? (clip.midiOffsetBeats ?? 0) + shiftSec * bpm / 60
        : clip.midiOffsetBeats == null
          ? undefined
          : clip.midiOffsetBeats + shiftSec * bpm / 60,
      audioWarp: audioTiming?.audioWarp,
      midi: clip.midi,
      fades: rightFades,
    },
  }
}
