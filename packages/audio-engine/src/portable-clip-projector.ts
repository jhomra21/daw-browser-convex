import { normalizeClipGain } from '@daw-browser/shared'
import type { AudioAssetRef, AudioCoreSampleSourceEventDto } from '../../audio-core-contract/src/index'
import { audioCoreContractVersion } from '../../audio-core-contract/src/index'
import { getAudioClipTimeMap } from '@daw-browser/timeline-core/audio-clip-time-map'
import { normalizeClipFades } from '@daw-browser/timeline-core/clip-fades'
import type { Clip, Track } from '@daw-browser/timeline-core/types'
import {
  validatePortablePreparedStretchAsset,
  type PortablePreparedStretchAsset,
  type PortableStretchDiagnostic,
} from './portable-stretch-preparation'
import {
  validatePreparedStretchProjectionMetadata,
  type PreparedStretchProjectionMetadata,
} from './prepared-stretch-artifact'
import type { PortablePagedStretchAsset } from './portable-stretch-paging'
import { loopFramesForTransport, splitLoopScheduleRange, type LoopTransport } from './loop-frame-schedule'

const isPortablePreparedStretchAsset = (
  value: PortablePreparedStretchAsset | PortablePagedStretchAsset | PreparedStretchProjectionMetadata,
): value is PortablePreparedStretchAsset => 'pcm' in value

export type PortableClipProject = {
  tracks: readonly Track[]
  assets: ReadonlyMap<string, AudioAssetRef>
  preparedStretchAssets?: ReadonlyMap<string, PortablePreparedStretchAsset | PortablePagedStretchAsset | PreparedStretchProjectionMetadata>
  projectGeneration?: number
  warpContext?: 'realtime' | 'offline'
  assetRatePolicy?: 'match-session' | 'asset-rate'
  bpm: number
  sampleRateHz: number
  rangeStartSec: number
  rangeEndSec?: number
  emitStartFrame?: { start: number; end: number }
  epoch: number
  firstSequence: number
  allowInstruments?: boolean
  includeStableIdentity?: boolean
  loop?: LoopTransport
  // Live playback leaves a clip it cannot play out and names it; export needs every clip and keeps failing instead.
  degradeBadClips?: true
  // Each source event carries the id of its clip, so a later stage can name the clip a source belongs to.
  labelSources?: true
}

/** Something the engine leaves out while the rest of the project plays: a clip or a device, by id, with why. */
export type UnplayableItem = { id: string; reason: string }

// The first reason given for an id stands: the stage that found it knows more than a later "not registered".
export const unplayableOf = (...lists: readonly (readonly UnplayableItem[] | undefined)[]) => {
  const byId = new Map<string, UnplayableItem>()

  for (const item of lists.flatMap((list) => list ?? [])) if (!byId.has(item.id)) byId.set(item.id, item)

  return [...byId.values()]
}

export type PortableProjectedSourceEvent = AudioCoreSampleSourceEventDto & {
  sourceIdentity?: string
  clipId?: string
}

export type PortableClipProjection =
  | { supported: true; events: readonly PortableProjectedSourceEvent[]; unplayable?: readonly UnplayableItem[] }
  | {
    supported: false
    reasons: readonly string[]
    diagnostics: readonly PortableStretchDiagnostic[]
  }

const frameAt = (seconds: number, sampleRateHz: number) => Math.round(seconds * sampleRateHz)

// The core stores the offset fraction as a float32 and refuses 1, so a position that rounds up to it is the next frame.
const sourceCursorAt = (position: number) => {
  const frame = Math.floor(position)
  const fraction = Math.fround(position - frame)

  return fraction >= 1 ? { frame: frame + 1, fraction: 0 } : { frame, fraction }
}

const finitePositiveInteger = (value: number) => Number.isSafeInteger(value) && value > 0

const unsupported = (
  reasons: string[],
  diagnostics: readonly PortableStretchDiagnostic[] = [],
): PortableClipProjection => ({
  supported: false,
  reasons,
  diagnostics,
})

const stretchDiagnostic = (
  clipId: string,
  code: PortableStretchDiagnostic['code'],
  message: string,
): PortableStretchDiagnostic => ({ code, clipId, message })

const projectClip = (
  clip: Clip,
  input: PortableClipProject,
  sequence: number,
  sourceNodeId: string,
): {
  event: PortableProjectedSourceEvent
} | {
  skipped: true
} | {
  reason: string
  diagnostic?: PortableStretchDiagnostic
} => {
  if (clip.midi) return { reason: `${clip.id}: MIDI clips are not supported.` }

  const preparedStretch = clip.audioWarp?.enabled === true && clip.audioWarp.mode === 'stretch'
    ? input.preparedStretchAssets?.get(clip.id)
    : undefined

  if (clip.audioWarp?.enabled === true && clip.audioWarp.mode !== 'stretch') {
    const message = input.warpContext === 'offline'
      ? `${clip.id}: ${clip.audioWarp.mode} warp is not supported by portable export.`
      : `${clip.id}: realtime ${clip.audioWarp.mode} warp is not supported by the portable core.`

    return {
      reason: message,
      diagnostic: stretchDiagnostic(clip.id, 'warp-mode-unsupported', message),
    }
  }

  if (clip.audioWarp?.enabled === true && !preparedStretch) {
    const realtime = input.warpContext !== 'offline'

    const message = realtime
      ? `${clip.id}: realtime Stretch warp is not supported by the portable core.`
      : `${clip.id}: portable export requires a pre-rendered Stretch asset.`

    return {
      reason: message,
      diagnostic: stretchDiagnostic(
        clip.id,
        realtime ? 'stretch-realtime-unsupported' : 'stretch-prepared-asset-required',
        message,
      ),
    }
  }

  if (!clip.sourceAssetKey && !preparedStretch) {
    return { reason: `${clip.id}: no decoded source asset is available.` }
  }

  if (preparedStretch) {
    const invalid = isPortablePreparedStretchAsset(preparedStretch)
      ? validatePortablePreparedStretchAsset(preparedStretch)
      : (() => {
        const message = validatePreparedStretchProjectionMetadata(preparedStretch)

        return message ? stretchDiagnostic(clip.id, 'stretch-metadata-mismatch', message) : undefined
      })()

    if (invalid) return { reason: invalid.message, diagnostic: invalid }
  }

  if (preparedStretch
    && input.projectGeneration !== undefined
    && preparedStretch.projectGeneration !== input.projectGeneration) {
    const message = `${clip.id}: pre-rendered Stretch asset belongs to a stale project generation.`

    return {
      reason: message,
      diagnostic: stretchDiagnostic(clip.id, 'stretch-asset-stale-generation', message),
    }
  }

  if (preparedStretch
    && (input.assetRatePolicy ?? 'match-session') === 'match-session'
    && preparedStretch.asset.sampleRateHz !== input.sampleRateHz) {
    const message = `${clip.id}: pre-rendered Stretch audio must match the portable session sample rate.`

    return {
      reason: message,
      diagnostic: stretchDiagnostic(clip.id, 'stretch-invalid-sample-rate', message),
    }
  }

  const asset = preparedStretch?.asset ?? (
    clip.sourceAssetKey ? input.assets.get(clip.sourceAssetKey) : undefined
  )

  if (!asset) return { reason: `${clip.id}: source asset is not registered.` }

  if (asset.channelCount > 2) return { reason: `${clip.id}: only mono and stereo assets are supported.` }
  const fades = normalizeClipFades(clip.fades, clip.duration)

  const map = getAudioClipTimeMap({
    clip,
    bufferDurationSec: preparedStretch?.sourceDurationSec ?? asset.frameCount / asset.sampleRateHz,
    projectBpm: input.bpm,
    rangeStartSec: input.rangeStartSec,
    rangeEndSec: input.rangeEndSec,
  })

  if (!map) return { skipped: true }

  if (map.mode !== 'raw' && !preparedStretch) return { reason: `${clip.id}: non-raw playback is not supported.` }

  const sourceOffsetSec = preparedStretch === undefined
    ? map.sourceStartSec
    : map.timelineStartSec - preparedStretch.timelineStartSec + preparedStretch.sourceStartSec

  if (preparedStretch) {
    const preparedEndSec = preparedStretch.timelineStartSec + preparedStretch.timelineDurationSec

    if (sourceOffsetSec < -0.5 / asset.sampleRateHz
      || map.timelineEndSec > preparedEndSec + 0.5 / asset.sampleRateHz) {
      const message = `${clip.id}: pre-rendered Stretch timing does not cover the requested schedule.`

      return {
        reason: message,
        diagnostic: stretchDiagnostic(clip.id, 'stretch-metadata-mismatch', message),
      }
    }
  }

  const { frame: sourceOffsetFrame, fraction: sourceOffsetFraction } = sourceCursorAt(Math.max(0, sourceOffsetSec * asset.sampleRateHz))

  const sourceFrameCount = Math.min(
    asset.frameCount - sourceOffsetFrame,
    Math.max(0, Math.ceil(
      (preparedStretch ? map.timelineDurationSec : map.sourceDurationSec) * asset.sampleRateHz,
    )),
  )

  const startFrame = frameAt(map.timelineStartSec, input.sampleRateHz)
  const stopFrame = frameAt(map.timelineEndSec, input.sampleRateHz)

  // A clip that reaches the window by less than a frame has nothing to play there.
  if (sourceFrameCount < 1 || stopFrame <= startFrame) return { skipped: true }

  return {
    event: {
      version: audioCoreContractVersion,
      epoch: input.epoch,
      sequence,
      sourceNodeId,
      sourceIdentity: input.includeStableIdentity ? stableSourceIdentity(sourceNodeId, clip.id) : undefined,
      clipId: input.labelSources ? clip.id : undefined,
      assetId: asset.assetId,
      startFrame,
      stopFrame,
      sourceOffsetFrame,
      sourceOffsetFraction: sourceOffsetFraction === 0 ? undefined : sourceOffsetFraction,
      sourceFrameCount,
      gain: normalizeClipGain(clip.gain ?? 1),
      fadeInStartFrame: frameAt(clip.startSec + fades.fadeInStartSec, input.sampleRateHz),
      fadeInEndFrame: frameAt(clip.startSec + fades.fadeInSec, input.sampleRateHz),
      fadeOutStartFrame: frameAt(clip.startSec + clip.duration - fades.fadeOutSec, input.sampleRateHz),
      fadeOutEndFrame: frameAt(clip.startSec + clip.duration - fades.fadeOutEndSec, input.sampleRateHz),
      fadeInCurve: fades.fadeInCurve === 0 ? undefined : fades.fadeInCurve,
      fadeInCurvePosition: fades.fadeInCurve === 0 ? undefined : fades.fadeInCurvePosition,
      fadeOutCurve: fades.fadeOutCurve === 0 ? undefined : fades.fadeOutCurve,
      fadeOutCurvePosition: fades.fadeOutCurve === 0 ? undefined : fades.fadeOutCurvePosition,
    },
  }
}

const stableSourceIdentity = (trackId: string, clipId: string) =>
  `source:${trackId.length}:${trackId}:${clipId.length}:${clipId}`

// An event that began before the range stays in it from the range start, reading on from where its source cursor then is:
// the renderer advances it by the asset's rate over the session's per output frame.
const emitterFor = (input: PortableClipProject) => {
  const range = input.emitStartFrame

  if (!range) return <T extends AudioCoreSampleSourceEventDto>(event: T): T | undefined => event
  const preparedAssets = [...(input.preparedStretchAssets?.values() ?? [])].map((prepared) => prepared.asset)
  const assetById = new Map([...input.assets.values(), ...preparedAssets].map((asset) => [asset.assetId, asset]))

  return <T extends AudioCoreSampleSourceEventDto>(event: T): T | undefined => {
    if (event.startFrame >= range.start && event.startFrame < range.end) return event

    if (event.startFrame >= range.start || event.stopFrame <= range.start) return undefined
    const asset = assetById.get(event.assetId)
    const rate = (asset?.sampleRateHz ?? input.sampleRateHz) / input.sampleRateHz
    const elapsedFrames = range.start - event.startFrame
    const sourceOffsetDelta = Math.min(event.sourceFrameCount, Math.max(0, elapsedFrames * rate))
    const sourcePosition = event.sourceOffsetFrame + (event.sourceOffsetFraction ?? 0) + sourceOffsetDelta
    const { frame: sourceOffsetFrame, fraction: sourceOffsetFraction } = sourceCursorAt(sourcePosition)
    const sourceEndPosition = event.sourceOffsetFrame + (event.sourceOffsetFraction ?? 0) + event.sourceFrameCount
    // The rounded count of a mixed-rate event can end a frame past the asset once its cursor has a fraction.
    const sourceFrameCount = Math.min(Math.ceil(sourceEndPosition - sourceOffsetFrame - sourceOffsetFraction), (asset?.frameCount ?? Infinity) - sourceOffsetFrame)

    return sourceFrameCount > 0 ? { ...event, startFrame: range.start, sourceOffsetFrame, sourceOffsetFraction, sourceFrameCount } : undefined
  }
}

export const projectPortableClipEvents = (input: PortableClipProject): PortableClipProjection => {
  if (!finitePositiveInteger(input.sampleRateHz)) return unsupported(['The portable sample rate is invalid.'])

  if (!finitePositiveInteger(input.epoch) || !finitePositiveInteger(input.firstSequence)) return unsupported(['The portable transport epoch or event sequence is invalid.'])

  if (!Number.isFinite(input.bpm) || input.bpm <= 0) return unsupported(['The project tempo is invalid.'])

  if (!Number.isFinite(input.rangeStartSec) || (input.rangeEndSec !== undefined && (!Number.isFinite(input.rangeEndSec) || input.rangeEndSec <= input.rangeStartSec))) {
    return unsupported(['The portable scheduling range is invalid.'])
  }

  const emit = emitterFor(input)

  const loop = loopFramesForTransport(input.loop ?? {
    loopEnabled: false,
    loopStartSec: 0,
    loopEndSec: 0,
  }, input.sampleRateHz)

  if (loop && input.rangeEndSec !== undefined) {
    const startFrame = frameAt(input.rangeStartSec, input.sampleRateHz)
    const endFrame = frameAt(input.rangeEndSec, input.sampleRateHz)
    const events: PortableProjectedSourceEvent[] = []
    const diagnostics: PortableStretchDiagnostic[] = []
    const reasons: string[] = []
    // A clip that cannot play fails in every slice with one reason.
    const unplayable = new Map<string, UnplayableItem>()

    for (const slice of splitLoopScheduleRange(startFrame, endFrame, loop)) {
      const arrangementStartSec = slice.arrangementStartFrame / input.sampleRateHz
      const arrangementEndSec = slice.arrangementEndFrame / input.sampleRateHz

      const projection = projectPortableClipEvents({
        ...input,
        loop: undefined,
        emitStartFrame: undefined,
        rangeStartSec: arrangementStartSec,
        rangeEndSec: arrangementEndSec,
      })

      if (!projection.supported) {
        reasons.push(...projection.reasons)
        diagnostics.push(...projection.diagnostics)
        continue
      }

      for (const item of projection.unplayable ?? []) unplayable.set(item.id, item)

      for (const event of projection.events) {
        const shift = slice.nativeStartFrame - slice.arrangementStartFrame

        const shifted = emit({
          ...event,
          startFrame: event.startFrame + shift,
          stopFrame: event.stopFrame + shift,
          fadeInStartFrame: event.fadeInStartFrame + shift,
          fadeInEndFrame: event.fadeInEndFrame + shift,
          fadeOutStartFrame: event.fadeOutStartFrame + shift,
          fadeOutEndFrame: event.fadeOutEndFrame + shift,
          sourceIdentity: `${event.sourceIdentity ?? stableSourceIdentity(event.sourceNodeId, event.assetId)}:loop:${slice.iteration}`,
        })

        if (shifted) events.push(shifted)
      }
    }

    return reasons.length === 0
      ? {
        supported: true,
        events: events.map((event, index) => ({
          ...event,
          sequence: input.firstSequence + index,
        })),
        ...(unplayable.size > 0 && { unplayable: [...unplayable.values()] }),
      }
      : unsupported(reasons, diagnostics)
  }

  const reasons: string[] = []
  const diagnostics: PortableStretchDiagnostic[] = []
  const events: AudioCoreSampleSourceEventDto[] = []
  const unplayable: UnplayableItem[] = []
  let sequence = input.firstSequence

  for (const track of input.tracks) {
    if (track.kind === 'instrument') {
      if (!input.allowInstruments) reasons.push(`${track.id}: instrument tracks are not supported.`)
      continue
    }

    for (const clip of track.clips) {
      const result = projectClip(clip, input, sequence, track.id)

      if ('reason' in result && input.degradeBadClips) {
        // Every reason starts with the clip's id; the item carries the id beside the rest.
        unplayable.push({ id: clip.id, reason: result.reason.replace(`${clip.id}: `, '') })
      } else if ('reason' in result) {
        reasons.push(result.reason)

        if (result.diagnostic) diagnostics.push(result.diagnostic)
      } else if ('skipped' in result) {
        continue
      } else {
        const emitted = emit(result.event)

        if (emitted) {
          events.push(emitted)
          sequence += 1
        }
      }
    }
  }

  return reasons.length === 0
    ? { supported: true, events, ...(unplayable.length > 0 && { unplayable }) }
    : unsupported(reasons, diagnostics)
}
