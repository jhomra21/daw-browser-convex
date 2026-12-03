import type { AudioSourceKind } from './audio-source-rules'
import { resolveClipSampleUrl } from './audio-source-rules'
import type { AudioSourceMetadata } from './audio-source-metadata'
import { normalizeAudioWarp, type AudioWarpPayload } from './audio-warp'
import { normalizeClipColor } from './clip-color'
import type { SharedClipFadesInput, SharedTimelineClipCreatePayload } from './shared-timeline-operations'
import type { MidiClip } from './midi'

export type ClipTimingSnapshot = {
  leftPadSec?: number
  bufferOffsetSec?: number
  midiOffsetBeats?: number
}

export type ClipCreateSnapshot = {
  historyRef?: string
  startSec: number
  duration: number
  name?: string
  gain?: number
  fades?: SharedClipFadesInput
  sampleUrl?: string
  source?: AudioSourceMetadata
  sourceAssetKey?: string
  sourceKind?: AudioSourceKind
  midi?: MidiClip
  timing?: ClipTimingSnapshot
  audioWarp?: AudioWarpPayload
  color?: string
}

type BuildClipCreatePayloadInput<TTrackId extends string = string> = {
  projectId: string
  trackId: TTrackId
  clip: ClipCreateSnapshot
  // The clip a split, duplicate or paste copies. A frozen track plays the window of that clip; nothing stores the key on the clip.
  freezeSourceClipKey?: string
}

type CompleteAudioClipCreateSnapshot = ClipCreateSnapshot & {
  source: AudioSourceMetadata & {
    durationSec: number
    sampleRate: number
    channelCount: number
  }
  sourceAssetKey: string
  sourceKind: AudioSourceKind
}

export type ClipCreatePayload<TTrackId extends string = string> = Omit<SharedTimelineClipCreatePayload, 'trackId'> & {
  projectId: string
  trackId: TTrackId
}

const hasCompleteAudioClipMetadata = (clip: ClipCreateSnapshot): clip is CompleteAudioClipCreateSnapshot => (
  Boolean(
    clip.sourceAssetKey
    && clip.sourceKind
    && clip.source
    && clip.source.durationSec !== undefined
    && clip.source.sampleRate !== undefined
    && clip.source.channelCount !== undefined,
  )
)

const buildAudioClipMetadataPayloadFields = <TTrackId extends string>(
  input: BuildClipCreatePayloadInput<TTrackId>,
): Omit<SharedTimelineClipCreatePayload, 'trackId'> & { trackId: TTrackId } => {
  const { trackId, clip } = input

  if (!hasCompleteAudioClipMetadata(clip)) {
    throw new Error('Audio clips require complete source metadata')
  }

  return {
    trackId,
    startSec: clip.startSec,
    duration: clip.duration,
    name: clip.name,
    sampleUrl: resolveClipSampleUrl(clip),
    assetKey: clip.sourceAssetKey,
    sourceKind: clip.sourceKind,
    durationSec: clip.source.durationSec,
    sampleRate: clip.source.sampleRate,
    channelCount: clip.source.channelCount,
    clipKind: 'audio',
    leftPadSec: clip.timing?.leftPadSec,
    bufferOffsetSec: clip.timing?.bufferOffsetSec,
    audioWarp: normalizeAudioWarp(clip.audioWarp),
    gain: clip.gain,
    fades: clip.fades,
    midiOffsetBeats: clip.timing?.midiOffsetBeats,
    color: normalizeClipColor(clip.color),
  }
}

export function buildQueuedAudioClipCreatePayload<TTrackId extends string>(
  input: BuildClipCreatePayloadInput<TTrackId> & { operationId: string },
) {
  return {
    ...buildAudioClipMetadataPayloadFields(input),
    operationId: input.operationId,
  }
}

const buildAudioClipCreatePayloadFields = (
  input: BuildClipCreatePayloadInput,
): SharedTimelineClipCreatePayload => {
  const payload = buildAudioClipMetadataPayloadFields(input)

  if (!payload.sampleUrl) {
    throw new Error('Audio clips require complete source metadata')
  }

  return payload
}

export function buildClipCreatePayload<TTrackId extends string>(
  input: BuildClipCreatePayloadInput<TTrackId>,
): ClipCreatePayload<TTrackId> {
  const { projectId, trackId, clip } = input
  const freezeSource = input.freezeSourceClipKey === undefined ? {} : { freezeSourceClipKey: input.freezeSourceClipKey }

  if (!clip.midi) {
    return {
      projectId,
      ...buildAudioClipCreatePayloadFields(input),
      ...freezeSource,
      trackId,
    }
  }

  return {
    projectId,
    ...freezeSource,
    trackId,
    startSec: clip.startSec,
    duration: clip.duration,
    name: clip.name,
    clipKind: 'midi',
    midi: clip.midi,
    gain: clip.gain,
    fades: clip.fades,
    leftPadSec: clip.timing?.leftPadSec,
    bufferOffsetSec: clip.timing?.bufferOffsetSec,
    audioWarp: normalizeAudioWarp(clip.audioWarp),
    midiOffsetBeats: clip.timing?.midiOffsetBeats,
    color: normalizeClipColor(clip.color),
  }
}
