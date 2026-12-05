import type { ExportRange } from '@daw-browser/audio-engine/export-range'
import { getExportRangeBounds } from '@daw-browser/audio-engine/export-range'
import {
  compilePortableExportSnapshot,
  type PortableExportSnapshot,
} from '@daw-browser/audio-engine/portable-export-snapshot'
import type { PortablePreparedStretchAsset } from '@daw-browser/audio-engine/portable-stretch-preparation'
import type { NativePreparedStretchAsset } from '@daw-browser/audio-engine/native-stretch-preparation'
import {
  mapNativeSessionAssets,
  serializeNativeGraph,
  serializeNativeInstrumentStates,
  serializeNativeScheduleWindow,
  type NativeInstrumentEvent,
  type NativeOfflineMappedAsset,
  type NativeHostPcmAsset,
  type NativeOfflineRenderPlan,
  type NativeVstAutomationSegment,
} from '@daw-browser/audio-engine/native-host-wire'
import { compileExportSchedule } from '~/lib/export/export-note-events'
import {
  nativeProcessorAutomationEventsForSchedule,
  nativeProcessorAutomationEventsWithRampEnds,
  sliceNativeProcessorAutomationEvents,
} from '~/lib/desktop/native-processor-automation'
import type { RuntimeTrack } from '~/lib/timeline-runtime-types'
import type { ExportFx } from '@daw-browser/audio-engine/export-mixdown'
import type { ExternalSidechainRoute } from '@daw-browser/timeline-core/types'
import { nativeExternalAttachmentPlanSchema, type NativeExternalAttachmentPlan } from '@daw-browser/plugin-host-protocol'
import type { AutomationEnvelope } from '@daw-browser/shared'
import {
  nativeAudioHostMaximumAssetChannels,
  nativeAudioHostMaximumAssetFramesForChannels,
  nativeAudioHostMaximumInstalledAssets,
  nativeAudioHostMaximumMappedAssetRanges,
  nativeAudioHostMaximumInstrumentEvents,
  nativeAudioHostMaximumScheduleAutomationSegments,
  nativeAudioHostMaximumScheduleRecords,
  nativeAudioHostMaximumSourceEvents,
} from '@daw-browser/desktop-protocol/native-audio-host'
import { projectNativeVstAutomationSegments } from '~/lib/native-vst-automation'
import { chunkNativePcmProjection } from '@daw-browser/audio-engine/native-pcm-chunking'
import { nativeMappedSourceCoverage } from '~/lib/native-source-coverage'

export const nativeExternalLatencyFrames = (
  attachments: NativeExternalAttachmentPlan | undefined,
) => {
  const latencyByNode = new Map<string, number>()

  for (const attachment of attachments?.attachments ?? []) {
    if (attachment.bypassed) continue
    const latency = attachment.declaredLatencyFrames + attachment.workerTransport.maximumFrames
    const previous = latencyByNode.get(attachment.graphNodeId) ?? 0

    if (!Number.isSafeInteger(previous + latency)) {
      throw new Error(`Native VST3 latency exceeds the supported graph range for "${attachment.graphNodeId}".`)
    }

    latencyByNode.set(attachment.graphNodeId, previous + latency)
  }

  return latencyByNode
}

const planarBytes = (planes: readonly Float32Array[]) => {
  const output = new Uint8Array(planes.reduce((total, plane) => total + plane.byteLength, 0))
  let offset = 0

  for (const plane of planes) {
    output.set(new Uint8Array(plane.buffer, plane.byteOffset, plane.byteLength), offset)
    offset += plane.byteLength
  }

  return output
}

const mappedSourceCoverage = (sourceStart: number, sourceFrameCount: number, frameCount: number) => {
  const coverage = nativeMappedSourceCoverage(sourceStart, sourceFrameCount, frameCount)

  if (!coverage) {
    throw new Error('Native export mapped source exceeds its source bounds.')
  }

  return coverage
}

const nativeAssets = (snapshot: Extract<PortableExportSnapshot, { supported: true }>) => {
  const sessionAssets = mapNativeSessionAssets(snapshot.assets.map(({ asset }) => asset))
  const byAssetId = new Map(snapshot.assets.map((entry) => [entry.asset.assetId, entry]))
  const assets: NativeHostPcmAsset[] = []
  const mappedAssets: NativeOfflineMappedAsset[] = []
  const eventsByAssetId = Map.groupBy(snapshot.events, (event) => event.assetId)

  const instrumentAssetIds = new Set(snapshot.graph.nodes.flatMap((node) => {
    const state = node.instrument

    if (!state || state.kind === 'synth') return []

    return state.kind === 'granular' ? [state.assetId] : state.zones.map((zone) => zone.assetId)
  }))

  for (const { asset, sessionAssetId } of sessionAssets) {
    const entry = byAssetId.get(asset.assetId)

    if (!entry) throw new Error(`Native export asset "${asset.assetId}" is missing.`)

    if (entry.pcm && !instrumentAssetIds.has(asset.assetId)) {
      assets.push({
        sessionAssetId,
        frameCount: asset.frameCount,
        sampleRateHz: asset.sampleRateHz,
        channelCount: asset.channelCount,
        planarPcm: planarBytes(entry.pcm.planes),
      })
      continue
    }

    // A prepared Stretch artifact is its own source: clips of one source asset prepare different artifacts.
    const sourceAssetKey = entry.preparedStretchArtifactId ?? entry.sourceAssetKey

    if (!sourceAssetKey) throw new Error(`Native export mapped asset "${asset.assetId}" is missing its source identity.`)

    const ranges = (eventsByAssetId.get(asset.assetId) ?? [])
      .map((event) => {
        const sourceOffsetFraction = event.sourceOffsetFraction ?? 0

        if (
          !Number.isSafeInteger(event.sourceOffsetFrame)
          || event.sourceOffsetFrame < 0
          || !Number.isFinite(sourceOffsetFraction)
          || sourceOffsetFraction < 0
          || sourceOffsetFraction >= 1
          || !Number.isSafeInteger(event.sourceFrameCount)
          || event.sourceFrameCount <= 0
        ) {
          throw new Error(`Native export mapped source "${asset.assetId}" has invalid interpolation bounds.`)
        }

        const sourceStart = event.sourceOffsetFrame + sourceOffsetFraction

        if (
          !Number.isFinite(sourceStart)
          || sourceStart < 0
        ) {
          throw new Error(`Native export mapped source "${asset.assetId}" exceeds its source bounds.`)
        }

        return mappedSourceCoverage(sourceStart, event.sourceFrameCount, asset.frameCount)
      })
      .concat(instrumentAssetIds.has(asset.assetId) ? [{ startFrame: 0, frameCount: asset.frameCount }] : [])
      .filter((range) => range.frameCount > 0)
      .toSorted((left, right) => left.startFrame - right.startFrame)
      .reduce<{ startFrame: number; frameCount: number }[]>((merged, range) => {
        const previous = merged.at(-1)

        if (previous && range.startFrame <= previous.startFrame + previous.frameCount) {
          previous.frameCount = Math.max(
            previous.frameCount,
            range.startFrame + range.frameCount - previous.startFrame,
          )
        } else {
          merged.push({ ...range })
        }

        return merged
      }, [])

    if (ranges.length > nativeAudioHostMaximumMappedAssetRanges) {
      throw new Error(`Native export mapped source "${asset.assetId}" exceeds the bounded source range count.`)
    }

    mappedAssets.push({
      sessionAssetId,
      sourceAssetKey,
      frameCount: asset.frameCount,
      sampleRateHz: asset.sampleRateHz,
      channelCount: asset.channelCount,
      ranges,
      preparedStretchArtifactId: entry.preparedStretchArtifactId,
    })
  }

  return { sessionAssets, assets, mappedAssets }
}

const transferableBuffer = (plane: Float32Array) => {
  if (!(plane.buffer instanceof ArrayBuffer)) {
    throw new Error('Native export PCM must be backed by transferable ArrayBuffers.')
  }

  return plane.buffer
}

const nativeOfflineBlockFrames = (
  totalFrames: number,
  attachments: NativeExternalAttachmentPlan | undefined,
) => Math.min(
  4_096,
  totalFrames,
  ...((attachments?.attachments ?? [])
    .filter((attachment) => !attachment.bypassed)
    .map((attachment) => attachment.workerTransport.maximumFrames)),
)

const assertNativeVstEventCapacity = (input: Readonly<{
  attachments: NativeExternalAttachmentPlan | undefined
  instrumentEvents: readonly Readonly<{ nodeId: string; frameOffset: number }>[]
  automationSegments: readonly NativeVstAutomationSegment[]
  blockFrames: number
  totalFrames: number
}>) => {
  if (!input.attachments || input.automationSegments.length === 0) return

  for (const attachment of input.attachments.attachments) {
    if (attachment.bypassed) continue

    const automationSegments = input.automationSegments.filter((segment) => (
      segment.instanceId === attachment.instanceId
    ))

    if (automationSegments.length === 0) continue

    if (automationSegments.length > nativeAudioHostMaximumScheduleAutomationSegments) {
      throw new Error(
        `Native VST3 export exceeds the retained automation segment capacity for "${attachment.instanceId}".`,
      )
    }

    const midiEvents = input.instrumentEvents.filter((event) => event.nodeId === attachment.graphNodeId)

    for (let startFrame = 0; startFrame < input.totalFrames; startFrame += input.blockFrames) {
      const endFrame = Math.min(input.totalFrames, startFrame + input.blockFrames)

      const midiCount = midiEvents.filter((event) => (
        event.frameOffset >= startFrame && event.frameOffset < endFrame
      )).length

      const automationCount = automationSegments.reduce((count, segment) => {
        const overlaps = segment.startFrame < endFrame && segment.endFrame > startFrame

        if (!overlaps) return count

        return count + 1 + (segment.interpolation === 'linear' && segment.endFrame < endFrame ? 1 : 0)
      }, 0)

      if (midiCount + automationCount > attachment.workerTransport.maximumEventsPerBlock) {
        throw new Error(
          `Native VST3 export exceeds the callback event capacity for "${attachment.instanceId}" at frame ${startFrame}.`,
        )
      }
    }
  }
}

export const compileNativeOfflineRenderPlan = (input: {
  tracks: readonly RuntimeTrack[]
  fx: ExportFx
  automationEnvelopes: readonly AutomationEnvelope[]
  sidechainRoutes: readonly ExternalSidechainRoute[]
  bpm: number
  timeSignature?: { numerator: number; denominator: number }
  range: ExportRange
  sampleRateHz: number
  channelCount: 1 | 2
  tailFrames: number
  projectGeneration: number
  projectId?: string
  onInstrumentRegionSources?: (sources: readonly { sourceAssetKey: string; buffer: AudioBuffer }[]) => void
  preparedStretchAssets?: readonly (PortablePreparedStretchAsset | NativePreparedStretchAsset)[]
  externalAttachments?: NativeExternalAttachmentPlan
  capturedVstStates?: readonly {
    instanceId: string
    bytes: Uint8Array
    sha256: string
  }[]
}) => {
  const sourceBounds = getExportRangeBounds(input.tracks, input.range)

  const renderRange: ExportRange = {
    mode: 'custom',
    startSec: sourceBounds.startSec,
    endSec: sourceBounds.endSec + input.tailFrames / input.sampleRateHz,
  }

  const externalAttachments = input.externalAttachments
    ? nativeExternalAttachmentPlanSchema.parse(input.externalAttachments)
    : undefined

  const externalLatencyFrames = nativeExternalLatencyFrames(externalAttachments)

  const snapshot = compilePortableExportSnapshot({
    tracks: input.tracks,
    bpm: input.bpm,
    range: renderRange,
    sampleRateHz: input.sampleRateHz,
    revision: 1,
    epoch: 1,
    firstSequence: 1,
    fx: input.fx,
    sidechainRoutes: input.sidechainRoutes,
    allowInstruments: true,
    externalLatencyFrames,
    projectGeneration: input.projectGeneration,
    preparedStretchAssets: input.preparedStretchAssets,
    capabilityTarget: 'native',
    instrumentRegionMode: 'metadata',
    retainOrdinaryPcm: false,
    metadataSourceAssets: input.tracks.flatMap((track) => track.clips.flatMap((clip) => (
      clip.midi || !clip.sourceAssetKey || clip.sourceDurationSec === undefined
        || clip.sourceSampleRate === undefined || clip.sourceChannelCount === undefined
        ? []
        : [{
          sourceAssetKey: clip.sourceAssetKey,
          frameCount: Math.max(1, Math.round(clip.sourceDurationSec * clip.sourceSampleRate)),
          sampleRateHz: clip.sourceSampleRate,
          channelCount: clip.sourceChannelCount,
        }]
    ))),
  })

  if (!snapshot.supported) throw new Error(snapshot.reasons.join(' '))
  input.onInstrumentRegionSources?.(snapshot.instrumentRegionSources ?? [])
  const instrumentSourceKeys = new Set(snapshot.instrumentRegionSources?.map((source) => source.sourceAssetKey))

  const instrumentAssetIds = new Set(snapshot.assets.flatMap((entry) => (
    entry.sourceAssetKey && instrumentSourceKeys.has(entry.sourceAssetKey) ? [entry.asset.assetId] : []
  )))

  const schedule = compileExportSchedule({
    tracks: input.tracks,
    fx: input.fx,
    automationEnvelopes: input.automationEnvelopes,
    bpm: input.bpm,
    sampleRateHz: input.sampleRateHz,
    startSec: sourceBounds.startSec,
    endSec: sourceBounds.endSec,
  })

  if (schedule.events.some((event) => event.type === 'parameter-restore' && event.target.parameterId !== 'mixer.gain')) {
    throw new Error('Native Phase A export contains unsupported transient MIDI expression.')
  }

  const chunked = chunkNativePcmProjection({
    graph: snapshot.graph,
    assets: snapshot.assets.flatMap(({ asset, pcm }) => pcm && !instrumentAssetIds.has(asset.assetId) ? [{ asset, pcm }] : []),
    events: snapshot.events,
    firstSequence: 1,
  })

  if ('supported' in chunked && !chunked.supported) {
    throw new Error(chunked.reason)
  }

  if ('supported' in chunked) {
    throw new Error('Native PCM chunk projection result is invalid.')
  }

  const nativeSnapshot: Extract<PortableExportSnapshot, { supported: true }> = {
    ...snapshot,
    graph: {
      ...snapshot.graph,
      assets: [
        ...chunked.assets.map(({ asset }) => asset),
        ...snapshot.assets.flatMap(({ asset, pcm }) => pcm && !instrumentAssetIds.has(asset.assetId) ? [] : [asset]),
      ],
    },
    assets: [
      ...chunked.assets.map(({ asset, pcm }) => ({
        asset,
        pcm,
        transferables: pcm.planes.map(transferableBuffer),
      })),
      ...snapshot.assets.flatMap((entry) => entry.pcm && !instrumentAssetIds.has(entry.asset.assetId)
        ? [] : [{ ...entry, pcm: undefined, transferables: [] }]),
    ],
    events: chunked.events,
  }

  const { sessionAssets, assets, mappedAssets } = nativeAssets(nativeSnapshot)

  const sourceMetadata = new Map<string, {
    sourceKind: typeof input.tracks[number]['clips'][number]['sourceKind']
    sampleUrl: string | undefined
  }>()

  for (const track of input.tracks) {
    for (const clip of track.clips) {
      if (clip.sourceAssetKey) {
        sourceMetadata.set(clip.sourceAssetKey, {
          sourceKind: clip.sourceKind,
          sampleUrl: clip.sampleUrl,
        })
      }
    }
  }

  const hydratedMappedAssets = mappedAssets.map((asset) => {
    const metadata = sourceMetadata.get(asset.sourceAssetKey)

    return {
      ...asset,
      projectId: input.projectId,
      sourceKind: metadata?.sourceKind,
      sampleUrl: metadata?.sampleUrl,
    }
  })

  if (
    assets.length + hydratedMappedAssets.length > nativeAudioHostMaximumInstalledAssets
    || assets.some((asset) => asset.channelCount > nativeAudioHostMaximumAssetChannels
      || asset.frameCount > nativeAudioHostMaximumAssetFramesForChannels(asset.channelCount))
  ) {
    throw new Error('Native Phase A export exceeds the offline asset capacity.')
  }

  const latencyFrames = snapshot.graphLatencyFrames
  const totalFrames = Math.ceil((renderRange.endSec - renderRange.startSec) * input.sampleRateHz) + latencyFrames
  const blockFrames = nativeOfflineBlockFrames(totalFrames, externalAttachments)

  const processorAutomationEvents = nativeProcessorAutomationEventsWithRampEnds(
    nativeProcessorAutomationEventsForSchedule(snapshot.graph, schedule.events),
    totalFrames,
  )

  const orderedScheduleEvents = [...schedule.events].sort((left, right) => (
    left.frame - right.frame || left.sequence - right.sequence
  ))

  const noteIdsByTrack = new Map<string, Map<number, number>>()

  for (const event of orderedScheduleEvents) {
    if (
      (event.type !== 'note-on' && event.type !== 'note-off' && event.type !== 'instrument-expression')
      || event.noteId === 0
    ) continue

    let trackNoteIds = noteIdsByTrack.get(event.target.trackId)

    if (!trackNoteIds) {
      trackNoteIds = new Map()
      noteIdsByTrack.set(event.target.trackId, trackNoteIds)
    }

    if (!trackNoteIds.has(event.noteId)) trackNoteIds.set(event.noteId, trackNoteIds.size + 1)
  }

  const deterministicNoteId = (trackId: string, noteId: number) => {
    if (noteId === 0) return 0

    const deterministicId = noteIdsByTrack.get(trackId)?.get(noteId)

    if (deterministicId === undefined) throw new Error('Native export instrument note ID was not assigned.')

    return deterministicId
  }

  // The native synth seeds voice noise from note_id, so project IDs cannot seed it.
  const instrumentEvents = orderedScheduleEvents.flatMap((event): NativeInstrumentEvent[] => {
    if (event.type === 'instrument-expression') {
      return [{
        nodeId: event.target.trackId, noteId: deterministicNoteId(event.target.trackId, event.noteId), sequence: event.sequence, frameOffset: event.frame,
        type: event.expression, channel: 0, note: 0, value: event.value,
      }]
    }

    if (event.type === 'instrument-parameter') {
      return [{
        nodeId: event.target.trackId, noteId: 0, sequence: event.sequence, frameOffset: event.frame,
        type: 'parameter', channel: 0, note: event.parameterTarget, value: event.value,
      }]
    }

    if (event.type !== 'note-on' && event.type !== 'note-off') return []

    return [{
      nodeId: event.target.trackId,
      noteId: deterministicNoteId(event.target.trackId, event.noteId),
      sequence: event.sequence,
      frameOffset: event.frame,
      type: event.type,
      channel: 0,
      note: event.pitch,
      value: event.type === 'note-on' ? event.velocity : 0,
    }]
  })

  const sampleSourceEvents = nativeSnapshot.events.filter((event) => event.startFrame < totalFrames)
  const scheduleWindows: Array<Uint8Array> = []
  const automationSegments: NativeVstAutomationSegment[] = []

  const sortedInstrumentEvents = instrumentEvents

  const sortedSourceEvents = [...sampleSourceEvents].sort((left, right) => (
    left.startFrame - right.startFrame || left.sequence - right.sequence
  )).map((event, index) => ({
    ...event,
    sequence: index + 1,
  }))

  const automationForWindow = (startFrame: number, endFrame: number) => (
    projectNativeVstAutomationSegments({
      automationEnvelopes: input.automationEnvelopes,
      externalAttachments,
      sampleRateHz: input.sampleRateHz,
      timelineOriginSec: sourceBounds.startSec,
      startFrame,
      endFrame,
    })
  )

  let windowStart = 0
  let instrumentOffset = 0
  let sourceOffset = 0

  while (windowStart < totalFrames) {
    let windowEnd = totalFrames
    let nextInstrumentOffset = instrumentOffset
    let nextSourceOffset = sourceOffset
    let windowAutomation = automationForWindow(windowStart, windowEnd)
    let windowProcessorAutomation = sliceNativeProcessorAutomationEvents(processorAutomationEvents, windowStart, windowEnd)

    for (;;) {
      nextInstrumentOffset = instrumentOffset

      while (sortedInstrumentEvents[nextInstrumentOffset]?.frameOffset < windowEnd) {
        nextInstrumentOffset += 1
      }

      nextSourceOffset = sourceOffset

      while (sortedSourceEvents[nextSourceOffset]?.startFrame < windowEnd) {
        nextSourceOffset += 1
      }

      const instrumentCount = nextInstrumentOffset - instrumentOffset
      const sourceCount = nextSourceOffset - sourceOffset
      windowAutomation = automationForWindow(windowStart, windowEnd)
      windowProcessorAutomation = sliceNativeProcessorAutomationEvents(processorAutomationEvents, windowStart, windowEnd)

      const fits = instrumentCount <= nativeAudioHostMaximumInstrumentEvents
        && sourceCount <= nativeAudioHostMaximumSourceEvents
        && windowAutomation.length <= nativeAudioHostMaximumScheduleAutomationSegments
        && windowProcessorAutomation.length <= nativeAudioHostMaximumScheduleAutomationSegments
        && instrumentCount + sourceCount + windowAutomation.length + windowProcessorAutomation.length
          <= nativeAudioHostMaximumScheduleRecords

      if (fits) break

      if (windowEnd <= windowStart + 1) {
        throw new Error('Native Phase A export contains too many scheduled events at one frame.')
      }

      windowEnd = windowStart + Math.max(1, Math.floor((windowEnd - windowStart) / 2))
    }

    automationSegments.push(...windowAutomation)
    scheduleWindows.push(serializeNativeScheduleWindow({
      revision: 1,
      epoch: 1,
      windowId: scheduleWindows.length + 1,
      startFrame: windowStart,
      endFrame: windowEnd,
      endsSchedule: windowEnd >= totalFrames,
      instrumentEvents: sortedInstrumentEvents.slice(instrumentOffset, nextInstrumentOffset),
      sampleSourceEvents: sortedSourceEvents.slice(sourceOffset, nextSourceOffset),
      vstAutomationSegments: windowAutomation,
      processorAutomationEvents: windowProcessorAutomation,
      assets: sessionAssets,
    }))
    instrumentOffset = nextInstrumentOffset
    sourceOffset = nextSourceOffset
    windowStart = windowEnd
  }

  assertNativeVstEventCapacity({
    attachments: externalAttachments,
    instrumentEvents,
    automationSegments,
    blockFrames,
    totalFrames,
  })
  const scheduleBytes = scheduleWindows[0]

  if (!scheduleBytes) throw new Error('Native Phase A export did not produce a schedule.')

  const instrumentStates = nativeSnapshot.graph.nodes.flatMap((node) => (
    node.kind === 'instrument' && node.instrument
      ? [{ nodeId: node.id, state: node.instrument }]
      : []
  ))

  const plan: NativeOfflineRenderPlan = {
    version: 1,
    sampleRateHz: input.sampleRateHz,
    channelCount: input.channelCount,
    totalFrames,
    blockFrames,
    graph: serializeNativeGraph(nativeSnapshot.graph),
    externalAttachments: externalAttachments ? externalAttachments : undefined,
    capturedVstStates: input.capturedVstStates ? input.capturedVstStates : undefined,
    instrumentStates: instrumentStates.length === 0 ? undefined : serializeNativeInstrumentStates(instrumentStates, sessionAssets),
    assets,
    mappedAssets: hydratedMappedAssets.length > 0 ? hydratedMappedAssets : undefined,
    transport: {
      epoch: 1,
      running: true,
      frame: 0,
      bpm: input.bpm,
      timeSignatureNumerator: input.timeSignature?.numerator ?? 4,
      timeSignatureDenominator: input.timeSignature?.denominator ?? 4,
      transitionId: 1n,
    },
    schedule: scheduleBytes,
    scheduleWindows: scheduleWindows.length > 1 ? scheduleWindows : undefined,
  }

  // The plan renders `latencyFrames` past the range; the caller drops them so the file starts on the timeline.
  return { plan, latencyFrames }
}
