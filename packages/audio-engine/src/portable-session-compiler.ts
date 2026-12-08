import {
  audioCoreContractVersion,
  audioCoreMaxDrumRackZones,
  audioCoreMaxSamplerZones,
  declaredInstrumentParameterTargets,
  granularParameterRegistry,
  samplerParameterRegistry,
  type AudioAssetRef,
  type AudioCoreGraphSnapshot,
  type AudioCoreMixerState,
  type AudioCoreSampleZone,
} from '../../audio-core-contract/src/index'
import {
  drumRackGainFromDb,
  normalizeDrumRackParams,
  normalizeGranularParams,
  normalizeSamplerParams,
  samplerFilterQFromResonance,
  MAX_SAMPLED_INSTRUMENT_VOICES,
  type DrumRackParams,
  type GranularParams,
  type SamplerParams,
  type SynthParamsInput,
  type TrackInstrumentParams,
} from '@daw-browser/shared'
import {
  isOptionalPlaybackRate,
  portableWasmMaxAssets,
  portableWasmMaxGraphEdges,
  portableWasmMaxGraphNodes,
  portableWasmMaxPendingEvents,
  portableSourceCapacityReason,
  portableWasmProtocolVersion,
  parsePortableWasmControlMessage,
} from './portable-wasm-protocol'
import { portableWasmCapabilityMatrix } from './backends/portable-wasm-capabilities'
import type { ExportFx } from './export-types'
import { compilePortableSynthState, createPortableGraphSnapshot } from './mixer/graph-contract'
import type { ExternalSidechainRoute, Track } from '@daw-browser/timeline-core/types'
import {
  assertPortableFrameSchedule,
  type PortableFrameSchedule,
  type PortableFrameScheduleEvent,
} from './portable-frame-scheduling'
import {
  projectPortableClipEvents,
  type PortableProjectedSourceEvent,
} from './portable-clip-projector'
import type { PortablePreparedStretchAsset } from './portable-stretch-preparation'
import type { PortablePagedStretchAsset } from './portable-stretch-paging'
import { resolveGraphProcessor } from './mixer/resolve-graph-processor'
import { loopFramesForTransport, type LoopTransport } from './loop-frame-schedule'
import type {
  PortableAssetRegistryEntry,
  PortableAssetRegistryInput,
  PortableDrumRackConfiguration,
  PortableGranularConfiguration,
  PortableSamplerConfiguration,
  PortableSessionCompilerInput,
  PortableSynthConfiguration,
} from './portable-session-types'

type PortableAssetRegistry = {
  assets: ReadonlyMap<string, PortableAssetRegistryEntry>
  unavailableProjectAssetIds: ReadonlySet<string>
  errors: readonly string[]
}

const positiveSafeInteger = (value: number) => Number.isSafeInteger(value) && value > 0
const nonnegativeSafeInteger = (value: number) => Number.isSafeInteger(value) && value >= 0

const indexPortableAssets = (input: PortableAssetRegistryInput | undefined): PortableAssetRegistry => {
  if (!input) return { assets: new Map(), unavailableProjectAssetIds: new Set(), errors: ['No portable asset registry was provided.'] }

  if (!positiveSafeInteger(input.projectGeneration)) {
    return { assets: new Map(), unavailableProjectAssetIds: new Set(), errors: ['The portable asset registry project generation is invalid.'] }
  }

  const assets = new Map<string, PortableAssetRegistryEntry>()
  const portableIds = new Set<string>()
  const errors: string[] = []

  for (const entry of input.assets) {
    if (!entry.projectAssetId || !entry.portableAssetId) {
      errors.push('A portable asset registration has an empty identity.')
      continue
    }

    if (entry.projectGeneration !== input.projectGeneration) {
      errors.push(`${entry.projectAssetId}: portable asset registration is stale.`)
      continue
    }

    if (!nonnegativeSafeInteger(entry.handle.slot) || !positiveSafeInteger(entry.handle.generation)) {
      errors.push(`${entry.projectAssetId}: portable asset handle is invalid.`)
      continue
    }

    if (!positiveSafeInteger(entry.decoded.sampleRateHz)
      || !positiveSafeInteger(entry.decoded.channelCount)
      || !positiveSafeInteger(entry.decoded.frameCount)) {
      errors.push(`${entry.projectAssetId}: decoded portable asset metadata is invalid.`)
      continue
    }

    if (assets.has(entry.projectAssetId) || portableIds.has(entry.portableAssetId)) {
      errors.push(`${entry.projectAssetId}: portable asset registration is ambiguous.`)
      continue
    }

    assets.set(entry.projectAssetId, entry)
    portableIds.add(entry.portableAssetId)
  }

  return { assets, unavailableProjectAssetIds: new Set(input.unavailableProjectAssetIds ?? []), errors }
}

const assetForSample = (
  registry: PortableAssetRegistry,
  sample: { assetKey: string; source: { durationSec: number; sampleRate: number; channelCount: number } },
) => {
  const entry = registry.assets.get(sample.assetKey)

  if (!entry) {
    if (registry.unavailableProjectAssetIds.has(sample.assetKey)) return undefined
    throw new Error(`Sample asset "${sample.assetKey}" is not registered for the portable session.`)
  }

  if (entry.decoded.sampleRateHz !== sample.source.sampleRate
    || entry.decoded.channelCount !== sample.source.channelCount
    || entry.decoded.frameCount !== frameAt(sample.source.durationSec, sample.source.sampleRate)) {
    throw new Error(`Sample asset "${sample.assetKey}" decoded metadata does not match its browser configuration.`)
  }

  return entry
}

const frameAt = (seconds: number, sampleRate: number) => Math.round(seconds * sampleRate)

const samplerZone = (
  zone: SamplerParams['zones'][number],
  registry: PortableAssetRegistry,
): AudioCoreSampleZone | undefined => {
  const asset = assetForSample(registry, zone.sample)

  if (!asset) return undefined
  const startFrame = frameAt(zone.startSec, asset.decoded.sampleRateHz)

  const endFrame = Math.min(
    asset.decoded.frameCount,
    frameAt(zone.endSec ?? zone.sample.source.durationSec, asset.decoded.sampleRateHz),
  )

  // One-shot zones never loop; the loop collapses to the zone start so the graph contract's loop bounds hold.
  const loopStartFrame = zone.playbackMode !== 'one-shot'
    ? frameAt(zone.loopStartSec ?? zone.startSec, asset.decoded.sampleRateHz)
    : startFrame

  const loopEndFrame = zone.playbackMode !== 'one-shot'
    ? Math.min(asset.decoded.frameCount, frameAt(zone.loopEndSec ?? zone.endSec ?? zone.sample.source.durationSec, asset.decoded.sampleRateHz))
    : startFrame

  if (endFrame <= startFrame || (zone.playbackMode !== 'one-shot' && loopEndFrame > 0 && loopEndFrame <= loopStartFrame)) {
    throw new Error(`${zone.id}: browser sample bounds resolve to an empty portable range.`)
  }

  return {
    assetId: asset.portableAssetId,
    keyLow: zone.keyLow,
    keyHigh: zone.keyHigh,
    velocityLow: zone.velocityLow,
    velocityHigh: zone.velocityHigh,
    rootNote: zone.rootNote,
    tuneCents: zone.tuneCents,
    gain: zone.gain,
    pan: zone.pan,
    roundRobinGroup: zone.roundRobinGroup,
    roundRobinIndex: zone.roundRobinIndex,
    playbackMode: zone.playbackMode,
    startFrame,
    endFrame,
    loopStartFrame,
    loopEndFrame,
    crossfadeFrameCount: zone.playbackMode === 'crossfade-loop'
      ? Math.min(
        frameAt(zone.crossfadeSec, asset.decoded.sampleRateHz),
        Math.floor((loopEndFrame - loopStartFrame) / 2),
      )
      : 0,
    chokeGroup: zone.chokeGroup,
    envelopeMode: zone.envelopeMode,
  }
}

const compileOneShotZone = (zone: AudioCoreSampleZone): AudioCoreSampleZone => ({
  ...zone,
  playbackMode: 'one-shot',
})

export const compilePortableSamplerConfiguration = (
  nodeId: string,
  instanceId: string,
  input: SamplerParams,
  registryInput: PortableAssetRegistryInput | undefined,
): PortableSamplerConfiguration => {
  const params = normalizeSamplerParams(input)
  const registry = indexPortableAssets(registryInput)

  if (params.zones.length > 0 && registry.errors.length > 0) throw new Error(registry.errors.join(' '))

  if (params.zones.length > audioCoreMaxSamplerZones) throw new Error('Sampler exceeds the portable zone limit.')

  return {
    nodeId,
    instanceId,
    state: {
      version: audioCoreContractVersion,
      kind: 'sampler',
      voiceCapacity: params.playback === 'one-shot' ? 1 : Math.min(MAX_SAMPLED_INSTRUMENT_VOICES, params.polyphony),
      outputLayout: 'stereo',
      parameterTargets: declaredInstrumentParameterTargets(samplerParameterRegistry),
      ampAttackMs: params.ampEnvelope.attackSec * 1000,
      ampDecayMs: params.ampEnvelope.decaySec * 1000,
      ampSustain: params.ampEnvelope.sustain,
      ampReleaseMs: params.ampEnvelope.releaseSec * 1000,
      filterEnabled: params.filterEnabled,
      filterMode: params.filterMode,
      filterCutoffHz: params.filterFrequencyHz,
      filterResonance: samplerFilterQFromResonance(params.filterResonance),
      filterEnvelopeAmount: params.filterEnvelope.amount,
      filterAttackMs: params.filterEnvelope.attackSec * 1000,
      filterDecayMs: params.filterEnvelope.decaySec * 1000,
      filterSustain: params.filterEnvelope.sustain,
      filterReleaseMs: params.filterEnvelope.releaseSec * 1000,
      lfoEnabled: params.lfo.enabled,
      lfoRateHz: params.lfo.frequencyHz,
      lfoPitchCents: params.lfo.pitchCents,
      lfoFilterHz: params.lfo.filterHz,
      lfoAmplitude: params.lfo.amp,
      lfoPan: params.lfo.pan,
      retrigger: params.retrigger,
      interpolation: params.interpolation,
      zones: params.zones.flatMap((zone) => {
        const compiled = samplerZone(zone, registry)

        return compiled ? [params.playback === 'one-shot' ? compileOneShotZone(compiled) : compiled] : []
      }),
    },
  }
}

export const compilePortableDrumRackConfiguration = (
  nodeId: string,
  instanceId: string,
  input: DrumRackParams,
  registryInput: PortableAssetRegistryInput | undefined,
): PortableDrumRackConfiguration => {
  const params = normalizeDrumRackParams(input)
  const registry = indexPortableAssets(registryInput)

  if (params.pads.some((pad) => pad.sample) && registry.errors.length > 0) throw new Error(registry.errors.join(' '))

  const validatedPads = params.pads.flatMap((pad) => {
    if (!pad.sample) return []
    const asset = assetForSample(registry, pad.sample)

    return asset ? [{ pad, sample: pad.sample, asset }] : []
  })

  const anySolo = params.pads.some((pad) => pad.solo)

  const zones: AudioCoreSampleZone[] = validatedPads.flatMap(({ pad, sample, asset }) => {
    if (pad.mute || (anySolo && !pad.solo)) return []
    const startFrame = frameAt(pad.startSec, asset.decoded.sampleRateHz)
    const endFrame = Math.min(asset.decoded.frameCount, frameAt(pad.endSec ?? sample.source.durationSec, asset.decoded.sampleRateHz))

    if (endFrame <= startFrame) throw new Error(`${pad.id}: browser sample bounds resolve to an empty portable range.`)

    return [{
      assetId: asset.portableAssetId,
      keyLow: pad.note,
      keyHigh: pad.note,
      velocityLow: 1,
      velocityHigh: 127,
      rootNote: pad.note,
      tuneCents: pad.transpose * 100 + pad.detuneCents,
      gain: drumRackGainFromDb(pad.gainDb),
      padEnvelope: { attackMs: pad.attackMs, holdMs: pad.holdMs ?? null, decayMs: pad.decayMs },
      velocityFloor: 1 - pad.velocityToVolume,
      reverse: pad.reverse,
      pan: pad.pan,
      roundRobinGroup: 0,
      roundRobinIndex: 0,
      playbackMode: 'one-shot',
      startFrame,
      endFrame,
      loopStartFrame: startFrame,
      loopEndFrame: startFrame,
      crossfadeFrameCount: 0,
      chokeGroup: pad.chokeGroup,
      envelopeMode: pad.envelopeMode,
    }]
  })

  if (zones.length > audioCoreMaxDrumRackZones) throw new Error('Drum rack exceeds the portable zone limit.')

  return {
    nodeId,
    instanceId,
    state: {
      version: audioCoreContractVersion,
      kind: 'drum-rack',
      voiceCapacity: MAX_SAMPLED_INSTRUMENT_VOICES,
      outputLayout: 'stereo',
      ampAttackMs: 0,
      ampDecayMs: 0,
      ampSustain: 1,
      ampReleaseMs: 6,
      filterEnabled: false,
      filterMode: 'lowpass',
      filterCutoffHz: 20_000,
      filterResonance: 0.7,
      filterEnvelopeAmount: 0,
      filterAttackMs: 0,
      filterDecayMs: 0,
      filterSustain: 0,
      filterReleaseMs: 0,
      lfoEnabled: false,
      lfoRateHz: 1,
      lfoPitchCents: 0,
      lfoFilterHz: 0,
      lfoAmplitude: 0,
      lfoPan: 0,
      // A pad is one voice: hitting it again fades its previous hit over the retrigger fade.
      retrigger: true,
      interpolation: params.interpolation,
      zones,
    },
  }
}

export const compilePortableGranularConfiguration = (
  nodeId: string,
  instanceId: string,
  input: GranularParams,
  registryInput: PortableAssetRegistryInput | undefined,
): PortableGranularConfiguration => {
  const params = normalizeGranularParams(input)
  const registry = indexPortableAssets(registryInput)

  if (params.zone && registry.errors.length > 0) throw new Error(registry.errors.join(' '))
  const asset = params.zone ? assetForSample(registry, params.zone.sample) : undefined

  return {
    nodeId,
    instanceId,
    state: {
      version: audioCoreContractVersion,
      kind: 'granular',
      voiceCapacity: 2,
      outputLayout: 'stereo',
      parameterTargets: declaredInstrumentParameterTargets(granularParameterRegistry),
      assetId: asset?.portableAssetId ?? '',
      seed: params.seed,
      maxGrains: params.maxGrains,
      'shape': params['shape'],
      freeze: params.freeze,
      grainSizeMs: params.grainSizeMs,
      densityHz: params.densityHz,
      position: params.position,
      spray: params.spray,
      pitchSemitones: params.pitchSemitones,
      reverseProbability: params.reverseProbability,
      stereoSpread: params.stereoSpread,
      jitter: params.jitter,
      scan: params.scan,
      scanSpeed: params.scanSpeed,
      scanDistance: params.scanDistance,
      scanLoop: params.scanLoop,
      hiQuality: params.hiQuality,
      rootNote: params.zone?.rootNote ?? 60,
      volumeDb: params.volumeDb,
      ampAttackMs: params.ampEnvelope.attackSec * 1000,
      ampDecayMs: params.ampEnvelope.decaySec * 1000,
      ampSustain: params.ampEnvelope.sustain,
      ampReleaseMs: params.ampEnvelope.releaseSec * 1000,
      keyFollow: params.keyFollow,
      velocityToVolume: params.velocityToVolume,
    },
  }
}

export const compilePortableSynthConfiguration = (
  nodeId: string,
  instanceId: string,
  input: SynthParamsInput,
): PortableSynthConfiguration => {
  const state = compilePortableSynthState(input)

  return {
    nodeId,
    instanceId,
    state,
    values: state,
  }
}

export const legacySynthFallback = (
  nodeId: string,
  instrument: TrackInstrumentParams | undefined,
  synth: SynthParamsInput | undefined,
): PortableSynthConfiguration | undefined => {
  if (instrument?.kind === 'synth') {
    return compilePortableSynthConfiguration(nodeId, instrument.instanceId, instrument.params)
  }

  return synth === undefined
    ? undefined
    : compilePortableSynthConfiguration(nodeId, `legacy-synth:${nodeId}`, synth)
}

type PortableSampledConfiguration =
  | PortableSamplerConfiguration
  | PortableDrumRackConfiguration
  | PortableGranularConfiguration

const compileSampledInstrument = (
  trackId: string,
  instrument: Exclude<NonNullable<NonNullable<ExportFx['trackFx']>[string]['instrument']>, { kind: 'synth' }>,
  assetRegistry: PortableAssetRegistryInput | undefined,
): { configuration: PortableSampledConfiguration } | { reason: string } => {
  try {
    if (instrument.kind === 'sampler') {
      return { configuration: compilePortableSamplerConfiguration(trackId, instrument.instanceId, instrument.params, assetRegistry) }
    }

    if (instrument.kind === 'drum-rack') {
      return { configuration: compilePortableDrumRackConfiguration(trackId, instrument.instanceId, instrument.params, assetRegistry) }
    }

    return { configuration: compilePortableGranularConfiguration(trackId, instrument.instanceId, instrument.params, assetRegistry) }
  } catch (error) {
    return { reason: error instanceof Error ? error.message : 'portable instrument compilation failed.' }
  }
}

const mixerState = (id: string, gain: number, pan: number, muted: boolean): AudioCoreMixerState => ({
  instanceId: id.split('').reduce((hash, character) => (Math.imul(hash ^ character.charCodeAt(0), 16777619) >>> 0), 2166136261) || 1,
  gain,
  pan,
  muted,
  soloed: false,
  parameterTargets: [
    { id: 'mixer.gain', target: 26, minValue: 0, maxValue: 4 },
    { id: 'mixer.pan', target: 27, minValue: -1, maxValue: 1 },
    { id: 'mixer.mute', target: 28, minValue: 0, maxValue: 1 },
    { id: 'mixer.solo', target: 29, minValue: 0, maxValue: 1 },
  ],
})

export const compilePortableSessionInput = (input: PortableSessionCompilerInput) => {
  const assets = input.assetRegistry
    ? indexPortableAssets(input.assetRegistry)
    : { assets: new Map<string, PortableAssetRegistryEntry>(), unavailableProjectAssetIds: new Set<string>(), errors: [] }

  const sampled = Object.entries(input.fx.trackFx ?? {}).flatMap(([trackId, fx]) => {
    const instrument = fx.instrument

    return !instrument || instrument.kind === 'synth' ? [] : [{ trackId, ...compileSampledInstrument(trackId, instrument, input.assetRegistry) }]
  })

  const sampledConfigurations = sampled.flatMap((entry) => 'configuration' in entry ? [entry.configuration] : [])

  const unsupportedInstruments = [
    ...sampled.flatMap((entry) => 'reason' in entry ? [`${entry.trackId}: ${entry.reason}`] : []),
    ...assets.errors.filter((error) => !sampled.some((entry) => 'reason' in entry && entry.reason === error)),
  ]

  return {
    portableAssets: [...assets.assets.values()],
    mixers: input.mixer.channels.map((entry) => mixerState(
      `mixer:${entry.channel.id}`, entry.gain, entry.channel.pan, entry.channel.muted,
    )),
    synths: Object.entries(input.fx.trackFx ?? {}).flatMap(([trackId, fx]) => {
      const configuration = legacySynthFallback(trackId, fx.instrument, fx.synth)

      return configuration === undefined ? [] : [configuration]
    }),
    samplers: sampledConfigurations.flatMap((configuration) => configuration.state.kind === 'sampler' ? [configuration] : []),
    drumRacks: sampledConfigurations.flatMap((configuration) => configuration.state.kind === 'drum-rack' ? [configuration] : []),
    granulars: sampledConfigurations.flatMap((configuration) => configuration.state.kind === 'granular' ? [configuration] : []),
    unsupportedInstruments,
  }
}

export type PreparedPortableSession =
  | {
    supported: true
    graph: AudioCoreGraphSnapshot
    schedule: PortableFrameSchedule
    scheduleRange: {
      startFrame: number
      endFrame: number
    }
    assets: readonly AudioAssetRef[]
    sources: readonly PreparedPortableSource[]
    instruments: readonly (
      | PortableSynthConfiguration
      | PortableSamplerConfiguration
      | PortableDrumRackConfiguration
      | PortableGranularConfiguration
    )[]
    qualification: PortablePreparedQualification
  }
  | {
    supported: false
    reasons: readonly string[]
  }

export type PreparedPortableSessionInput = PortableSessionCompilerInput & {
  tracks: readonly Track[]
  revision: number
  sampleRateHz: number
  bpm: number
  sidechainRoutes: readonly ExternalSidechainRoute[]
  schedule: PortableFrameSchedule
  assetRegistry: PortableAssetRegistryInput
  preparedStretchAssets?: ReadonlyMap<string, PortablePreparedStretchAsset | PortablePagedStretchAsset>
  sourceRangeStartSec?: number
  sourceRangeEndSec: number
  sourceFirstSequence: number
  loop?: LoopTransport
  // Compiles the graph and its assets alone, with no source window to validate.
  graphOnly?: boolean
  // Sources that began earlier are kept from this raw frame, reading on from where their cursor then is.
  sourceEmitFromFrame?: number
}

type PortableInstrumentConfiguration = Exclude<PreparedPortableSession, { supported: false }>['instruments'][number]

export type PreparedPortableSource = PortableProjectedSourceEvent & {
  sourceIdentity: string
}

export type PortablePreparedQualification = {
  processorKinds: readonly string[]
  trackCount: number
  hasClips: boolean
  hasRouting: boolean
  hasAutomation: boolean
  hasExternalPlugins: boolean
  sampleRateHz: number
  inputBusCount: number
  channelCount: number
  hasSynthMidi: boolean
}

const assetRefs = (assets: readonly PortableAssetRegistryEntry[]): AudioAssetRef[] => assets.map((asset) => ({
  version: audioCoreContractVersion,
  assetId: asset.portableAssetId,
  frameCount: asset.decoded.frameCount,
  sampleRateHz: asset.decoded.sampleRateHz,
  channelCount: asset.decoded.channelCount,
}))

const unsupported = (reasons: readonly string[]): PreparedPortableSession => ({
  supported: false,
  reasons,
})

export const instrumentConfigurations = (
  compilation: ReturnType<typeof compilePortableSessionInput>,
): readonly PortableInstrumentConfiguration[] => [
  ...compilation.synths,
  ...compilation.samplers,
  ...compilation.drumRacks,
  ...compilation.granulars,
]

export const graphWithInstruments = (
  graph: AudioCoreGraphSnapshot,
  instruments: readonly PortableInstrumentConfiguration[],
): { graph?: AudioCoreGraphSnapshot; reasons: readonly string[] } => {
  const byNodeId = new Map<string, PortableInstrumentConfiguration>()
  const reasons: string[] = []

  for (const instrument of instruments) {
    if (byNodeId.has(instrument.nodeId)) reasons.push(`${instrument.nodeId}: multiple portable instruments target the same mixer node.`)
    byNodeId.set(instrument.nodeId, instrument)
  }

  const nodes = graph.nodes.map((node) => {
    const instrument = byNodeId.get(node.id)

    if (!instrument) return node

    if (node.kind !== 'source') {
      reasons.push(`${node.id}: portable instruments require a source mixer node.`)

      return node
    }

    if (node.inputLayout !== 'stereo' || node.outputLayout !== 'stereo') {
      reasons.push(`${node.id}: portable instruments require stereo mixer layouts.`)

      return node
    }

    const instrumentNode: AudioCoreGraphSnapshot['nodes'][number] = {
      ...node,
      kind: 'instrument',
      instrument: instrument.state,
    }

    return instrumentNode
  })

  for (const instrument of instruments) {
    if (!graph.nodes.some((node) => node.id === instrument.nodeId)) {
      reasons.push(`${instrument.nodeId}: portable instrument target is absent from the graph snapshot.`)
    }
  }

  return reasons.length > 0 ? { reasons } : { graph: { ...graph, nodes }, reasons: [] }
}

export const targetReasons = (
  event: PortableFrameScheduleEvent,
  graph: AudioCoreGraphSnapshot,
): readonly string[] => {
  const nodeById = new Map(graph.nodes.map((node) => [node.id, node]))
  const target = event.target
  const noteEvent = event.type === 'note-on' || event.type === 'note-off' || event.type === 'instrument-expression' || event.type === 'instrument-parameter'

  if (noteEvent && target.kind !== 'instrument') {
    return ['Portable note events must target an instrument node.']
  }

  if (!noteEvent && target.kind !== 'parameter') {
    return ['Portable parameter events must target a mixer or processor parameter.']
  }

  if (target.kind === 'instrument') {
    const node = nodeById.get(target.trackId)

    if (node?.kind !== 'instrument' || !node.instrument) return [`${target.trackId}: scheduled note targets no portable instrument.`]

    return event.type !== 'instrument-parameter'
      || node.instrument.kind !== 'drum-rack' && node.instrument.parameterTargets.some((parameter) => parameter.target === event.parameterTarget)
      ? []
      : [`${target.trackId}: scheduled instrument parameter ${event.parameterTarget} is not declared by its instrument.`]
  }

  const nodeId = target.scope === 'master' ? graph.masterNodeId : target.trackId
  const node = nodeId === undefined ? undefined : nodeById.get(nodeId)

  if (!node) return [`${nodeId ?? 'unknown'}: scheduled parameter targets no graph node.`]

  if (target.effectInstanceId) {
    const processor = resolveGraphProcessor(graph, target.effectInstanceId, node.id)

    return processor?.parameterTargets.has(target.parameterId)
      ? []
      : [`${target.effectInstanceId}: scheduled parameter "${target.parameterId}" is not portable.`]
  }

  return node.mixer?.parameterTargets.some((parameter) => parameter.id === target.parameterId)
    ? []
    : [`${node.id}: scheduled mixer parameter "${target.parameterId}" is not portable.`]
}

const capabilityReasons = (
  graph: AudioCoreGraphSnapshot,
  schedule: PortableFrameSchedule,
): readonly string[] => {
  const reasons: string[] = []

  if (!portableWasmCapabilityMatrix.sampleRatesHz.includes(schedule.sampleRateHz)) {
    reasons.push(`The portable core does not support ${schedule.sampleRateHz} Hz.`)
  }

  if (graph.nodes.length > portableWasmMaxGraphNodes) reasons.push('The portable graph exceeds the node capacity.')

  if (graph.edges.length > portableWasmMaxGraphEdges) reasons.push('The portable graph exceeds the edge capacity.')

  if (graph.assets.length > portableWasmMaxAssets) reasons.push('The portable graph exceeds the asset capacity.')

  const reverbCount = graph.nodes.reduce((count, node) => count + [
    ...node.processorOrder,
  ].filter((processor) => processor.kind === 'reverb').length, 0)

  if (reverbCount > portableWasmCapabilityMatrix.maxReverbProcessors) {
    reasons.push(`The portable graph exceeds the ${portableWasmCapabilityMatrix.maxReverbProcessors}-Reverb processor capacity.`)
  }

  for (const node of graph.nodes) {
    for (const processor of node.processorOrder) {
      if (!portableWasmCapabilityMatrix.processorKinds.includes(processor.kind)) {
        reasons.push(`${processor.id}: processor "${processor.kind}" is not fixture-proven for portable sessions.`)
      }
    }

    if (node.instrument?.kind !== undefined && node.instrument.kind !== 'synth' && !portableWasmCapabilityMatrix.sampledInstruments) {
      reasons.push(`${node.id}: sampled instruments are not fixture-proven for portable sessions.`)
    }
  }

  if (graph.edges.some((edge) => edge.sidechain) && !portableWasmCapabilityMatrix.sidechains) {
    reasons.push('Portable sidechains are not fixture-proven.')
  }

  for (const event of schedule.events) {
    reasons.push(...targetReasons(event, graph))

    if (event.target.kind === 'instrument') {
      const instrument = graph.nodes.find((node) => node.id === event.target.trackId)?.instrument

      if (instrument?.kind === 'synth' && !portableWasmCapabilityMatrix.synthMidi) {
        reasons.push(`${event.target.trackId}: synth MIDI is not fixture-proven.`)
      }

      if (instrument !== undefined && instrument.kind !== 'synth' && !portableWasmCapabilityMatrix.sampledInstruments) {
        reasons.push(`${event.target.trackId}: sampled instrument MIDI is not fixture-proven.`)
      }
    } else if (event.target.effectInstanceId) {
      if (!portableWasmCapabilityMatrix.processorEvents || !portableWasmCapabilityMatrix.fullBlockAutomation) {
        reasons.push('Portable processor automation is not fixture-proven.')
      }
    } else if (!portableWasmCapabilityMatrix.mixerAutomation || !portableWasmCapabilityMatrix.fullBlockAutomation) {
      reasons.push('Portable mixer automation is not fixture-proven.')
    }
  }

  return reasons
}

const sourceFrameRange = (schedule: PortableFrameSchedule, rangeEndSec: number) => ({
  startFrame: schedule.timeOrigin.frame,
  endFrame: schedule.timeOrigin.frame + Math.round((rangeEndSec - schedule.timeOrigin.timelineSec) * schedule.sampleRateHz),
})

type PreparedPortableSources = {
  sources?: readonly PreparedPortableSource[]
  reasons: readonly string[]
}

const prepareSources = (
  input: PreparedPortableSessionInput,
  assets: readonly AudioAssetRef[],
  graph: AudioCoreGraphSnapshot,
): PreparedPortableSources => {
  if (!positiveSafeInteger(input.sourceFirstSequence)) {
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

  for (let index = 0; index < ordered.length; index += 1) {
    const event = ordered[index]

    if (!event) continue
    const identity = event.sourceIdentity

    if (!identity) {
      reasons.push('Portable source event is missing its stable identity.')
      continue
    }

    if (identities.has(identity)) {
      reasons.push(`${identity}: duplicate portable source identity.`)
      continue
    }

    identities.add(identity)
    const asset = assetById.get(event.assetId)

    if (!asset) {
      reasons.push(`${identity}: portable source asset "${event.assetId}" is absent from the asset manifest.`)
      continue
    }

    const sourceNode = graph.nodes.find((node) => node.id === event.sourceNodeId)

    if (!sourceNode || sourceNode.kind !== 'source') {
      reasons.push(`${identity}: portable source target "${event.sourceNodeId}" is absent from the graph snapshot.`)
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
      reasons.push(`${identity}: portable source event bounds or epoch are invalid.`)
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

  return reasons.length > 0 ? { reasons } : { sources, reasons: [] }
}

/**
 * Produces the single immutable session payload that a future portable
 * runtime can prepare atomically. Routing stays wholly inside the canonical
 * graph projection; this compiler only joins validated portable state to it.
 */
export const compilePreparedPortableSession = (
  input: PreparedPortableSessionInput,
): PreparedPortableSession => {
  try {
    assertPortableFrameSchedule(input.schedule)
  } catch (error) {
    return unsupported([error instanceof Error ? error.message : 'Portable frame schedule is invalid.'])
  }

  if (input.schedule.revision !== input.revision
    || input.schedule.sampleRateHz !== input.sampleRateHz
    || input.schedule.bpm !== input.bpm) {
    return unsupported(['Portable graph and frame schedule identities do not match.'])
  }

  const compilation = compilePortableSessionInput(input)

  if (compilation.unsupportedInstruments.length > 0) return unsupported(compilation.unsupportedInstruments)

  const preparedAssetIds = new Set(
    input.preparedStretchAssets
      ? [...input.preparedStretchAssets.values()].map((asset) => asset.portableAssetId)
      : [],
  )

  const assetCandidates = [
    ...assetRefs(compilation.portableAssets).filter((asset) => !preparedAssetIds.has(asset.assetId)),
    ...(input.preparedStretchAssets
      ? [...input.preparedStretchAssets.values()].map((asset) => asset.asset)
      : []),
  ]

  const assets = [...new Map(assetCandidates.map((asset) => [asset.assetId, asset])).values()]
  let graph: AudioCoreGraphSnapshot

  try {
    graph = createPortableGraphSnapshot({
      graph: input.mixer,
      revision: input.revision,
      sampleRate: input.sampleRateHz,
      bpm: input.bpm,
      assets,
      sidechainRoutes: input.sidechainRoutes,
    })
  } catch (error) {
    return unsupported([error instanceof Error ? error.message : 'Portable graph projection failed.'])
  }

  const instruments = instrumentConfigurations(compilation)
  const withInstruments = graphWithInstruments(graph, instruments)

  if (!withInstruments.graph) return unsupported(withInstruments.reasons)
  graph = withInstruments.graph
  const sourceCompilation = input.graphOnly ? { sources: [], reasons: [] } : prepareSources(input, assets, graph)

  if (!sourceCompilation.sources) return unsupported(sourceCompilation.reasons)
  const scheduleRange = sourceFrameRange(input.schedule, input.sourceRangeEndSec)
  const reasons = capabilityReasons(graph, input.schedule)

  if (reasons.length > 0) return unsupported(reasons)

  if (parsePortableWasmControlMessage({
    version: portableWasmProtocolVersion,
    type: 'prepare-graph',
    requestId: 1,
    snapshot: graph,
  }) === null) {
    return unsupported(['Portable graph snapshot does not satisfy the portable protocol.'])
  }

  const qualification: PortablePreparedQualification = {
    processorKinds: graph.nodes.flatMap((node) => [
      ...node.processorOrder,
    ].map((processor) => processor.kind)),
    trackCount: graph.nodes.length,
    hasClips: graph.assets.length > 0,
    hasRouting: graph.edges.length > 0,
    hasAutomation: input.schedule.events.length > 0,
    hasExternalPlugins: false,
    sampleRateHz: input.schedule.sampleRateHz,
    inputBusCount: 1,
    channelCount: 2,
    hasSynthMidi: input.schedule.events.some((event) => event.type === 'note-on' || event.type === 'note-off' || event.type === 'instrument-expression'),
  }

  return {
    supported: true,
    graph,
    schedule: input.schedule,
    scheduleRange,
    assets,
    sources: sourceCompilation.sources,
    instruments,
    qualification,
  }
}
