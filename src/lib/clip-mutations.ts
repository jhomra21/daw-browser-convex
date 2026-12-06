import { normalizeClipTimingPatch } from '@daw-browser/shared'
import { toCloudClipId } from '~/lib/cloud-id-args'
import type { convexApi, convexClient } from '~/lib/convex'
import type { AudioWarp } from '@daw-browser/timeline-core/types'
import type { ClipFades } from '@daw-browser/timeline-core/clip-fades'

type ConvexClientType = typeof convexClient

type ConvexApiType = typeof convexApi

type PersistClipTimingInput = {
  clipId: string
  startSec: number
  duration: number
  basisTempoBpm?: number
  leftPadSec?: number
  bufferOffsetSec?: number
  midiOffsetBeats?: number
  fades?: ClipFades
}

type PersistClipTimingAndAudioWarpInput = PersistClipTimingInput & {
  audioWarp?: AudioWarp
}

export async function persistClipTiming(
  convexClient: ConvexClientType,
  convexApi: ConvexApiType,
  input: PersistClipTimingInput,
) {
  const timing = normalizeClipTimingPatch(input)

  const result = await convexClient.mutation(convexApi.clips.setTiming, {
    clipId: toCloudClipId(input.clipId),
    startSec: timing.startSec,
    duration: timing.duration,
    basisTempoBpm: input.basisTempoBpm,
    leftPadSec: timing.leftPadSec,
    bufferOffsetSec: timing.bufferOffsetSec,
    midiOffsetBeats: timing.midiOffsetBeats,
    fades: input.fades,
  })

  return result?.status === 'applied'
}

export async function persistClipAudioWarp(
  convexClient: ConvexClientType,
  convexApi: ConvexApiType,
  input: { clipId: string; audioWarp: AudioWarp },
) {
  const result = await convexClient.mutation(convexApi.clips.setAudioWarp, {
    clipId: toCloudClipId(input.clipId),
    audioWarp: input.audioWarp,
  })

  return result?.status === 'applied'
}

export async function persistClipTimingAndAudioWarp(
  convexClient: ConvexClientType,
  convexApi: ConvexApiType,
  input: PersistClipTimingAndAudioWarpInput,
) {
  const timing = normalizeClipTimingPatch(input)

  const result = await convexClient.mutation(convexApi.clips.setTimingAndAudioWarp, {
    clipId: toCloudClipId(input.clipId),
    startSec: timing.startSec,
    duration: timing.duration,
    basisTempoBpm: input.basisTempoBpm,
    leftPadSec: timing.leftPadSec,
    bufferOffsetSec: timing.bufferOffsetSec,
    midiOffsetBeats: timing.midiOffsetBeats,
    audioWarp: input.audioWarp,
    fades: input.fades,
  })

  return result?.status === 'applied'
}
