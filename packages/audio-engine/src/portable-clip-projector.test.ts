import { expect, test } from 'bun:test'
import { audioCoreContractVersion, type AudioAssetRef } from '../../audio-core-contract/src/index'
import type { Clip, Track } from '@daw-browser/timeline-core/types'
import { projectPortableClipEvents } from './portable-clip-projector'
import type { PortablePreparedStretchAsset } from './portable-stretch-preparation'

const asset: AudioAssetRef = {
  version: audioCoreContractVersion,
  assetId: 'asset:one',
  frameCount: 240_000,
  sampleRateHz: 48_000,
  channelCount: 1,
}

const clip = (overrides: Partial<Clip> = {}): Clip => ({
  id: 'clip-1',
  name: 'clip-1',
  startSec: 2,
  duration: 4,
  color: '#fff',
  sourceAssetKey: 'source-1',
  bufferOffsetSec: 1,
  gain: 0.5,
  fades: {
    fadeInSec: 1,
    fadeOutSec: 1,
    fadeInCurve: 0,
    fadeOutCurve: 0,
  },
  ...overrides,
})

const project = (
  clips: readonly Clip[],
  trackOverrides: Partial<Track> = {},
) => projectPortableClipEvents({
  tracks: [{
    id: 'track-1',
    name: 'track-1',
    volume: 1,
    clips: [...clips],
    ...trackOverrides,
  }],
  assets: new Map([['source-1', asset]]),
  bpm: 120,
  sampleRateHz: 48_000,
  rangeStartSec: 0,
  rangeEndSec: 10,
  epoch: 3,
  firstSequence: 9,
})

const preparedStretchPlane = new Float32Array(192_000)

const preparedStretch: PortablePreparedStretchAsset = {
  clipId: 'clip-1',
  sourceAssetKey: 'source-1',
  sourceDurationSec: 5,
  projectGeneration: 7,
  projectAssetId: 'portable-stretch:7:clip-1',
  portableAssetId: 'portable-stretch:7:clip-1',
  asset: {
    version: audioCoreContractVersion,
    assetId: 'portable-stretch:7:clip-1',
    frameCount: 192_000,
    sampleRateHz: 48_000,
    channelCount: 1,
  },
  pcm: { frameCount: 192_000, planes: [preparedStretchPlane] },
  transferables: [preparedStretchPlane.buffer],
  timelineStartSec: 2,
  timelineDurationSec: 4,
  sourceStartSec: 0,
}

test('projects raw audio clips with source offsets and linear fades', () => {
  expect(project([clip()])).toEqual({
    supported: true,
    events: [{
      version: audioCoreContractVersion,
      epoch: 3,
      sequence: 9,
      sourceNodeId: 'track-1',
      assetId: 'asset:one',
      startFrame: 96_000,
      stopFrame: 288_000,
      sourceOffsetFrame: 48_000,
      sourceFrameCount: 192_000,
      gain: 0.5,
      fadeInStartFrame: 96_000,
      fadeInEndFrame: 144_000,
      fadeOutStartFrame: 240_000,
      fadeOutEndFrame: 288_000,
    }],
  })
})

test('projects curved fades with canonical fields and preserves full anchors when spanning', () => {
  const curved = clip({
    fades: {
      fadeInSec: 1,
      fadeOutSec: 1,
      fadeInCurve: 0.75,
      fadeOutCurve: -0.5,
      fadeInCurvePosition: 0.25,
      fadeOutCurvePosition: 0.8,
    },
  })

  expect(project([curved])).toMatchObject({
    supported: true,
    events: [{
      fadeInStartFrame: 96_000,
      fadeInEndFrame: 144_000,
      fadeOutStartFrame: 240_000,
      fadeOutEndFrame: 288_000,
      fadeInCurve: 0.75,
      fadeInCurvePosition: 0.25,
      fadeOutCurve: -0.5,
      fadeOutCurvePosition: 0.8,
    }],
  })
  expect(projectPortableClipEvents({
    tracks: [{ id: 'track-1', name: 'track-1', volume: 1, clips: [curved] }],
    assets: new Map([['source-1', asset]]),
    bpm: 120,
    sampleRateHz: 48_000,
    rangeStartSec: 0,
    rangeEndSec: 10,
    emitStartFrame: { start: 144_000, end: 192_000 },
    epoch: 1,
    firstSequence: 1,
  })).toMatchObject({
    supported: true,
    events: [{
      startFrame: 144_000,
      fadeInStartFrame: 96_000,
      fadeInEndFrame: 144_000,
      fadeOutStartFrame: 240_000,
      fadeOutEndFrame: 288_000,
      fadeInCurve: 0.75,
      fadeInCurvePosition: 0.25,
      fadeOutCurve: -0.5,
      fadeOutCurvePosition: 0.8,
    }],
  })
})

test('keeps source events invariant under mixer and routing changes', () => {
  const baseline = project([clip()])

  const mixed = project([clip()], {
    volume: 0.5,
    muted: true,
    soloed: true,
    channelRole: 'track',
    groupId: 'group-1',
    outputTargetId: 'group-1',
    sends: [{ targetId: 'return-1', amount: 0.25, tap: 'pre-fader' }],
  })

  expect(mixed).toEqual(baseline)
})

test('uses the existing timeline time map for a scheduling range', () => {
  expect(projectPortableClipEvents({
    tracks: [{
      id: 'track-1',
      name: 'track-1',
      volume: 1,
      clips: [clip()],
    }],
    assets: new Map([['source-1', asset]]),
    bpm: 120,
    sampleRateHz: 48_000,
    rangeStartSec: 3,
    rangeEndSec: 4,
    epoch: 1,
    firstSequence: 1,
  })).toMatchObject({
    supported: true,
    events: [{
      startFrame: 144_000,
      stopFrame: 192_000,
      sourceOffsetFrame: 96_000,
      sourceFrameCount: 48_000,
    }],
  })
})

test('skips clips outside the requested range without consuming source sequences', () => {
  const outside = clip({ id: 'outside', startSec: 0, duration: 1 })
  const inRange = clip({ id: 'in-range', startSec: 3, duration: 1 })
  expect(projectPortableClipEvents({
    tracks: [{
      id: 'track-1',
      name: 'track-1',
      volume: 1,
      clips: [outside, inRange],
    }],
    assets: new Map([['source-1', asset]]),
    bpm: 120,
    sampleRateHz: 48_000,
    rangeStartSec: 3,
    rangeEndSec: 4,
    epoch: 1,
    firstSequence: 9,
  })).toMatchObject({
    supported: true,
    events: [{
      sequence: 9,
      sourceNodeId: 'track-1',
      startFrame: 144_000,
      stopFrame: 192_000,
    }],
  })
})

test('supports a schedule with no clips in the requested range', () => {
  expect(projectPortableClipEvents({
    tracks: [{
      id: 'track-1',
      name: 'track-1',
      volume: 1,
      clips: [clip({ startSec: 0, duration: 1 })],
    }],
    assets: new Map([['source-1', asset]]),
    bpm: 120,
    sampleRateHz: 48_000,
    rangeStartSec: 3,
    rangeEndSec: 4,
    epoch: 1,
    firstSequence: 9,
  })).toEqual({
    supported: true,
    events: [],
  })
})

test('assigns unique monotonic sequences across loop slices', () => {
  const result = projectPortableClipEvents({
    tracks: [{
      id: 'track-1',
      name: 'track-1',
      volume: 1,
      clips: [clip({ startSec: 0, duration: 1 })],
    }],
    assets: new Map([['source-1', asset]]),
    bpm: 120,
    sampleRateHz: 48_000,
    rangeStartSec: 0,
    rangeEndSec: 3,
    epoch: 1,
    firstSequence: 20,
    includeStableIdentity: true,
    loop: { loopEnabled: true, loopStartSec: 0, loopEndSec: 1 },
  })

  expect(result.supported).toBe(true)

  if (!result.supported) throw new Error('Expected loop projection to be supported.')
  expect(result.events.map((event) => event.sequence)).toEqual([20, 21, 22])
  expect(result.events.map((event) => event.startFrame)).toEqual([0, 48_000, 96_000])
  expect(new Set(result.events.map((event) => event.sourceIdentity)).size).toBe(3)
})

test('projects a spanning clip from the requested window boundary', () => {
  expect(projectPortableClipEvents({
    tracks: [{
      id: 'track-1',
      name: 'track-1',
      volume: 1,
      clips: [clip()],
    }],
    assets: new Map([['source-1', asset]]),
    bpm: 120,
    sampleRateHz: 48_000,
    rangeStartSec: 0,
    rangeEndSec: 10,
    emitStartFrame: { start: 144_000, end: 192_000 },
    epoch: 1,
    firstSequence: 1,
  })).toMatchObject({
    supported: true,
    events: [{
      startFrame: 144_000,
      stopFrame: 288_000,
      sourceOffsetFrame: 96_000,
      sourceFrameCount: 144_000,
    }],
  })
})

test('projects only exact pre-rendered Stretch metadata through the existing time map', () => {
  expect(projectPortableClipEvents({
    tracks: [{
      id: 'track-1',
      name: 'track-1',
      volume: 1,
      clips: [clip({ audioWarp: { enabled: true, mode: 'stretch', sourceBpm: 120 } })],
    }],
    assets: new Map([['source-1', asset]]),
    preparedStretchAssets: new Map([['clip-1', preparedStretch]]),
    projectGeneration: 7,
    warpContext: 'offline',
    bpm: 120,
    sampleRateHz: 48_000,
    rangeStartSec: 3,
    rangeEndSec: 4,
    epoch: 1,
    firstSequence: 1,
  })).toMatchObject({
    supported: true,
    events: [{
      assetId: 'portable-stretch:7:clip-1',
      startFrame: 144_000,
      stopFrame: 192_000,
      sourceOffsetFrame: 48_000,
      sourceFrameCount: 48_000,
    }],
  })
})

test('rejects pre-rendered Stretch PCM that would require portable resampling', () => {
  const plane = new Float32Array(176_400)

  const mismatched: PortablePreparedStretchAsset = {
    ...preparedStretch,
    asset: {
      ...preparedStretch.asset,
      frameCount: plane.length,
      sampleRateHz: 44_100,
    },
    pcm: { frameCount: plane.length, planes: [plane] },
    transferables: [plane.buffer],
  }

  expect(projectPortableClipEvents({
    tracks: [{
      id: 'track-1',
      name: 'track-1',
      volume: 1,
      clips: [clip({ audioWarp: { enabled: true, mode: 'stretch', sourceBpm: 120 } })],
    }],
    assets: new Map(),
    preparedStretchAssets: new Map([['clip-1', mismatched]]),
    projectGeneration: 7,
    warpContext: 'offline',
    bpm: 120,
    sampleRateHz: 48_000,
    rangeStartSec: 0,
    rangeEndSec: 10,
    epoch: 1,
    firstSequence: 1,
  })).toEqual({
    supported: false,
    reasons: [
      'clip-1: pre-rendered Stretch audio must match the portable session sample rate.',
    ],
    diagnostics: [{
      code: 'stretch-invalid-sample-rate',
      clipId: 'clip-1',
      message: 'clip-1: pre-rendered Stretch audio must match the portable session sample rate.',
    }],
  })
})

test('rejects a pre-rendered session asset from a stale generation', () => {
  expect(projectPortableClipEvents({
    tracks: [{
      id: 'track-1',
      name: 'track-1',
      volume: 1,
      clips: [clip({ audioWarp: { enabled: true, mode: 'stretch', sourceBpm: 120 } })],
    }],
    assets: new Map(),
    preparedStretchAssets: new Map([['clip-1', preparedStretch]]),
    projectGeneration: 8,
    warpContext: 'realtime',
    bpm: 120,
    sampleRateHz: 48_000,
    rangeStartSec: 0,
    rangeEndSec: 10,
    epoch: 1,
    firstSequence: 1,
  })).toEqual({
    supported: false,
    reasons: [
      'clip-1: pre-rendered Stretch asset belongs to a stale project generation.',
    ],
    diagnostics: [{
      code: 'stretch-asset-stale-generation',
      clipId: 'clip-1',
      message: 'clip-1: pre-rendered Stretch asset belongs to a stale project generation.',
    }],
  })
})

test('rejects realtime Stretch without silently scheduling the raw asset', () => {
  expect(project([
    clip({ audioWarp: { enabled: true, mode: 'stretch', sourceBpm: 120 } }),
  ])).toEqual({
    supported: false,
    reasons: [
      'clip-1: realtime Stretch warp is not supported by the portable core.',
    ],
    diagnostics: [{
      code: 'stretch-realtime-unsupported',
      clipId: 'clip-1',
      message: 'clip-1: realtime Stretch warp is not supported by the portable core.',
    }],
  })
})

test('reports unsupported project features without producing a partial schedule', () => {
  expect(project([
    clip({ audioWarp: { enabled: true, mode: 'repitch', sourceBpm: 120 } }),
    clip({
      id: 'clip-2',
      fades: {
        fadeInSec: 1,
        fadeOutSec: 0,
        fadeInCurve: 0.5,
        fadeOutCurve: 0,
      },
    }),
  ])).toEqual({
    supported: false,
    reasons: [
      'clip-1: realtime repitch warp is not supported by the portable core.',
    ],
    diagnostics: [{
      code: 'warp-mode-unsupported',
      clipId: 'clip-1',
      message: 'clip-1: realtime repitch warp is not supported by the portable core.',
    }],
  })
})

// A 45 s clip of a 44.1 kHz asset (1_984_500 frames) refreshed at raw 1_201_536 and cut at 1_440_000: the cursor reaches
// asset frame 1_323_000, so the continuation may read the 661_500 frames the asset has left and no more.
test('a continuation of a mixed-rate event stays within the asset', () => {
  const projection = projectPortableClipEvents({
    tracks: [{ id: 'track-1', name: 'track-1', volume: 1, clips: [clip({ startSec: 0, duration: 45, bufferOffsetSec: 0, fades: undefined })] }],
    assets: new Map([['source-1', { ...asset, frameCount: 1_984_500, sampleRateHz: 44_100 }]]),
    bpm: 120,
    sampleRateHz: 48_000,
    rangeStartSec: 1_201_536 / 48_000,
    rangeEndSec: 60,
    emitStartFrame: { start: 1_440_000, end: Infinity },
    epoch: 1,
    firstSequence: 1,
  })

  expect(projection.supported && projection.events.map((event) => event.sourceOffsetFrame + event.sourceFrameCount)).toEqual([1_984_500])
})

// The renderer reads asset frames at asset rate / session rate per output frame, so a continuation's cursor at the cut is
// the elapsed output frames times that ratio, not a share of the rounded source frame count: 80_000 output frames of a
// 44.1 kHz asset on a 48 kHz session are exactly 73_500 asset frames.
test('continues an event from the cut at the renderer\'s asset rate', () => {
  expect(projectPortableClipEvents({
    tracks: [{ id: 'track-1', name: 'track-1', volume: 1, clips: [clip({ startSec: 0, duration: 3.3333, bufferOffsetSec: 0, fades: undefined })] }],
    assets: new Map([['source-1', { ...asset, frameCount: 150_000, sampleRateHz: 44_100 }]]),
    bpm: 120,
    sampleRateHz: 48_000,
    rangeStartSec: 0,
    rangeEndSec: 10,
    emitStartFrame: { start: 80_000, end: Infinity },
    epoch: 1,
    firstSequence: 1,
  })).toMatchObject({
    supported: true,
    events: [{ startFrame: 80_000, stopFrame: 159_998, sourceOffsetFrame: 73_500, sourceOffsetFraction: 0, sourceFrameCount: 73_499 }],
  })
})

test('a clip that overlaps the window by less than a frame has nothing to play and is not an error', () => {
  expect(projectPortableClipEvents({
    tracks: [{ id: 'track-1', name: 'track-1', volume: 1, clips: [clip({ startSec: 2, duration: 4 })] }],
    assets: new Map([['source-1', asset]]),
    bpm: 120,
    sampleRateHz: 48_000,
    rangeStartSec: 5.999_99,
    rangeEndSec: 10,
    epoch: 1,
    firstSequence: 9,
  })).toEqual({ supported: true, events: [] })
})

const wideAsset: AudioAssetRef = { ...asset, assetId: 'asset:wide', channelCount: 3 }

const degrading = (clips: readonly Clip[]) => projectPortableClipEvents({
  tracks: [{ id: 'track-1', name: 'track-1', volume: 1, clips: [...clips] }],
  assets: new Map([['source-1', asset], ['wide', wideAsset]]),
  bpm: 120,
  sampleRateHz: 48_000,
  rangeStartSec: 0,
  rangeEndSec: 10,
  epoch: 3,
  firstSequence: 9,
  degradeBadClips: true,
})

test('a live playback projection leaves out a clip it cannot play, names it, and still projects the others', () => {
  const result = degrading([
    clip(),
    clip({ id: 'clip-lost', sourceAssetKey: 'never-registered' }),
    clip({ id: 'clip-wide', sourceAssetKey: 'wide' }),
  ])

  expect(result.supported).toBeTrue()

  if (!result.supported) return
  expect(result.events.map((event) => event.sequence)).toEqual([9])
  expect(result.unplayable).toEqual([
    { id: 'clip-lost', reason: 'source asset is not registered.' },
    { id: 'clip-wide', reason: 'only mono and stereo assets are supported.' },
  ])
})

test('a looped live projection names a bad clip once, however many loop slices it appears in', () => {
  const result = projectPortableClipEvents({
    tracks: [{ id: 'track-1', name: 'track-1', volume: 1, clips: [clip({ id: 'clip-lost', sourceAssetKey: 'never-registered' })] }],
    assets: new Map(),
    bpm: 120,
    sampleRateHz: 48_000,
    rangeStartSec: 0,
    rangeEndSec: 10,
    epoch: 3,
    firstSequence: 9,
    loop: { loopEnabled: true, loopStartSec: 2, loopEndSec: 4 },
    degradeBadClips: true,
  })

  expect(result).toEqual({ supported: true, events: [], unplayable: [{ id: 'clip-lost', reason: 'source asset is not registered.' }] })
})

test('a projection that did not ask to degrade still fails on a clip it cannot play, as export needs', () => {
  expect(project([clip({ sourceAssetKey: 'never-registered' })])).toMatchObject({ supported: false })
})
