import { audioCoreContractVersion, type AudioAssetRef, type AudioCoreGraphSnapshot } from '../../audio-core-contract/src/index'
import { loopFramesForTransport } from './loop-frame-schedule'
import { projectPortableClipEvents, type UnplayableItem } from './portable-clip-projector'
import type { PortableFrameSchedule } from './portable-frame-scheduling'
import type { PreparedPortableSessionInput, PreparedPortableSource } from './portable-session-compiler'
import { isOptionalPlaybackRate, portableSourceCapacityReason, portableWasmMaxAssets, portableWasmMaxPendingEvents } from './portable-wasm-protocol'

export const sourceFrameRange = (schedule: PortableFrameSchedule, rangeEndSec: number) => ({
  startFrame: schedule.timeOrigin.frame,
  endFrame: schedule.timeOrigin.frame + Math.round((rangeEndSec - schedule.timeOrigin.timelineSec) * schedule.sampleRateHz),
})

export type PreparedPortableSources = {
  sources?: readonly PreparedPortableSource[]
  reasons: readonly string[]
  unplayable?: readonly UnplayableItem[]
}

// A source that cannot be placed leaves out its own clip and names it; the other sources still play.
export const prepareSources = (
  input: PreparedPortableSessionInput,
  assets: readonly AudioAssetRef[],
  graph: AudioCoreGraphSnapshot,
  droppedAssetIds: ReadonlySet<string>,
): PreparedPortableSources => {
  if (!Number.isSafeInteger(input.sourceFirstSequence) || input.sourceFirstSequence <= 0) {
    return { reasons: ['Portable source event sequence namespace is invalid.'] }
  }

  if (!Number.isFinite(input.sourceRangeEndSec) || input.sourceRangeEndSec <= input.schedule.timeOrigin.timelineSec) {
    return { reasons: ['Portable source scheduling range is invalid.'] }
  }

  // The schedule counts raw frames, which run on through a loop, so its origin can sit at a raw frame other than its own
  // timeline frame. Its loop is in raw frames; clips are projected in arrangement frames, against the loop read there. The
  // raw bounds round to frames first, as the note schedule rounds them, so both schedules share one loop period.
  const originOffsetFrames = input.schedule.timeOrigin.frame - Math.round(input.schedule.timeOrigin.timelineSec * input.sampleRateHz)
  const rawLoop = input.loop && loopFramesForTransport(input.loop, input.sampleRateHz)

  const arrangementLoop = input.loop && rawLoop ? {
    ...input.loop,
    loopStartSec: (rawLoop.startFrame - originOffsetFrames) / input.sampleRateHz,
    loopEndSec: (rawLoop.endFrame - originOffsetFrames) / input.sampleRateHz,
  } : input.loop

  const projection = projectPortableClipEvents({
    tracks: input.tracks,
    assets: new Map<string, AudioAssetRef>(
      input.assetRegistry.assets.map((asset) => [asset.projectAssetId, {
        version: audioCoreContractVersion,
        assetId: asset.portableAssetId,
        frameCount: asset.decoded.frameCount,
        sampleRateHz: asset.decoded.sampleRateHz,
        channelCount: asset.decoded.channelCount,
      }]),
    ),
    preparedStretchAssets: input.preparedStretchAssets,
    projectGeneration: input.assetRegistry.projectGeneration,
    bpm: input.bpm,
    sampleRateHz: input.sampleRateHz,
    rangeStartSec: input.sourceRangeStartSec ?? input.schedule.timeOrigin.timelineSec,
    rangeEndSec: input.sourceRangeEndSec,
    epoch: input.schedule.transportEpoch,
    firstSequence: input.sourceFirstSequence,
    includeStableIdentity: true,
    allowInstruments: true,
    loop: arrangementLoop,
    emitStartFrame: input.sourceEmitFromFrame === undefined ? undefined : { start: input.sourceEmitFromFrame - originOffsetFrames, end: Infinity },
    degradeBadClips: true,
    labelSources: true,
  })

  if (!projection.supported) return { reasons: [...projection.reasons] }
  const frameRange = sourceFrameRange(input.schedule, input.sourceRangeEndSec)

  if (!Number.isSafeInteger(frameRange.endFrame) || frameRange.endFrame <= frameRange.startFrame) {
    return { reasons: ['Portable source scheduling range resolves to invalid frames.'] }
  }

  const assetById = new Map(assets.map((asset) => [asset.assetId, asset]))
  const identities = new Set<string>()

  // Only positions on the transport move to raw frames; the PCM cursor (sourceOffsetFrame and its fraction) is the asset's.
  const ordered = projection.events.map((event) => ({
    ...event,
    startFrame: event.startFrame + originOffsetFrames,
    stopFrame: event.stopFrame + originOffsetFrames,
    fadeInStartFrame: event.fadeInStartFrame + originOffsetFrames,
    fadeInEndFrame: event.fadeInEndFrame + originOffsetFrames,
    fadeOutStartFrame: event.fadeOutStartFrame + originOffsetFrames,
    fadeOutEndFrame: event.fadeOutEndFrame + originOffsetFrames,
  })).sort((left, right) => (
    // Source ordering is canonical: timeline start frame, then the
    // project-domain track/clip identity. Source sequences are assigned only
    // after this ordering and never share the frame-schedule namespace.
    left.startFrame - right.startFrame
    || (left.sourceIdentity ?? '').localeCompare(right.sourceIdentity ?? '')
  ))

  if (ordered.length > 0
    && !Number.isSafeInteger(input.sourceFirstSequence + ordered.length - 1)) {
    return { reasons: ['Portable source event sequence namespace exceeds its safe integer range.'] }
  }

  const reasons: string[] = []
  const sources: PreparedPortableSource[] = []
  const unplayable = [...projection.unplayable ?? []]

  for (let index = 0; index < ordered.length; index += 1) {
    const event = ordered[index]

    if (!event) continue
    const identity = event.sourceIdentity

    if (!identity) {
      reasons.push('Portable source event is missing its stable identity.')
      continue
    }

    // The same clip twice in the project plays once.
    if (identities.has(identity)) continue

    identities.add(identity)
    const leaveOut = (reason: string) => unplayable.push({ id: event.clipId ?? identity, reason })
    const asset = assetById.get(event.assetId)

    if (!asset) {
      leaveOut(droppedAssetIds.has(event.assetId)
        ? `the audio engine holds ${portableWasmMaxAssets} audio files at once and this one did not fit.`
        : 'its audio file was not given to the audio engine.')
      continue
    }

    const sourceNode = graph.nodes.find((node) => node.id === event.sourceNodeId)

    if (!sourceNode || sourceNode.kind !== 'source') {
      leaveOut(`its track "${event.sourceNodeId}" is not in the mixer.`)
      continue
    }

    if (event.epoch !== input.schedule.transportEpoch
      || event.startFrame < frameRange.startFrame
      || event.stopFrame <= event.startFrame
      || event.stopFrame > frameRange.endFrame
      || event.sourceOffsetFrame < 0
      || event.sourceOffsetFraction !== undefined && (
        !Number.isFinite(event.sourceOffsetFraction)
        || event.sourceOffsetFraction < 0
        || event.sourceOffsetFraction >= 1
      )
      || event.sourceFrameCount <= 0
      || !isOptionalPlaybackRate(event.playbackRate)
      || event.sourceOffsetFrame + event.sourceFrameCount > asset.frameCount
      || event.fadeInStartFrame > event.fadeInEndFrame
      || event.fadeOutStartFrame > event.fadeOutEndFrame
      || !Number.isSafeInteger(event.fadeInStartFrame)
      || !Number.isSafeInteger(event.fadeInEndFrame)
      || !Number.isSafeInteger(event.fadeOutStartFrame)
      || !Number.isSafeInteger(event.fadeOutEndFrame)) {
      leaveOut('its place in the schedule does not fit its audio file.')
      continue
    }

    sources.push({
      ...event,
      sourceIdentity: identity,
      sequence: input.sourceFirstSequence + index,
    })
  }

  if (sources.length > portableWasmMaxPendingEvents) {
    reasons.push(portableSourceCapacityReason)
  }

  return reasons.length > 0 ? { reasons } : { sources, reasons: [], unplayable }
}
