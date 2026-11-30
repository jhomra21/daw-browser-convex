import {
  audioCoreContractVersion,
  audioCoreMaxGraphProcessors,
  type AudioAssetRef,
  type AudioCoreGraphSnapshot,
  type AudioCoreSampleSourceEventDto,
  type PlanarPcm,
} from '../../audio-core-contract/src/index'
import type { ExportFx } from './export-types'
import { resolveExportMixerGraph } from './export-mixer-graph'
import type { ExportRange } from './export-range'
import { getExportRangeBounds } from './export-range'
import { createPortableGraphSnapshot } from './mixer/graph-contract'
import { resolveMixerTiming, type ExternalNodeLatencyFrames } from './mixer/resolve-timing'
import { projectPortableClipEvents } from './portable-clip-projector'
import { portableWasmCapabilityMatrix } from './backends/portable-wasm-capabilities'
import { nativeAudioCoreProcessorKinds } from './backends/native-audio-core-capabilities'
import type { AutomationEnvelope } from '@daw-browser/shared'
import type { ExternalSidechainRoute, Track } from '@daw-browser/timeline-core/types'
import { compilePortableExportAutomation } from './portable-automation-schedule'
import { instrumentIdentities } from './instrument-automation'
import type { InstrumentScheduleEvent, PortableFrameScheduleEvent } from './portable-frame-scheduling'
import type { ResolvedMixerGraph } from './mixer/types'
import {
  validatePortablePreparedStretchAsset,
  type PortablePreparedStretchAsset,
  type PortableStretchDiagnostic,
} from './portable-stretch-preparation'
import {
  validatePreparedStretchProjectionMetadata,
} from './prepared-stretch-artifact'
import type { NativePreparedStretchAsset } from './native-stretch-preparation'
import type { PortablePagedStretchAsset } from './portable-stretch-paging'
import {
  compilePortableSessionInput,
  graphWithInstruments,
  instrumentConfigurations,
  targetReasons,
} from './portable-session-compiler'
import {
  localizeSampledInstrumentSample,
  localizeSampledInstrumentSeconds,
} from './sampled-instrument-region'

export type PortableExportAsset = {
  asset: AudioAssetRef
  sourceAssetKey?: string
  preparedStretchArtifactId?: string
  pageFrames?: number
  pcm?: PlanarPcm
  transferables: readonly ArrayBuffer[]
}

export type PortableExportSnapshot =
  | {
    supported: true
    graph: AudioCoreGraphSnapshot
    /** Frames the graph delays its master output by; the render runs this far behind the timeline. */
    graphLatencyFrames: number
    assets: readonly PortableExportAsset[]
    instrumentRegionSources?: readonly { sourceAssetKey: string; buffer: AudioBuffer }[]
    events: readonly AudioCoreSampleSourceEventDto[]
    /** Mixer and processor automation plus instrument notes in render frames (frame 0 is the range start), ordered by frame. */
    automation: readonly PortableFrameScheduleEvent[]
  }
  | {
    supported: false
    reasons: readonly string[]
    diagnostics: readonly PortableStretchDiagnostic[]
  }

export type PortableExportSnapshotInput = {
  tracks: readonly Track<AudioBuffer | null>[]
  bpm: number
  range: ExportRange
  sampleRateHz: number
  revision: number
  epoch: number
  firstSequence: number
  fx?: ExportFx
  sidechainRoutes?: readonly ExternalSidechainRoute[]
  automationEnvelopes?: readonly AutomationEnvelope[]
  hasExternalPlugins?: boolean
  projectGeneration?: number
  preparedStretchAssets?: readonly (PortablePreparedStretchAsset | PortablePagedStretchAsset | NativePreparedStretchAsset)[]
  allowInstruments?: boolean
  /** Instrument notes already in render frames, as the playback schedule compiles them. */
  instrumentNotes?: readonly InstrumentScheduleEvent[]
  externalLatencyFrames?: ExternalNodeLatencyFrames
  capabilityTarget?: 'portable-wasm' | 'native'
  metadataSourceAssets?: readonly {
    sourceAssetKey: string
    frameCount: number
    sampleRateHz: number
    channelCount: number
  }[]
  retainOrdinaryPcm?: boolean
  mixerGraph?: ResolvedMixerGraph
  instrumentRegionMode?: 'metadata'
}

type MetadataSourceAsset = NonNullable<PortableExportSnapshotInput['metadataSourceAssets']>[number]

const unsupported = (
  reasons: readonly string[],
  diagnostics: readonly PortableStretchDiagnostic[] = [],
): PortableExportSnapshot => ({
  supported: false,
  reasons,
  diagnostics,
})

const transientAssetId = (sourceAssetKey: string) => `portable-export:${sourceAssetKey}`

export const localizeInstrumentFx = (fx: ExportFx | undefined): ExportFx | undefined => {
  if (!fx) return fx

  const trackFx = Object.fromEntries(Object.entries(fx.trackFx ?? {}).map(([trackId, entry]) => {
    const instrument = entry.instrument

    if (!instrument) return [trackId, entry]

    if (instrument.kind === 'sampler') {
      const zones = instrument.params.zones.map((zone) => {
        const sampled = entry.samplerBuffers?.get(zone.id)

        if (!sampled) return zone

        return {
          ...zone,
          sample: localizeSampledInstrumentSample(zone.sample, sampled),
          startSec: localizeSampledInstrumentSeconds(zone.startSec, sampled.sourceStartFrame, zone.sample.source.sampleRate),
          endSec: zone.endSec === undefined
            ? sampled.buffer.duration
            : localizeSampledInstrumentSeconds(zone.endSec, sampled.sourceStartFrame, zone.sample.source.sampleRate),
          loopStartSec: zone.loopStartSec === undefined
            ? undefined
            : localizeSampledInstrumentSeconds(zone.loopStartSec, sampled.sourceStartFrame, zone.sample.source.sampleRate),
          loopEndSec: zone.loopEndSec === undefined
            ? undefined
            : localizeSampledInstrumentSeconds(zone.loopEndSec, sampled.sourceStartFrame, zone.sample.source.sampleRate),
        }
      })

      return [trackId, { ...entry, instrument: { ...instrument, params: { ...instrument.params, zones } } }]
    }

    if (instrument.kind === 'drum-rack') {
      const pads = instrument.params.pads.map((pad) => {
        const sampled = pad.sample ? entry.drumRackBuffers?.get(pad.id) : undefined

        if (!pad.sample || !sampled) return pad

        return {
          ...pad,
          sample: localizeSampledInstrumentSample(pad.sample, sampled),
          startSec: 0,
          endSec: sampled.buffer.duration,
        }
      })

      return [trackId, { ...entry, instrument: { ...instrument, params: { ...instrument.params, pads } } }]
    }

    if (instrument.kind !== 'granular') return [trackId, entry]
    const zone = instrument.params.zone
    const sampled = zone ? entry.granularBuffer : undefined

    if (!zone || !sampled) return [trackId, entry]

    return [trackId, {
      ...entry,
      granularBuffer: { ...sampled, assetKey: localizeSampledInstrumentSample(zone.sample, sampled).assetKey },
      instrument: {
        ...instrument,
        params: {
          ...instrument.params,
          zone: { ...zone, sample: localizeSampledInstrumentSample(zone.sample, sampled), startSec: 0, endSec: sampled.buffer.duration },
        },
      },
    }]
  }))

  return { ...fx, trackFx }
}

const createAsset = (sourceAssetKey: string, buffer: AudioBuffer): PortableExportAsset => {
  const planes = Array.from(
    { length: buffer.numberOfChannels },
    (_, channel) => new Float32Array(buffer.getChannelData(channel)),
  )

  const asset: AudioAssetRef = {
    version: audioCoreContractVersion,
    assetId: transientAssetId(sourceAssetKey),
    frameCount: buffer.length,
    sampleRateHz: buffer.sampleRate,
    channelCount: buffer.numberOfChannels,
  }

  return {
    asset,
    sourceAssetKey,
    pcm: { frameCount: buffer.length, planes },
    transferables: planes.map((plane) => plane.buffer),
  }
}

const createMetadataAsset = (sourceAssetKey: string, input: {
  frameCount: number
  sampleRateHz: number
  channelCount: number
}): PortableExportAsset => ({
  asset: {
    version: audioCoreContractVersion,
    assetId: transientAssetId(sourceAssetKey),
    frameCount: input.frameCount,
    sampleRateHz: input.sampleRateHz,
    channelCount: input.channelCount,
  },
  sourceAssetKey,
  transferables: [],
})

type CollectedPortableAssets = {
  assets: readonly PortableExportAsset[]
  rawAssetsBySourceAssetKey: ReadonlyMap<string, AudioAssetRef>
  preparedAssetsByClipId: ReadonlyMap<string, AudioAssetRef>
  instrumentRegionSources: ReadonlyMap<string, AudioBuffer>
  reasons: readonly string[]
}

const collectAssets = (
  tracks: readonly Track<AudioBuffer | null>[],
  fx: ExportFx | undefined,
  preparedStretchAssets: ReadonlyMap<string, PortablePreparedStretchAsset | PortablePagedStretchAsset | NativePreparedStretchAsset>,
  metadataSourceAssets: readonly MetadataSourceAsset[],
  retainOrdinaryPcm: boolean,
  nativePreparedAssets: boolean,
  nativeInstrumentRegionMetadata: boolean,
): CollectedPortableAssets => {
  const assets: PortableExportAsset[] = []
  const assetIndexesById = new Map<string, number>()
  const rawAssetsBySourceAssetKey = new Map<string, AudioAssetRef>()
  const preparedAssetsByClipId = new Map<string, AudioAssetRef>()
  const instrumentRegionSources = new Map<string, AudioBuffer>()
  const reasons: string[] = []

  const addOrReplaceAsset = (asset: PortableExportAsset) => {
    const existingIndex = assetIndexesById.get(asset.asset.assetId)

    if (existingIndex === undefined) {
      assetIndexesById.set(asset.asset.assetId, assets.length)
      assets.push(asset)

      return
    }

    assets[existingIndex] = asset
  }

  const addAsset = (sourceAssetKey: string, buffer: AudioBuffer) => {
    const existing = rawAssetsBySourceAssetKey.get(sourceAssetKey)

    if (existing) {
      const consistent = existing.frameCount === buffer.length
        && existing.sampleRateHz === buffer.sampleRate
        && existing.channelCount === buffer.numberOfChannels

      if (!consistent) {
        reasons.push(`Source asset "${sourceAssetKey}" resolves to inconsistent decoded audio.`)
      }

      const existingIndex = assetIndexesById.get(existing.assetId)

      if (consistent && existingIndex !== undefined && !assets[existingIndex]?.pcm) {
        addOrReplaceAsset(createAsset(sourceAssetKey, buffer))
      }

      return
    }

    const exportAsset = createAsset(sourceAssetKey, buffer)
    addOrReplaceAsset(exportAsset)
    rawAssetsBySourceAssetKey.set(sourceAssetKey, exportAsset.asset)
  }

  const addMetadataAsset = (sourceAssetKey: string, metadata: MetadataSourceAsset) => {
    const existing = rawAssetsBySourceAssetKey.get(sourceAssetKey)

    if (existing) {
      if (existing.frameCount !== metadata.frameCount
        || existing.sampleRateHz !== metadata.sampleRateHz
        || existing.channelCount !== metadata.channelCount) {
        reasons.push(`Source asset "${sourceAssetKey}" resolves to inconsistent audio metadata.`)
      }

      return
    }

    const exportAsset = createMetadataAsset(sourceAssetKey, metadata)
    addOrReplaceAsset(exportAsset)
    rawAssetsBySourceAssetKey.set(sourceAssetKey, exportAsset.asset)
  }

  const addPreparedAsset = (clipId: string, prepared: PortableExportAsset) => {
    const existingIndex = assetIndexesById.get(prepared.asset.assetId)
    const existing = existingIndex === undefined ? undefined : assets[existingIndex]

    if (existing) {
      if (existing.asset.frameCount !== prepared.asset.frameCount
        || existing.asset.sampleRateHz !== prepared.asset.sampleRateHz
        || existing.asset.channelCount !== prepared.asset.channelCount) {
        reasons.push(`Prepared asset "${prepared.asset.assetId}" resolves to conflicting metadata.`)
      }
    } else {
      addOrReplaceAsset(prepared)
    }

    preparedAssetsByClipId.set(clipId, prepared.asset)
  }

  const stretchSourceAssetKeys = new Set(
    tracks.flatMap((track) => track.clips.flatMap((clip) => (
      clip.audioWarp?.enabled === true && clip.audioWarp.mode === 'stretch' && clip.sourceAssetKey
        ? [clip.sourceAssetKey]
        : []
    ))),
  )

  const installedSourceAssetKeys = new Set(
    tracks.flatMap((track) => track.clips.flatMap((clip) => (
      !clip.midi
        && clip.sourceAssetKey
        && !(clip.audioWarp?.enabled === true && clip.audioWarp.mode === 'stretch')
        ? [clip.sourceAssetKey]
        : []
    ))),
  )

  for (const metadata of metadataSourceAssets) {
    if (!metadata.sourceAssetKey
      || !Number.isSafeInteger(metadata.frameCount) || metadata.frameCount <= 0
      || !Number.isSafeInteger(metadata.sampleRateHz) || metadata.sampleRateHz <= 0
      || !Number.isSafeInteger(metadata.channelCount) || metadata.channelCount <= 0) {
      reasons.push(`Source asset "${metadata.sourceAssetKey}" has invalid audio metadata.`)
      continue
    }

    if (!stretchSourceAssetKeys.has(metadata.sourceAssetKey)
      || installedSourceAssetKeys.has(metadata.sourceAssetKey)) {
      addMetadataAsset(metadata.sourceAssetKey, metadata)
    }
  }

  for (const track of tracks) {
    for (const clip of track.clips) {
      if (clip.audioWarp?.enabled === true) {
        if (clip.audioWarp.mode === 'stretch') {
          const preparedStretch = preparedStretchAssets.get(clip.id)

          if (preparedStretch && nativePreparedAssets) {
            if ('manifest' in preparedStretch) {
              addPreparedAsset(clip.id, {
                asset: preparedStretch.asset,
                sourceAssetKey: preparedStretch.sourceAssetKey,
                preparedStretchArtifactId: preparedStretch.preparedStretchArtifactId,
                pcm: undefined,
                transferables: [],
              })
            } else {
              addPreparedAsset(clip.id, {
                asset: preparedStretch.asset,
                sourceAssetKey: preparedStretch.sourceAssetKey,
                pcm: preparedStretch.pcm,
                transferables: preparedStretch.transferables,
              })
            }
          } else if (preparedStretch) {
            if ('portableAssetId' in preparedStretch && 'manifest' in preparedStretch) {
              addPreparedAsset(clip.id, {
                asset: preparedStretch.asset,
                sourceAssetKey: preparedStretch.sourceAssetKey,
                preparedStretchArtifactId: preparedStretch.preparedStretchArtifactId,
                pageFrames: preparedStretch.manifest.pageFrames,
                transferables: [],
              })
            } else if ('portableAssetId' in preparedStretch) {
              addPreparedAsset(clip.id, preparedStretch)
            } else {
              reasons.push(`Prepared Stretch artifact "${preparedStretch.preparedStretchArtifactId}" is native-only.`)
            }
          }
        }

        continue
      }

      if (clip.midi || !clip.sourceAssetKey) continue

      if (clip.buffer && (
        retainOrdinaryPcm
        || !rawAssetsBySourceAssetKey.has(clip.sourceAssetKey)
      )) {
        addAsset(clip.sourceAssetKey, clip.buffer)
      }
    }
  }

  const addInstrumentRegion = (sourceAssetKey: string, buffer: AudioBuffer) => {
    const metadata = {
      frameCount: buffer.length,
      sampleRateHz: buffer.sampleRate,
      channelCount: buffer.numberOfChannels,
    }

    const registered = rawAssetsBySourceAssetKey.get(sourceAssetKey)

    if (registered && (registered.frameCount !== metadata.frameCount
      || registered.sampleRateHz !== metadata.sampleRateHz
      || registered.channelCount !== metadata.channelCount)) {
      reasons.push(`Instrument region "${sourceAssetKey}" resolves inconsistently.`)

      return
    }

    const existing = instrumentRegionSources.get(sourceAssetKey)

    if (existing && (existing.length !== buffer.length
      || existing.sampleRate !== buffer.sampleRate
      || existing.numberOfChannels !== buffer.numberOfChannels)) {
      reasons.push(`Instrument region "${sourceAssetKey}" resolves inconsistently.`)

      return
    }

    instrumentRegionSources.set(sourceAssetKey, buffer)

    if (nativeInstrumentRegionMetadata) {
      const metadataAsset = createMetadataAsset(sourceAssetKey, metadata)
      const existingIndex = assetIndexesById.get(metadataAsset.asset.assetId)

      if (existingIndex === undefined || !assets[existingIndex]?.pcm) {
        addOrReplaceAsset(metadataAsset)
      }

      rawAssetsBySourceAssetKey.set(sourceAssetKey, metadataAsset.asset)

      return
    }

    addAsset(sourceAssetKey, buffer)
  }

  for (const entry of Object.values(fx?.trackFx ?? {})) {
    const instrument = entry.instrument

    if (instrument?.kind === 'sampler' && entry.samplerBuffers) {
      for (const zone of instrument.params.zones) {
        const buffer = entry.samplerBuffers.get(zone.id)

        if (buffer) addInstrumentRegion(zone.sample.assetKey, buffer.buffer)
      }
    }

    if (instrument?.kind === 'drum-rack' && entry.drumRackBuffers) {
      for (const pad of instrument.params.pads) {
        const buffer = pad.sample ? entry.drumRackBuffers.get(pad.id) : undefined

        if (pad.sample && buffer) addInstrumentRegion(pad.sample.assetKey, buffer.buffer)
      }
    }

    if (instrument?.kind === 'granular' && entry.granularBuffer && instrument.params.zone) {
      addInstrumentRegion(instrument.params.zone.sample.assetKey, entry.granularBuffer.buffer)
    }
  }

  return { assets, rawAssetsBySourceAssetKey, preparedAssetsByClipId, reasons, instrumentRegionSources }
}

const unsupportedProcessorReasons = (
  fx: ExportFx | undefined,
  allowInstruments: boolean,
  capabilityTarget: NonNullable<PortableExportSnapshotInput['capabilityTarget']>,
): readonly string[] => {
  const instances = [
    ...(fx?.masterFxInstances ?? []),
    ...Object.values(fx?.trackFx ?? {}).flatMap((entry) => entry.instances),
  ]

  const supportedProcessor = capabilityTarget === 'native'
    ? (kind: string) => nativeAudioCoreProcessorKinds.has(kind)
    : (kind: string) => portableWasmCapabilityMatrix.processorKinds.includes(kind)

  const targetLabel = capabilityTarget === 'native' ? 'native audio core' : 'portable core'

  return [
    ...instances.flatMap((instance) => supportedProcessor(instance.kind)
      ? []
      : [`${instance.id}: processor "${instance.kind}" is not supported by the ${targetLabel}.`]),
    ...Object.entries(fx?.trackFx ?? {}).flatMap(([trackId, entry]) => !allowInstruments && (entry.arp || entry.synth || entry.instrument)
      ? [`${trackId}: instrument state is not supported by the portable core.`]
      : []),
  ]
}

/**
 * Compiles a portable, in-memory export input without retaining runtime
 * AudioBuffers. It delegates scheduling and mixer topology to their existing
 * authorities, so portable export cannot diverge from timeline timing or
 * routing behavior.
 */
export const compilePortableExportSnapshot = (
  input: PortableExportSnapshotInput,
): PortableExportSnapshot => {
  const capabilityTarget = input.capabilityTarget ?? 'portable-wasm'

  const reasons = [
    ...(input.hasExternalPlugins ? ['Live external plugins must be frozen or bypassed before portable export.'] : []),
    ...(capabilityTarget === 'native' || portableWasmCapabilityMatrix.sampleRatesHz.includes(input.sampleRateHz)
      ? []
      : [`The portable core does not support ${input.sampleRateHz} Hz.`]),
    ...unsupportedProcessorReasons(input.fx, input.allowInstruments === true, capabilityTarget),
  ]

  const diagnostics: PortableStretchDiagnostic[] = []
  const portableFx = localizeInstrumentFx(input.fx)
  const preparedStretchAssets = new Map<string, PortablePreparedStretchAsset | PortablePagedStretchAsset | NativePreparedStretchAsset>()
  const portableAssetIds = new Set<string>()

  const stretchClipIds = new Set(input.tracks.flatMap((track) => track.clips.flatMap((clip) => (
    clip.audioWarp?.enabled === true && clip.audioWarp.mode === 'stretch' ? [clip.id] : []
  ))))

  for (const prepared of input.preparedStretchAssets ?? []) {
    const invalid = 'manifest' in prepared
      ? validatePreparedStretchProjectionMetadata(prepared)
        ? {
          code: 'stretch-metadata-mismatch' as const,
          clipId: prepared.clipId,
          message: validatePreparedStretchProjectionMetadata(prepared) ?? '',
        }
        : undefined
      : validatePortablePreparedStretchAsset(prepared)

    if (invalid) {
      reasons.push(invalid.message)
      diagnostics.push(invalid)
      continue
    }

    if (!stretchClipIds.has(prepared.clipId)) {
      const message = `${prepared.clipId}: pre-rendered Stretch asset has no matching warped clip.`
      reasons.push(message)
      diagnostics.push({
        code: 'stretch-metadata-mismatch',
        clipId: prepared.clipId,
        message,
      })
      continue
    }

    const preparedIdentity = 'portableAssetId' in prepared
      ? prepared.portableAssetId
      : prepared.asset.assetId

    if (preparedStretchAssets.has(prepared.clipId)
      || (capabilityTarget !== 'native' && portableAssetIds.has(preparedIdentity))) {
      const message = `${prepared.clipId}: pre-rendered Stretch asset identity is ambiguous.`
      reasons.push(message)
      diagnostics.push({
        code: 'stretch-metadata-mismatch',
        clipId: prepared.clipId,
        message,
      })
      continue
    }

    if (input.projectGeneration !== undefined
      && prepared.projectGeneration !== input.projectGeneration) {
      const message = `${prepared.clipId}: pre-rendered Stretch asset belongs to a stale project generation.`
      reasons.push(message)
      diagnostics.push({
        code: 'stretch-asset-stale-generation',
        clipId: prepared.clipId,
        message,
      })
      continue
    }

    preparedStretchAssets.set(prepared.clipId, prepared)
    portableAssetIds.add(preparedIdentity)
  }

  if (diagnostics.length > 0) return unsupported(reasons, diagnostics)

  const {
    assets,
    rawAssetsBySourceAssetKey,
    preparedAssetsByClipId,
    instrumentRegionSources,
    reasons: assetReasons,
  } = collectAssets(
    input.tracks,
    portableFx,
    preparedStretchAssets,
    input.metadataSourceAssets ?? [],
    input.retainOrdinaryPcm !== false,
    capabilityTarget === 'native',
    input.instrumentRegionMode === 'metadata',
  )

  reasons.push(...assetReasons)

  const range = getExportRangeBounds(input.tracks, input.range)

  const clips = projectPortableClipEvents({
    tracks: input.tracks,
    assets: rawAssetsBySourceAssetKey,
    preparedStretchAssets: new Map(
      [...preparedStretchAssets].map(([clipId, prepared]) => [
        clipId,
        { ...prepared, asset: preparedAssetsByClipId.get(clipId) ?? prepared.asset },
      ]),
    ),
    projectGeneration: input.projectGeneration,
    warpContext: 'offline',
    assetRatePolicy: capabilityTarget === 'native' ? 'asset-rate' : 'match-session',
    bpm: input.bpm,
    sampleRateHz: input.sampleRateHz,
    rangeStartSec: range.startSec,
    rangeEndSec: range.endSec,
    epoch: input.epoch,
    firstSequence: input.firstSequence,
    allowInstruments: input.allowInstruments,
  })

  if (!clips.supported) {
    return unsupported(
      [...reasons, ...clips.reasons],
      [...diagnostics, ...clips.diagnostics],
    )
  }

  if (reasons.length > 0) return unsupported(reasons, diagnostics)
  const frameOffset = Math.round(range.startSec * input.sampleRateHz)
  const frameCount = Math.ceil((range.endSec - range.startSec) * input.sampleRateHz)

  const events = clips.events.flatMap((event) => {
    const startFrame = Math.max(0, event.startFrame - frameOffset)
    const stopFrame = Math.min(frameCount, event.stopFrame - frameOffset)

    if (stopFrame <= startFrame) return []

    return [{
      ...event,
      startFrame,
      stopFrame,
      fadeInStartFrame: event.fadeInStartFrame - frameOffset,
      fadeInEndFrame: event.fadeInEndFrame - frameOffset,
      fadeOutStartFrame: event.fadeOutStartFrame - frameOffset,
      fadeOutEndFrame: event.fadeOutEndFrame - frameOffset,
    }]
  })

  try {
    const instrumentCompilation = compilePortableSessionInput({
      mixer: input.mixerGraph ?? resolveExportMixerGraph({
        tracks: [...input.tracks],
        fx: portableFx,
      }),
      fx: portableFx ?? { masterVolume: 1, masterFxInstances: [], trackFx: {} },
      automationEnvelopes: input.automationEnvelopes ?? [],
      assetRegistry: {
        projectGeneration: 1,
        assets: [...rawAssetsBySourceAssetKey.entries()].flatMap(([projectAssetId, asset], slot) => {
          const exportAsset = assets.find((entry) => entry.asset.assetId === asset.assetId)

          return exportAsset ? [{
            projectAssetId,
            portableAssetId: asset.assetId,
            projectGeneration: 1,
            handle: { slot, generation: 1 },
            decoded: {
              sampleRateHz: exportAsset.asset.sampleRateHz,
              channelCount: exportAsset.asset.channelCount,
              frameCount: exportAsset.asset.frameCount,
            },
          }] : []
        }),
      },
    })

    if (instrumentCompilation.unsupportedInstruments.length > 0) {
      return unsupported([...reasons, ...instrumentCompilation.unsupportedInstruments], diagnostics)
    }

    const mixerGraph = input.mixerGraph ?? resolveExportMixerGraph({
      tracks: [...input.tracks],
      fx: input.fx,
    })

    const baseGraph = createPortableGraphSnapshot({
      graph: mixerGraph,
      revision: input.revision,
      sampleRate: input.sampleRateHz,
      bpm: input.bpm,
      assets: assets.map((entry) => entry.asset),
      sidechainRoutes: input.sidechainRoutes,
      includeInstruments: false,
      externalLatencyFrames: input.externalLatencyFrames,
    })

    const instrumentGraph: ReturnType<typeof graphWithInstruments> = input.allowInstruments === true
      ? graphWithInstruments(baseGraph, instrumentConfigurations(instrumentCompilation))
      : { graph: baseGraph, reasons: [] }

    if (!instrumentGraph.graph) return unsupported([...reasons, ...instrumentGraph.reasons], diagnostics)

    const processorCount = instrumentGraph.graph.nodes.reduce(
      (total, node) => total + node.processorOrder.length,
      0,
    )

    if (processorCount > audioCoreMaxGraphProcessors) {
      const targetLabel = capabilityTarget === 'native' ? 'native audio core' : 'portable core'

      return unsupported([
        ...reasons,
        `The ${targetLabel} supports at most ${audioCoreMaxGraphProcessors} aggregate graph processors.`,
      ], diagnostics)
    }

    const automation = compilePortableExportAutomation({
      envelopes: input.automationEnvelopes ?? [],
      instruments: instrumentIdentities(portableFx?.trackFx),
      startSec: range.startSec,
      endSec: range.endSec,
      sampleRateHz: input.sampleRateHz,
      bpm: input.bpm,
      revision: input.revision,
      epoch: input.epoch,
    })

    const { graph } = instrumentGraph
    const scheduled = [...automation, ...(input.instrumentNotes ?? [])].sort((left, right) => left.frame - right.frame)
    const automationReasons = [...new Set(scheduled.flatMap((event) => targetReasons(event, graph)))]

    if (automationReasons.length > 0) return unsupported([...reasons, ...automationReasons], diagnostics)

    const snapshot = {
      supported: true,
      graph,
      graphLatencyFrames: resolveMixerTiming(
        mixerGraph,
        input.sampleRateHz,
        input.bpm,
        input.externalLatencyFrames,
      ).graphLatencyFrames,
      assets,
      events,
      automation: scheduled,
    } satisfies Extract<PortableExportSnapshot, { supported: true }>

    if (input.instrumentRegionMode !== 'metadata') return snapshot

    return {
      ...snapshot,
      instrumentRegionSources: [...instrumentRegionSources].map(([sourceAssetKey, buffer]) => ({
        sourceAssetKey,
        buffer,
      })),
    }
  } catch (error) {
    return unsupported(
      [error instanceof Error ? error.message : 'Portable export snapshot compilation failed.'],
      diagnostics,
    )
  }
}
