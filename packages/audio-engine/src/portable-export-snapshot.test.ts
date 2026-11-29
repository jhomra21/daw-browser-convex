import { expect, test } from 'bun:test'
import {
  createDefaultAutoPanParams,
  createDefaultChorusParams,
  createDefaultCompressorParams,
  createDefaultDelayParams,
  createDefaultEnsembleParams,
  createDefaultEqParams,
  createDefaultFlangerParams,
  createDefaultGateParams,
  createDefaultLimiterParams,
  createDefaultPhaserParams,
  createDefaultReverbParams,
  createDefaultSaturatorParams,
  createDefaultDrumRackParams,
  createDefaultGranularParams,
  createDefaultSamplerParams,
  createDefaultSynthParams,
  createDefaultTremoloParams,
  createDefaultUtilityParams,
  type SamplerParams,
  type SamplerZone,
  type DrumRackParams,
  type GranularParams,
} from '@daw-browser/shared'
import type { Clip, Track } from '@daw-browser/timeline-core/types'
import { audioCoreContractVersion } from '../../audio-core-contract/src/index'
import {
  compilePortableExportSnapshot,
  localizeInstrumentFx,
  type PortableExportSnapshotInput,
} from './portable-export-snapshot'
import type { ExportFx } from './export-types'
import { resolveExportMixerGraph } from './export-mixer-graph'
import type { PortablePreparedStretchAsset } from './portable-stretch-preparation'

class TestAudioBuffer implements AudioBuffer {
  readonly duration: number
  readonly length: number
  readonly numberOfChannels: number
  readonly sampleRate: number

  constructor(
    private readonly channels: Float32Array<ArrayBuffer>[],
    sampleRate: number,
  ) {
    this.sampleRate = sampleRate
    this.numberOfChannels = channels.length
    this.length = channels[0]?.length ?? 0
    this.duration = this.length / sampleRate
  }

  copyFromChannel(destination: Float32Array, channel: number, offset = 0) {
    destination.set(this.channels[channel].subarray(offset, offset + destination.length))
  }

  copyToChannel(source: Float32Array, channel: number, offset = 0) {
    this.channels[channel].set(source, offset)
  }

  getChannelData(channel: number): Float32Array<ArrayBuffer> {
    return this.channels[channel]
  }
}

const floats = (values: readonly number[]) => new Float32Array(new Float32Array(values))

const clip = (overrides: Partial<Clip<AudioBuffer>> = {}): Clip<AudioBuffer> => ({
  id: 'clip-1',
  name: 'clip-1',
  color: '#fff',
  startSec: 0,
  duration: 1,
  sourceAssetKey: 'source-a',
  buffer: new TestAudioBuffer([floats([0, 0.25, -0.5, 1]), floats([1, -0.5, 0.25, 0])], 48_000),
  ...overrides,
})

const track = (clips: Clip<AudioBuffer>[], overrides: Partial<Track<AudioBuffer>> = {}): Track<AudioBuffer> => ({
  id: 'track-1',
  name: 'track-1',
  volume: 1,
  clips,
  ...overrides,
})

const compile = (tracks: readonly Track<AudioBuffer>[]) => compilePortableExportSnapshot({
  tracks,
  bpm: 120,
  range: { mode: 'custom', startSec: 0, endSec: 1 },
  sampleRateHz: 48_000,
  revision: 1,
  epoch: 1,
  firstSequence: 1,
})

test('extracts stable transient asset identities and exact planar PCM copies', () => {
  const source = clip()
  const result = compile([track([source, clip({ id: 'clip-2', buffer: source.buffer })])])

  if (!result.supported) throw new Error(result.reasons.join('\n'))
  expect(result.assets).toHaveLength(1)
  expect(result.assets[0]).toMatchObject({
    asset: {
      assetId: 'portable-export:source-a',
      frameCount: 4,
      sampleRateHz: 48_000,
      channelCount: 2,
    },
    pcm: {
      frameCount: 4,
      planes: [floats([0, 0.25, -0.5, 1]), floats([1, -0.5, 0.25, 0])],
    },
  })
  result.assets[0]?.transferables.forEach((buffer, index) => {
    expect(buffer === result.assets[0]?.pcm?.planes[index]?.buffer).toBe(true)
  })
  expect(result.events.map((event) => event.assetId)).toEqual(['portable-export:source-a', 'portable-export:source-a'])
})

test('compiles deterministic snapshots without retaining hydrated AudioBuffer data', () => {
  const source = clip()
  const input = [track([source])]
  const first = compile(input)
  const second = compile(input)

  if (!first.supported || !second.supported) throw new Error('Expected supported snapshot.')
  expect(second).toEqual(first)
  const sourceBuffer = source.buffer

  if (!sourceBuffer) throw new Error('Expected hydrated audio buffer.')
  sourceBuffer.getChannelData(0)[0] = 0.75
  expect(first.assets[0]?.pcm?.planes[0]?.[0]).toBe(0)
})

test('localizes bounded sampled instrument regions for portable compilation', () => {
  const sampler = createDefaultSamplerParams()

  const sample: SamplerZone['sample'] = {
    assetKey: 'source-a',
    url: 'https://samples.example/source.wav',
    sourceKind: 'url',
    source: { durationSec: 1, sampleRate: 48_000, channelCount: 1 },
  }

  const params: SamplerParams = {
    ...sampler,
    zones: [{
      id: 'zone-1',
      sample,
      keyLow: 0,
      keyHigh: 127,
      velocityLow: 1,
      velocityHigh: 127,
      rootNote: 60,
      tuneCents: 0,
      gain: 1,
      pan: 0,
      roundRobinGroup: 0,
      roundRobinIndex: 0,
      playbackMode: 'one-shot',
      startSec: 0.5,
      endSec: 1,
      crossfadeSec: 0,
      chokeGroup: 0, envelopeMode: 'gate' as const,
    }],
  }

  const fx: ExportFx = {
    masterFxInstances: [],
    trackFx: {
      'track-1': {
        instances: [],
        instrument: { kind: 'sampler', instanceId: 'sampler-1', params },
        samplerBuffers: new Map([['zone-1', {
          buffer: new TestAudioBuffer([new Float32Array(24_000)], 48_000),
          sourceStartFrame: 24_000,
        }]]),
      },
    },
  }

  const input: PortableExportSnapshotInput = {
    tracks: [track([clip({ midi: { wave: 'sine', notes: [] } })], { kind: 'instrument' })],
    bpm: 120,
    range: { mode: 'custom', startSec: 0, endSec: 1 },
    sampleRateHz: 48_000,
    revision: 1,
    epoch: 1,
    firstSequence: 1,
    fx,
    allowInstruments: true,
  }

  const result = compilePortableExportSnapshot(input)

  const nativeMetadata = compilePortableExportSnapshot({
    ...input,
    instrumentRegionMode: 'metadata',
    capabilityTarget: 'native',
  })

  if (!result.supported) throw new Error(result.reasons.join('\n'))

  if (!nativeMetadata.supported) throw new Error(nativeMetadata.reasons.join('\n'))
  const portablePcm = result.assets[0]?.pcm
  const portablePlane = portablePcm?.planes[0]
  const portableTransferable = result.assets[0]?.transferables[0]

  if (!portablePcm || !portablePlane || !portableTransferable) {
    throw new Error('Expected portable PCM and transferable plane.')
  }

  expect(result.assets).toMatchObject([{
    asset: { frameCount: 24_000, sampleRateHz: 48_000, channelCount: 1 },
    pcm: { frameCount: 24_000, planes: [new Float32Array(24_000)] },
  }])
  expect(portableTransferable === portablePlane.buffer).toBe(true)
  expect(nativeMetadata.assets).toMatchObject([{
    asset: { frameCount: 24_000, sampleRateHz: 48_000, channelCount: 1 },
    transferables: [],
  }])
  expect(nativeMetadata.assets[0]).not.toHaveProperty('pcm')
  expect(nativeMetadata.instrumentRegionSources).toHaveLength(1)
  expect(nativeMetadata.instrumentRegionSources?.[0]?.buffer).toBe(
    fx.trackFx?.['track-1']?.samplerBuffers?.get('zone-1')?.buffer,
  )
  expect(result.graph.nodes.find((node) => node.id === 'track-1')?.instrument).toMatchObject({
    kind: 'sampler',
    zones: [{ startFrame: 0, endFrame: 24_000, loopStartFrame: 0, loopEndFrame: 0 }],
  })
})

test('collects localized drum-rack and granular metadata while preserving portable PCM', () => {
  const sample: SamplerZone['sample'] = {
    assetKey: 'instrument-source',
    url: 'https://samples.example/source.wav',
    sourceKind: 'url',
    source: { durationSec: 1, sampleRate: 48_000, channelCount: 1 },
  }

  const firstBuffer = new TestAudioBuffer([new Float32Array(24_000).fill(0.2)], 48_000)
  const secondBuffer = new TestAudioBuffer([new Float32Array(24_000).fill(-0.8)], 48_000)

  const drumParams: DrumRackParams = {
    ...createDefaultDrumRackParams(),
    pads: createDefaultDrumRackParams().pads.map((pad) => pad.note >= 36 && pad.note < 36 + 3
      ? { ...pad, sample }
      : pad),
  }

  const granularParams: GranularParams = {
    ...createDefaultGranularParams(),
    zone: {
      id: 'grain-zone',
      sample,
      keyLow: 0,
      keyHigh: 127,
      velocityLow: 1,
      velocityHigh: 127,
      rootNote: 60,
      tuneCents: 0,
      gain: 1,
      pan: 0,
      roundRobinGroup: 0,
      roundRobinIndex: 0,
      playbackMode: 'forward-loop',
      startSec: 0.25,
      endSec: 0.75,
      loopStartSec: 0.375,
      loopEndSec: 0.625,
      crossfadeSec: 0,
      chokeGroup: 0, envelopeMode: 'gate' as const,
    },
  }

  const drumFx: ExportFx = {
    masterFxInstances: [],
    trackFx: {
      'track-1': {
        instances: [],
        instrument: { kind: 'drum-rack', instanceId: 'drums-1', params: drumParams },
        drumRackBuffers: new Map([
          ['pad-36', { buffer: firstBuffer, sourceStartFrame: 0 }],
          ['pad-37', { buffer: secondBuffer, sourceStartFrame: 24_000 }],
          ['pad-38', { buffer: firstBuffer, sourceStartFrame: 0 }],
        ]),
      },
    },
  }

  const drumInput: PortableExportSnapshotInput = {
    tracks: [track([clip({ midi: { wave: 'sine', notes: [] } })], { kind: 'instrument' })],
    bpm: 120,
    range: { mode: 'custom', startSec: 0, endSec: 1 },
    sampleRateHz: 48_000,
    revision: 1,
    epoch: 1,
    firstSequence: 1,
    fx: drumFx,
    allowInstruments: true,
  }

  const drumPortable = compilePortableExportSnapshot(drumInput)

  const drumMetadata = compilePortableExportSnapshot({
    ...drumInput,
    instrumentRegionMode: 'metadata',
    capabilityTarget: 'native',
  })

  if (!drumPortable.supported || !drumMetadata.supported) {
    throw new Error([...(!drumPortable.supported ? drumPortable.reasons : []), ...(!drumMetadata.supported ? drumMetadata.reasons : [])].join('\n'))
  }

  expect(drumMetadata.instrumentRegionSources?.map(({ sourceAssetKey }) => sourceAssetKey)).toEqual(
    drumMetadata.assets.map(({ sourceAssetKey }) => sourceAssetKey ?? ''),
  )
  expect(drumMetadata.instrumentRegionSources?.map(({ buffer }) => buffer.getChannelData(0)[0])).toEqual([
    new Float32Array([0.2])[0],
    new Float32Array([-0.8])[0],
  ])
  expect(drumMetadata.assets.map(({ asset }) => asset.frameCount)).toEqual([24_000, 24_000])
  expect(drumMetadata.assets.every(({ pcm, transferables }) => pcm === undefined && transferables.length === 0)).toBe(true)
  expect(drumPortable.assets[0]?.pcm?.planes[0]?.[0]).toBe(new Float32Array([0.2])[0])
  expect(drumPortable.assets[1]?.pcm?.planes[0]?.[0]).toBe(new Float32Array([-0.8])[0])
  expect(drumPortable.assets.every(({ transferables, pcm }) => transferables[0] === pcm?.planes[0]?.buffer)).toBe(true)

  const granularBuffer = new TestAudioBuffer([new Float32Array(24_000).fill(0.4)], 48_000)

  const granularInput: PortableExportSnapshotInput = {
    ...drumInput,
    fx: {
      masterFxInstances: [],
      trackFx: {
        'track-1': {
          instances: [],
          instrument: { kind: 'granular', instanceId: 'granular-1', params: granularParams },
          granularBuffer: { assetKey: sample.assetKey, buffer: granularBuffer, sourceStartFrame: 12_000 },
        },
      },
    },
  }

  const granular = compilePortableExportSnapshot({
    ...granularInput,
    instrumentRegionMode: 'metadata',
    capabilityTarget: 'native',
  })

  if (!granular.supported) throw new Error(granular.reasons.join('\n'))
  expect(granular.instrumentRegionSources?.map(({ sourceAssetKey }) => sourceAssetKey)).toEqual([
    granular.assets[0]?.sourceAssetKey ?? '',
  ])
  expect(granular.instrumentRegionSources?.[0]?.buffer).toBe(granularBuffer)
  const granularPortable = compilePortableExportSnapshot(granularInput)

  if (!granularPortable.supported) throw new Error(granularPortable.reasons.join('\n'))
  const granularPcm = granularPortable.assets[0]?.pcm
  const granularPlane = granularPcm?.planes[0]
  const granularTransferable = granularPortable.assets[0]?.transferables[0]

  if (!granularPcm || !granularPlane || !granularTransferable) {
    throw new Error('Expected granular portable PCM and transferable plane.')
  }

  expect(granularPlane[0]).toBe(new Float32Array([0.4])[0])
  expect(granularTransferable === granularPlane.buffer).toBe(true)
  expect(granular.graph.nodes.find((node) => node.id === 'track-1')?.instrument).toMatchObject({
    kind: 'granular',
    assetId: granular.assets[0]?.asset.assetId,
  })
})

test('rejects metadata-mode instrument dimensions conflicting with a registered asset', () => {
  const sample: SamplerZone['sample'] = {
    assetKey: 'localized-key',
    url: 'https://samples.example/source.wav',
    sourceKind: 'url',
    source: { durationSec: 1, sampleRate: 48_000, channelCount: 1 },
  }

  const params: SamplerParams = {
    ...createDefaultSamplerParams(),
    zones: [{
      id: 'zone-conflict',
      sample,
      keyLow: 0,
      keyHigh: 127,
      velocityLow: 1,
      velocityHigh: 127,
      rootNote: 60,
      tuneCents: 0,
      gain: 1,
      pan: 0,
      roundRobinGroup: 0,
      roundRobinIndex: 0,
      playbackMode: 'one-shot',
      startSec: 0,
      endSec: 1,
      crossfadeSec: 0,
      chokeGroup: 0, envelopeMode: 'gate' as const,
    }],
  }

  const fx: ExportFx = {
    masterFxInstances: [],
    trackFx: {
      'track-1': {
        instances: [],
        instrument: { kind: 'sampler', instanceId: 'sampler-1', params },
        samplerBuffers: new Map([['zone-conflict', {
          buffer: new TestAudioBuffer([floats([0.25, -0.25, 0.75, -0.75])], 48_000),
          sourceStartFrame: 0,
        }]]),
      },
    },
  }

  const localizedFx = localizeInstrumentFx(fx)

  const localizedKey = localizedFx?.trackFx?.['track-1']?.instrument?.kind === 'sampler'
    ? localizedFx.trackFx['track-1'].instrument.params.zones[0]?.sample.assetKey
    : undefined

  if (!localizedKey) throw new Error('Expected localized sampler region key.')

  const result = compilePortableExportSnapshot({
    tracks: [track([clip({
      sourceAssetKey: localizedKey,
      buffer: new TestAudioBuffer([new Float32Array(100)], 48_000),
    })], { kind: 'instrument' })],
    bpm: 120,
    range: { mode: 'custom', startSec: 0, endSec: 1 },
    sampleRateHz: 48_000,
    revision: 1,
    epoch: 1,
    firstSequence: 1,
    fx,
    metadataSourceAssets: [{
      sourceAssetKey: localizedKey,
      frameCount: 100,
      sampleRateHz: 48_000,
      channelCount: 1,
    }],
    allowInstruments: true,
    instrumentRegionMode: 'metadata',
    capabilityTarget: 'native',
  })

  expect(result).toMatchObject({
    supported: false,
    reasons: [`Instrument region "${localizedKey}" resolves inconsistently.`],
  })

  const sharedParams: SamplerParams = {
    ...params,
    zones: [
      params.zones[0],
      { ...params.zones[0], id: 'zone-shared' },
    ].filter((zone): zone is SamplerZone => zone !== undefined),
  }

  const shared = compilePortableExportSnapshot({
    tracks: [track([clip({ midi: { wave: 'sine', notes: [] } })], { kind: 'instrument' })],
    bpm: 120,
    range: { mode: 'custom', startSec: 0, endSec: 1 },
    sampleRateHz: 48_000,
    revision: 1,
    epoch: 1,
    firstSequence: 1,
    fx: {
      masterFxInstances: [],
      trackFx: {
        'track-1': {
          instances: [],
          instrument: { kind: 'sampler', instanceId: 'sampler-shared', params: sharedParams },
          samplerBuffers: new Map([
            ['zone-conflict', {
              buffer: new TestAudioBuffer([floats([0.1, 0.2, 0.3, 0.4])], 48_000),
              sourceStartFrame: 0,
            }],
            ['zone-shared', {
              buffer: new TestAudioBuffer([
                floats([0.5, 0.6, 0.7, 0.8]),
                floats([-0.5, -0.6, -0.7, -0.8]),
              ], 48_000),
              sourceStartFrame: 0,
            }],
          ]),
        },
      },
    },
    allowInstruments: true,
    instrumentRegionMode: 'metadata',
    capabilityTarget: 'native',
  })

  expect(shared).toMatchObject({
    supported: false,
    reasons: [expect.stringMatching(/^Instrument region ".+" resolves inconsistently\.$/)],
  })
})

test('rebases custom-range events to the Worker render origin', () => {
  const result = compilePortableExportSnapshot({
    tracks: [track([clip({ startSec: 2, duration: 1 })])],
    bpm: 120,
    range: { mode: 'custom', startSec: 2, endSec: 3 },
    sampleRateHz: 48_000,
    revision: 1,
    epoch: 1,
    firstSequence: 1,
  })

  if (!result.supported) throw new Error(result.reasons.join('\n'))
  expect(result.events).toEqual([
    expect.objectContaining({
      startFrame: 0,
      stopFrame: 4,
    }),
  ])
})

test('uses pre-rendered Stretch PCM as the only portable source asset', () => {
  const source = clip({
    audioWarp: { enabled: true, mode: 'stretch', sourceBpm: 120 },
  })

  const sourceBuffer = source.buffer

  if (!sourceBuffer) throw new Error('Expected hydrated source buffer.')

  const planes = [
    floats([0.5, 0.25, 0, -0.25]),
    floats([-0.5, -0.25, 0, 0.25]),
  ]

  const prepared: PortablePreparedStretchAsset = {
    clipId: source.id,
    sourceAssetKey: source.sourceAssetKey,
    sourceDurationSec: sourceBuffer.duration,
    projectGeneration: 7,
    projectAssetId: 'portable-stretch:7:clip-1',
    portableAssetId: 'portable-stretch:7:clip-1',
    asset: {
      version: audioCoreContractVersion,
      assetId: 'portable-stretch:7:clip-1',
      frameCount: 4,
      sampleRateHz: 48_000,
      channelCount: 2,
    },
    pcm: { frameCount: 4, planes },
    transferables: planes.map((plane) => plane.buffer),
    timelineStartSec: 0,
    timelineDurationSec: 4 / 48_000,
    sourceStartSec: 0,
  }

  const result = compilePortableExportSnapshot({
    tracks: [track([source])],
    bpm: 120,
    range: { mode: 'custom', startSec: 0, endSec: 1 },
    sampleRateHz: 48_000,
    revision: 1,
    epoch: 1,
    firstSequence: 1,
    projectGeneration: 7,
    preparedStretchAssets: [prepared],
  })

  if (!result.supported) throw new Error(result.reasons.join('\n'))
  expect(result.assets).toEqual([prepared])
  expect(result.events).toEqual([
    expect.objectContaining({
      assetId: 'portable-stretch:7:clip-1',
      startFrame: 0,
      stopFrame: 4,
      sourceOffsetFrame: 0,
      sourceFrameCount: 4,
    }),
  ])
})

test('keeps raw and prepared assets distinct when clips share a source key', () => {
  const raw = clip({ id: 'clip-raw', startSec: 0 })

  const stretch = clip({
    id: 'clip-stretch',
    startSec: 0.5,
    duration: 4 / 48_000,
    audioWarp: { enabled: true, mode: 'stretch', sourceBpm: 120 },
  })

  const preparedPlanes = [
    floats([0.5, 0.25, 0, -0.25]),
    floats([-0.5, -0.25, 0, 0.25]),
  ]

  const prepared: PortablePreparedStretchAsset = {
    clipId: stretch.id,
    sourceAssetKey: stretch.sourceAssetKey,
    sourceDurationSec: 4 / 48_000,
    projectGeneration: 7,
    projectAssetId: 'portable-stretch:7:clip-stretch',
    portableAssetId: 'portable-stretch:7:clip-stretch',
    asset: {
      version: audioCoreContractVersion,
      assetId: 'portable-stretch:7:clip-stretch',
      frameCount: 4,
      sampleRateHz: 48_000,
      channelCount: 2,
    },
    pcm: {
      frameCount: 4,
      planes: preparedPlanes,
    },
    transferables: preparedPlanes.map((plane) => plane.buffer),
    timelineStartSec: stretch.startSec,
    timelineDurationSec: 4 / 48_000,
    sourceStartSec: 0,
  }

  const result = compilePortableExportSnapshot({
    tracks: [track([raw, stretch])],
    bpm: 120,
    range: { mode: 'custom', startSec: 0, endSec: 1 },
    sampleRateHz: 48_000,
    revision: 1,
    epoch: 1,
    firstSequence: 1,
    projectGeneration: 7,
    preparedStretchAssets: [prepared],
  })

  if (!result.supported) throw new Error(result.reasons.join('\n'))
  expect(result.assets.map((entry) => entry.asset.assetId)).toEqual([
    'portable-export:source-a',
    'portable-stretch:7:clip-stretch',
  ])
  expect(result.events.map((event) => event.assetId)).toEqual([
    'portable-export:source-a',
    'portable-stretch:7:clip-stretch',
  ])
})

test('returns typed diagnostics when offline Stretch assets are absent or stale', () => {
  const source = clip({
    audioWarp: { enabled: true, mode: 'stretch', sourceBpm: 120 },
  })

  const missing = compile([track([source])])
  expect(missing).toMatchObject({
    supported: false,
    diagnostics: [{
      code: 'stretch-prepared-asset-required',
      clipId: 'clip-1',
    }],
  })
  expect(compile([track([clip({
    audioWarp: { enabled: true, mode: 'repitch', sourceBpm: 120 },
  })])])).toMatchObject({
    supported: false,
    diagnostics: [{
      code: 'warp-mode-unsupported',
      clipId: 'clip-1',
      message: 'clip-1: repitch warp is not supported by portable export.',
    }],
  })

  const sourceBuffer = source.buffer

  if (!sourceBuffer) throw new Error('Expected hydrated source buffer.')
  const plane = floats([0, 0.25, -0.5, 1])

  const stale = compilePortableExportSnapshot({
    tracks: [track([source])],
    bpm: 120,
    range: { mode: 'custom', startSec: 0, endSec: 1 },
    sampleRateHz: 48_000,
    revision: 1,
    epoch: 1,
    firstSequence: 1,
    projectGeneration: 8,
    preparedStretchAssets: [{
      clipId: source.id,
      sourceAssetKey: source.sourceAssetKey,
      sourceDurationSec: sourceBuffer.duration,
      projectGeneration: 7,
      projectAssetId: 'portable-stretch:7:clip-1',
      portableAssetId: 'portable-stretch:7:clip-1',
      asset: {
        version: audioCoreContractVersion,
        assetId: 'portable-stretch:7:clip-1',
        frameCount: 4,
        sampleRateHz: 48_000,
        channelCount: 1,
      },
      pcm: { frameCount: 4, planes: [plane] },
      transferables: [plane.buffer],
      timelineStartSec: 0,
      timelineDurationSec: 4 / 48_000,
      sourceStartSec: 0,
    }],
  })

  expect(stale).toMatchObject({
    supported: false,
    diagnostics: [{
      code: 'stretch-asset-stale-generation',
      clipId: 'clip-1',
    }],
  })
})

test('projects fixture-proven processors for offline export while rejecting unsupported instrument state', () => {
  const source = track([clip()])

  const result = compilePortableExportSnapshot({
    tracks: [source],
    bpm: 120,
    range: { mode: 'custom', startSec: 0, endSec: 1 },
    sampleRateHz: 48_000,
    revision: 1,
    epoch: 1,
    firstSequence: 1,
    fx: {
      masterFxInstances: [],
      trackFx: {
        'track-1': {
          instances: [
            {
              id: 'portable-saturator',
              kind: 'saturator',
              params: { ...createDefaultSaturatorParams(), driveDb: 12 },
            },
            {
              id: 'portable-eq',
              kind: 'eq',
              params: { ...createDefaultEqParams(), channelMode: 'mono' },
            },
            {
              id: 'portable-chorus',
              kind: 'chorus',
              params: { version: 1, state: createDefaultChorusParams() },
            },
            {
              id: 'portable-flanger',
              kind: 'flanger',
              params: { version: 1, state: createDefaultFlangerParams() },
            },
            {
              id: 'portable-phaser',
              kind: 'phaser',
              params: { version: 1, state: createDefaultPhaserParams() },
            },
            {
              id: 'portable-tremolo',
              kind: 'tremolo',
              params: { version: 1, state: createDefaultTremoloParams() },
            },
            {
              id: 'portable-autopan',
              kind: 'autopan',
              params: { version: 1, state: createDefaultAutoPanParams() },
            },
            {
              id: 'portable-ensemble',
              kind: 'ensemble',
              params: { version: 1, state: createDefaultEnsembleParams() },
            },
            {
              id: 'portable-gate',
              kind: 'gate',
              params: { version: 1, state: { ...createDefaultGateParams(), lookaheadMs: 1 } },
            },
            {
              id: 'portable-compressor',
              kind: 'compressor',
              params: createDefaultCompressorParams(),
            },
            {
              id: 'portable-limiter',
              kind: 'limiter',
              params: { version: 1, state: createDefaultLimiterParams() },
            },
          ],
        },
      },
    },
  })

  expect(result.supported).toBe(true)

  if (!result.supported) throw new Error(result.reasons.join('\n'))
  expect(result.graph.nodes.find((node) => node.id === 'track-1')?.processorOrder.map((processor) => [
    processor.kind,
    processor.latencyFrames,
    processor.tailFrames,
  ])).toEqual([
    ['saturator', 3, 0], // Hi-Quality is on for a new Saturator
    ['eq', 3, 0], // Hi-Quality is on for a new EQ
    ['chorus', 0, 768],
    ['flanger', 0, 1_080],
    ['phaser', 0, 48],
    ['tremolo', 0, 0],
    ['autopan', 0, 0],
    ['ensemble', 0, 1_152],
    ['gate', 48, 0],
    ['compressor', 0, 0],
    ['limiter', 144, 0],
  ])
  expect(result.graph.nodes.find((node) => node.id === 'track-1')?.processorOrder[1]?.parameterTargets).toHaveLength(50)

  const unsupported = compilePortableExportSnapshot({
    tracks: [source],
    bpm: 120,
    range: { mode: 'custom', startSec: 0, endSec: 1 },
    sampleRateHz: 48_000,
    revision: 1,
    epoch: 1,
    firstSequence: 1,
    fx: {
      masterFxInstances: [],
      trackFx: {
        'track-1': {
          instances: [
            {
              id: 'unsupported-delay',
              kind: 'delay',
              params: createDefaultDelayParams(),
            },
            {
              id: 'unsupported-reverb',
              kind: 'reverb',
              params: createDefaultReverbParams(),
            },
          ],
          synth: createDefaultSynthParams(),
        },
      },
    },
  })

  expect(unsupported).toEqual({
    supported: false,
    reasons: [
      'track-1: instrument state is not supported by the portable core.',
    ],
    diagnostics: [],
  })
})

test('reports portable support rejections without emitting a partial snapshot', () => {
  const result = compilePortableExportSnapshot({
    tracks: [
      track([clip({ id: 'warped', audioWarp: { enabled: true, mode: 'repitch', sourceBpm: 120 } })], { volume: 0.5 }),
      track([clip({ id: 'midi', midi: { wave: 'sine', notes: [] } })], { id: 'instrument', kind: 'instrument' }),
      track([clip({ id: 'routed' })], { id: 'routed-track', outputTargetId: 'track-1' }),
    ],
    bpm: 120,
    range: { mode: 'custom', startSec: 0, endSec: 1 },
    sampleRateHz: 48_000,
    revision: 1,
    epoch: 1,
    firstSequence: 1,
    hasExternalPlugins: true,
  })

  expect(result).toEqual({
    supported: false,
    reasons: [
      'Live external plugins must be frozen or bypassed before portable export.',
      'warped: repitch warp is not supported by portable export.',
      'instrument: instrument tracks are not supported.',
    ],
    diagnostics: [{
      code: 'warp-mode-unsupported',
      clipId: 'warped',
      message: 'warped: repitch warp is not supported by portable export.',
    }],
  })
})

test('rejects graphs that exceed aggregate audio-core processor capacity', () => {
  const tracks = Array.from({ length: 17 }, (_, index) => track([], {
    id: `track-${index}`,
    name: `Track ${index}`,
  }))

  const result = compilePortableExportSnapshot({
    tracks,
    bpm: 120,
    range: { mode: 'custom', startSec: 0, endSec: 1 },
    sampleRateHz: 48_000,
    revision: 1,
    epoch: 1,
    firstSequence: 1,
    fx: {
      masterVolume: 1,
      masterFxInstances: [],
      trackFx: Object.fromEntries(tracks.map((sourceTrack) => [sourceTrack.id, {
        instances: Array.from({ length: 31 }, (_, index) => ({
          id: `${sourceTrack.id}:utility-${index}`,
          kind: 'utility' satisfies 'utility',
          params: { version: 1, state: createDefaultUtilityParams() },
        })),
      }])),
    },
  })

  expect(result).toEqual({
    supported: false,
    reasons: ['The portable core supports at most 512 aggregate graph processors.'],
    diagnostics: [],
  })
})

test('reports the total output latency of the exact graph it compiled', () => {
  const source = track([clip()])

  const limiterFx: ExportFx = {
    masterFxInstances: [{ id: 'master-limiter', kind: 'limiter', params: { version: 1, state: createDefaultLimiterParams() } }],
    trackFx: {},
  }

  const compileLatency = (patch: Partial<PortableExportSnapshotInput>) => {
    const result = compilePortableExportSnapshot({
      tracks: [source],
      bpm: 120,
      range: { mode: 'custom', startSec: 0, endSec: 1 },
      sampleRateHz: 48_000,
      revision: 1,
      epoch: 1,
      firstSequence: 1,
      ...patch,
    })

    if (!result.supported) throw new Error(result.reasons.join(' '))

    return result.graphLatencyFrames
  }

  expect(compileLatency({})).toBe(0)
  expect(compileLatency({ fx: limiterFx })).toBe(144)
  expect(compileLatency({ fx: limiterFx, externalLatencyFrames: new Map([['track-1', 100]]) })).toBe(244)
  expect(compileLatency({
    fx: limiterFx,
    mixerGraph: resolveExportMixerGraph({ tracks: [source], fx: { masterFxInstances: [], trackFx: {} } }),
  })).toBe(0)
})
