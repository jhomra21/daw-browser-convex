import type { ExportFx } from '@daw-browser/audio-engine/export-mixdown'
import { isMixerAutomationParameter, type AutomationEnvelope } from '@daw-browser/shared'
import { trackFreezeClipKey, type TrackFreeze } from '@daw-browser/timeline-core/track-freeze'
import type { AudioWarp, Clip, ExternalSidechainRoute, Track } from '@daw-browser/timeline-core/types'
import { clipTimebase } from '@daw-browser/timeline-core/retempo'

const EPSILON_SEC = 1e-6

// Same range the stretch engine flags as lower quality (audio-stretch-cache.ts).
const QUALITY_RATIO_MIN = 0.75
const QUALITY_RATIO_MAX = 1.33

// A hard cut through audio steps the waveform. Ableton rounds such edges with a tiny fade; this is the shortest one that does.
const EDGE_FADE_SEC = 0.002

// A derived clip and what decides whether its edges get that fade: only an edge that cuts the file mid-sound, and is not
// the seam where another derived clip carries on from the same file position (the two halves of a split).
type DerivedClip = { clip: Clip; startsMidFile: boolean; endsMidFile: boolean; startKey?: string; endKey?: string }

const seamKey = (timeSec: number, fileSec: number) => `${Math.round(timeSec * 1e4)}|${Math.round(fileSec * 1e4)}`

const withEdgeFades = (derived: readonly DerivedClip[]): Clip[] => {
  const startKeys = new Set(derived.flatMap((entry) => entry.startKey === undefined ? [] : [entry.startKey]))
  const endKeys = new Set(derived.flatMap((entry) => entry.endKey === undefined ? [] : [entry.endKey]))

  return derived.map(({ clip, startsMidFile, endsMidFile, startKey, endKey }) => {
    const fadeIn = startsMidFile && (startKey === undefined || !endKeys.has(startKey))
    const fadeOut = endsMidFile && (endKey === undefined || !startKeys.has(endKey))

    return fadeIn || fadeOut
      ? { ...clip, fades: { fadeInSec: fadeIn ? EDGE_FADE_SEC : 0, fadeOutSec: fadeOut ? EDGE_FADE_SEC : 0, fadeInCurve: 0, fadeOutCurve: 0 } }
      : clip
  })
}

export const freezeTailClipId = (clipId: string) => `${clipId}:freeze-tail`

export const isFreezeTempoOutsideQuality = (freeze: Pick<TrackFreeze, 'renderedBpm'>, bpm: number) => {
  const ratio = bpm / freeze.renderedBpm

  return ratio < QUALITY_RATIO_MIN || ratio > QUALITY_RATIO_MAX
}

// Smallest value strictly greater than `value` in an ascending array.
const nextGreater = (ascending: readonly number[], value: number) => {
  let low = 0
  let high = ascending.length

  while (low < high) {
    const middle = (low + high) >> 1

    if (ascending[middle]! <= value) low = middle + 1
    else high = middle
  }

  return ascending[low]
}

// Rendered seconds per source second of the real clip: the render played it at the rendered tempo.
const renderedSecPerSourceSec = (clip: Clip, renderedBpm: number) => (
  clip.audioWarp?.enabled === true ? (clip.audioWarp.sourceBpm ?? renderedBpm) / renderedBpm : 1
)

/** File seconds between the clip's content zero and the first frame the clip plays. */
export const clipContentOffsetFileSec = (clip: Clip, renderedBpm: number) => (
  clip.midi !== undefined
    ? (clip.midiOffsetBeats ?? 0) * 60 / renderedBpm
    : (clip.bufferOffsetSec ?? 0) * renderedSecPerSourceSec(clip, renderedBpm)
)

/**
 * The clips a frozen track plays: one derived audio clip per real clip that has a window, plus a tail clip
 * after each clip that still reaches the end of its window body. Real clips keep their own timing, so every
 * edit on the real clip moves, trims or cuts what the frozen file plays.
 */
export const deriveFrozenTrackClips = (track: Track<unknown>, freeze: TrackFreeze, bpm: number): Clip[] => {
  const segments = new Map(freeze.segments.map((segment) => [segment.id, segment]))
  const windows = new Map(freeze.windows.map((window) => [window.id, window]))
  const windowIdByClipKey = new Map(Object.entries(freeze.clipWindowIds))
  const sortedStarts = track.clips.map((clip) => clip.startSec).sort((left, right) => left - right)
  const ratio = bpm / freeze.renderedBpm
  const audioWarp = { enabled: bpm !== freeze.renderedBpm, mode: 'stretch', sourceBpm: freeze.renderedBpm } satisfies AudioWarp

  const derived = track.clips.flatMap((clip): DerivedClip[] => {
    const window = windows.get(windowIdByClipKey.get(trackFreezeClipKey(clip)) ?? '')
    const segment = window ? segments.get(window.segmentId) : undefined

    if (!window || !segment) return []

    const isMidi = clip.midi !== undefined
    const leftPadSec = isMidi ? 0 : Math.max(0, clip.leftPadSec ?? 0)

    const contentOffsetFileSec = clipContentOffsetFileSec(clip, freeze.renderedBpm)
    const bufferOffsetSec = window.contentOriginFileSec + contentOffsetFileSec
    // Beat-based clip durations scale with tempo; unwarped audio durations stay in seconds and read a different file span.
    const reachesBodyEnd = bufferOffsetSec + (clip.duration - leftPadSec) * ratio >= window.bodyEndFileSec - EPSILON_SEC

    // Unwarped audio can end before the body at a slower tempo while it spans its whole window at the freeze tempo,
    // so the rendered tail still plays from the clip end, as it rings on live.
    const spansBodyAtFreezeTempo = clipTimebase(clip) === 'seconds'
      && bufferOffsetSec + clip.duration - leftPadSec >= window.bodyEndFileSec - EPSILON_SEC

    // A clip extended past the rendered body must not read into the tail region: the tail clip plays that.
    const bodyDuration = Math.min(
      clip.duration,
      leftPadSec + Math.max(0, window.bodyEndFileSec - bufferOffsetSec) / ratio,
    )

    if (bodyDuration <= EPSILON_SEC) return []

    const body: Clip = {
      id: clip.id,
      name: clip.name,
      color: clip.color,
      startSec: clip.startSec,
      duration: bodyDuration,
      bufferOffsetSec,
      sourceAssetKey: segment.assetKey,
      sourceDurationSec: segment.durationSec,
      sourceSampleRate: segment.sampleRate,
      sourceChannelCount: segment.channelCount,
      audioWarp,
    }

    if (clip.historyRef !== undefined) body.historyRef = clip.historyRef

    if (leftPadSec > 0) body.leftPadSec = leftPadSec

    const bodyEntry: DerivedClip = {
      clip: body,
      startsMidFile: leftPadSec === 0 && contentOffsetFileSec > EPSILON_SEC,
      endsMidFile: !reachesBodyEnd,
      startKey: seamKey(clip.startSec, bufferOffsetSec),
      endKey: seamKey(clip.startSec + bodyDuration, bufferOffsetSec + (bodyDuration - leftPadSec) * ratio),
    }

    if (!(reachesBodyEnd || spansBodyAtFreezeTempo) || window.tailEndFileSec - window.bodyEndFileSec <= EPSILON_SEC) return [bodyEntry]

    const tailStartSec = clip.startSec + bodyDuration
    const nextStartSec = nextGreater(sortedStarts, clip.startSec)
    const fullTailSec = (window.tailEndFileSec - window.bodyEndFileSec) / ratio
    const tailDuration = nextStartSec === undefined ? fullTailSec : Math.min(fullTailSec, nextStartSec - tailStartSec)

    if (tailDuration <= EPSILON_SEC) return [bodyEntry]

    const tail: Clip = {
      id: freezeTailClipId(clip.id),
      name: clip.name,
      color: clip.color,
      startSec: tailStartSec,
      duration: tailDuration,
      bufferOffsetSec: window.bodyEndFileSec,
      sourceAssetKey: segment.assetKey,
      sourceDurationSec: segment.durationSec,
      sourceSampleRate: segment.sampleRate,
      sourceChannelCount: segment.channelCount,
      audioWarp,
    }

    return [bodyEntry, { clip: tail, startsMidFile: !reachesBodyEnd, endsMidFile: tailDuration < fullTailSec - EPSILON_SEC }]
  })

  return withEdgeFades(derived)
}

// Runtime tracks carry decoded buffers and extra fields; a frozen track's derived clips carry no buffer, so the track type passes through.
type FreezeSubstitutionInput<Processor extends { targetId: string }, TTrack extends Track<unknown>> = {
  tracks: readonly TTrack[]
  fx: ExportFx
  automationEnvelopes: readonly AutomationEnvelope[]
  sidechainRoutes: readonly ExternalSidechainRoute[]
  processors: readonly Processor[]
  freezes: readonly TrackFreeze[]
  bpm: number
}

type FreezeSubstitution<Processor extends { targetId: string }, TTrack extends Track<unknown>> = Omit<FreezeSubstitutionInput<Processor, TTrack>, 'freezes' | 'bpm'>

/**
 * Replaces every frozen track by an audio track of derived clips. The mixer fields (volume, mute, solo,
 * sends, output, group) and volume automation stay live; devices, device automation, processors and
 * sidechain routes that target the track go away. Sidechain routes sourced from the track stay.
 */
export const applyTrackFreezes = <Processor extends { targetId: string }, TTrack extends Track<unknown>>(
  input: FreezeSubstitutionInput<Processor, TTrack>,
): FreezeSubstitution<Processor, TTrack> => {
  const freezeByTrackId = new Map(input.freezes.map((freeze) => [freeze.trackId, freeze]))
  const frozenIds = new Set(input.tracks.flatMap((track) => freezeByTrackId.has(track.id) ? [track.id] : []))

  if (frozenIds.size === 0) return input

  const tracks = input.tracks.map((track) => {
    const freeze = freezeByTrackId.get(track.id)

    return freeze
      ? { ...track, kind: 'audio' as const, clips: deriveFrozenTrackClips(track, freeze, input.bpm) }
      : track
  })

  const { trackFx } = input.fx

  return {
    tracks,
    fx: trackFx
      ? { ...input.fx, trackFx: Object.fromEntries(Object.entries(trackFx).filter(([trackId]) => !frozenIds.has(trackId))) }
      : input.fx,
    automationEnvelopes: input.automationEnvelopes.filter((envelope) => (
      envelope.target.kind !== 'track' || !frozenIds.has(envelope.target.trackId) || isMixerAutomationParameter(envelope.parameterId)
    )),
    sidechainRoutes: input.sidechainRoutes.filter((route) => !frozenIds.has(route.targetTrackId)),
    processors: input.processors.filter((processor) => !frozenIds.has(processor.targetId)),
  }
}
