import { describe, expect, it } from 'bun:test'
import type { ExternalSidechainRoute } from '@daw-browser/timeline-core/types'
import { retempoClip } from '@daw-browser/timeline-core/retempo'
import {
  applyTrackFreezes,
  deriveFrozenTrackClips,
  freezeTailClipId,
  isFreezeTempoOutsideQuality,
} from './apply-track-freezes'
import { makeClip, makeEnvelope, makeFreeze, makeMidiClip, makeTrack, makeUtilityInstance, RENDERED_BPM } from './freeze-test-fixtures'

const derive = (clips: ReturnType<typeof makeMidiClip>[], freezeOverrides = {}, bpm = RENDERED_BPM) => {
  const derived = deriveFrozenTrackClips(makeTrack('t1', clips), makeFreeze(freezeOverrides), bpm)

  return new Map(derived.map((clip) => [clip.id, clip]))
}

const tailId = freezeTailClipId('c1')

const midiAtTempo = (clip: ReturnType<typeof makeMidiClip>, bpm: number) => ({
  ...clip,
  ...retempoClip(clip, RENDERED_BPM, bpm),
})

describe('frozen clip windows', () => {
  it('derives a plain audio clip that reads the clip content from the frozen file', () => {
    const clip = derive([makeMidiClip('c1', 2, 4, { gain: 0.5, color: '#ff0000' })]).get('c1')

    expect(clip).toMatchObject({
      id: 'c1',
      startSec: 2,
      duration: 4,
      bufferOffsetSec: 2,
      sourceAssetKey: 'freeze-asset-1',
      sourceDurationSec: 20,
      sourceSampleRate: 48_000,
      sourceChannelCount: 2,
      color: '#ff0000',
    })

    expect(clip?.midi).toBeUndefined()
    expect(clip?.midiOffsetBeats).toBeUndefined()
    expect(clip?.gain).toBeUndefined()
    expect(clip?.fades).toBeUndefined()
  })

  it('keeps the window when the clip moves and moves the tail with it', () => {
    const derived = derive([makeMidiClip('c1', 10, 4)])

    expect(derived.get('c1')).toMatchObject({ startSec: 10, duration: 4, bufferOffsetSec: 2 })
    expect(derived.get(tailId)).toMatchObject({ startSec: 14, duration: 3, bufferOffsetSec: 6 })
  })

  it('keeps content aligned when the start is trimmed', () => {
    const derived = derive([makeMidiClip('c1', 3, 3, { midiOffsetBeats: 2 })])

    expect(derived.get('c1')).toMatchObject({ startSec: 3, duration: 3, bufferOffsetSec: 3 })
    expect(derived.get(tailId)).toMatchObject({ startSec: 6, bufferOffsetSec: 6 })
  })

  it('gives a clip trimmed shorter no tail', () => {
    const derived = derive([makeMidiClip('c1', 2, 3)])

    expect(derived.get('c1')).toMatchObject({ duration: 3, bufferOffsetSec: 2 })
    expect(derived.has(tailId)).toBe(false)
  })

  it('does not treat a beat-scaled trim as spanning the frozen body at slower tempo', () => {
    const derived = derive([midiAtTempo(makeMidiClip('c1', 2, 3), 90)], {}, 90)

    expect(derived.get('c1')).toMatchObject({ duration: 4 })
    expect(derived.has(tailId)).toBe(false)
  })

  it('maps both split halves to one window and only the right half has a tail', () => {
    const derived = derive(
      [makeMidiClip('c1', 2, 2), makeMidiClip('c1b', 4, 2, { historyRef: 'h-right', midiOffsetBeats: 4 })],
      { clipWindowIds: { c1: 'w1', 'h-right': 'w1' } },
    )

    expect(derived.get('c1')).toMatchObject({ startSec: 2, duration: 2, bufferOffsetSec: 2 })
    expect(derived.get('c1b')).toMatchObject({ startSec: 4, duration: 2, bufferOffsetSec: 4 })
    expect(derived.has(tailId)).toBe(false)
    expect(derived.get(freezeTailClipId('c1b'))).toMatchObject({ startSec: 6, bufferOffsetSec: 6 })
  })

  it('gives a copy its own tail', () => {
    const derived = derive(
      [makeMidiClip('c1', 2, 4), makeMidiClip('copy', 20, 4)],
      { clipWindowIds: { c1: 'w1', copy: 'w1' } },
    )

    expect(derived.get(tailId)).toMatchObject({ startSec: 6 })
    expect(derived.get('copy')).toMatchObject({ startSec: 20, bufferOffsetSec: 2 })
    expect(derived.get(freezeTailClipId('copy'))).toMatchObject({ startSec: 24, duration: 3, bufferOffsetSec: 6 })
  })

  it('cuts the tail at the start of the next clip', () => {
    const derived = derive(
      [makeMidiClip('c1', 2, 4), makeMidiClip('next', 7, 1)],
      { clipWindowIds: { c1: 'w1' } },
    )

    expect(derived.get(tailId)).toMatchObject({ startSec: 6, duration: 1 })
  })

  it('drops the tail when the next clip starts before the tail would', () => {
    const derived = derive(
      [makeMidiClip('c1', 2, 4), makeMidiClip('next', 5, 1)],
      { clipWindowIds: { c1: 'w1' } },
    )

    expect(derived.has(tailId)).toBe(false)
  })

  it('does not depend on clips being non-overlapping', () => {
    const derived = derive(
      [makeMidiClip('c1', 2, 4), makeMidiClip('overlap', 3, 10)],
      { clipWindowIds: { c1: 'w1' } },
    )

    expect(derived.has(tailId)).toBe(false)
    expect(derived.has('overlap')).toBe(false)
  })

  it('plays nothing past the rendered body when a clip is extended', () => {
    const derived = derive([makeMidiClip('c1', 2, 6)])

    expect(derived.get('c1')).toMatchObject({ startSec: 2, duration: 4 })
    expect(derived.get(tailId)).toMatchObject({ startSec: 6, bufferOffsetSec: 6 })
  })

  it('drops clips with no window, a missing segment or a stale key', () => {
    expect(derive([makeMidiClip('foreign', 0, 4)]).size).toBe(0)
    expect(derive([makeMidiClip('c1', 2, 4)], { segments: [] }).size).toBe(0)
    expect(derive([makeMidiClip('c1', 2, 4)], { clipWindowIds: { c1: 'missing', ghost: 'w1' } }).size).toBe(0)
  })

  it('reads an audio clip from the window origin plus its own pad and offset', () => {
    const derived = derive(
      [makeClip('c1', { startSec: 1, duration: 4, leftPadSec: 0.5, bufferOffsetSec: 2 })],
      { windows: [{ id: 'w1', segmentId: 'seg-1', contentOriginFileSec: 10, bodyEndFileSec: 15.5, tailEndFileSec: 17 }] },
    )

    expect(derived.get('c1')).toMatchObject({ startSec: 1, duration: 4, leftPadSec: 0.5, bufferOffsetSec: 12 })
    expect(derived.get(tailId)).toMatchObject({ startSec: 5, bufferOffsetSec: 15.5, duration: 1.5 })
  })

  it('converts the offset of a warped audio clip from source seconds to rendered seconds', () => {
    const derived = derive(
      [makeClip('c1', { startSec: 0, duration: 4, bufferOffsetSec: 3, audioWarp: { enabled: true, mode: 'stretch', sourceBpm: 100 } })],
      { windows: [{ id: 'w1', segmentId: 'seg-1', contentOriginFileSec: 10, bodyEndFileSec: 20, tailEndFileSec: 20 }] },
    )

    expect(derived.get('c1')?.bufferOffsetSec).toBeCloseTo(12.5, 9)
  })
})

describe('frozen tempo rule', () => {
  const clips = [makeMidiClip('c1', 2, 4)]

  it('disables the warp at the rendered tempo so no stretch asset is prepared', () => {
    const derived = derive(clips, {}, 120)

    expect(derived.get('c1')?.audioWarp).toEqual({ enabled: false, mode: 'stretch', sourceBpm: 120 })
    expect(derived.get(tailId)?.audioWarp).toEqual({ enabled: false, mode: 'stretch', sourceBpm: 120 })
  })

  it('stretches from the rendered tempo at any other tempo, tail included', () => {
    const derived = derive(clips, {}, 150)

    expect(derived.get('c1')?.audioWarp).toEqual({ enabled: true, mode: 'stretch', sourceBpm: 120 })
    expect(derived.get(tailId)?.audioWarp).toEqual({ enabled: true, mode: 'stretch', sourceBpm: 120 })
  })

  it('keeps the tail after beat-based clips move with a slower tempo', () => {
    const derived = derive(clips.map((clip) => midiAtTempo(clip, 100)), {}, 100)

    expect(derived.get('c1')).toMatchObject({ startSec: 2.4, duration: 4.8, audioWarp: { enabled: true, mode: 'stretch', sourceBpm: 120 } })
    expect(derived.get(tailId)).toMatchObject({ bufferOffsetSec: 6, duration: 3 / (100 / 120), audioWarp: { enabled: true, mode: 'stretch', sourceBpm: 120 } })
    expect(derived.get(tailId)?.startSec).toBeCloseTo(7.2, 9)
  })

  it('keeps the slower-tempo tail special case for unwarped audio durations', () => {
    const derived = derive([makeClip('c1', { startSec: 2, duration: 4 })], {}, 100)

    expect(derived.get(tailId)).toMatchObject({ startSec: 6, bufferOffsetSec: 6 })
  })

  it('gives no tail to a clip trimmed before its frozen body ends, at any tempo', () => {
    const trimmed = [makeMidiClip('c1', 2, 1)]

    expect(derive(trimmed, {}, 120).has(tailId)).toBe(false)
    expect(derive(trimmed.map((clip) => midiAtTempo(clip, 100)), {}, 100).has(tailId)).toBe(false)
  })

  it('cuts the body where the file body ends when the stretch reads faster', () => {
    const derived = derive(clips.map((clip) => midiAtTempo(clip, 240)), {}, 240)

    expect(derived.get('c1')).toMatchObject({ duration: 2 })
    expect(derived.get(tailId)).toMatchObject({ startSec: 3, duration: 1.5 })
  })

  it('flags the stretch quality outside 0.75x to 1.33x', () => {
    const freeze = makeFreeze()

    expect(isFreezeTempoOutsideQuality(freeze, 120)).toBe(false)
    expect(isFreezeTempoOutsideQuality(freeze, 90)).toBe(false)
    expect(isFreezeTempoOutsideQuality(freeze, 89)).toBe(true)
    expect(isFreezeTempoOutsideQuality(freeze, 159)).toBe(false)
    expect(isFreezeTempoOutsideQuality(freeze, 160)).toBe(true)
  })

  it('ignores the time signature the freeze was rendered with', () => {
    const base = derive(clips, {}, 100)

    const other = derive(clips, {
      renderedWith: { ...makeFreeze().renderedWith, timeSignature: { numerator: 7, denominator: 8 } },
    }, 100)

    expect(other).toEqual(base)
  })
})

describe('applyTrackFreezes', () => {
  const sidechainOut: ExternalSidechainRoute = { sourceTrackId: 't1', targetTrackId: 't2', effectInstanceId: 'fx-a' }
  const sidechainIn: ExternalSidechainRoute = { sourceTrackId: 't2', targetTrackId: 't1', effectInstanceId: 'fx-b' }

  const input = () => ({
    tracks: [
      makeTrack('t1', [makeMidiClip('c1', 2, 4)], {
        volume: 0.3,
        pan: -0.4,
        muted: true,
        soloed: true,
        outputTargetId: 'group-1',
        groupId: 'group-1',
        sends: [{ targetId: 'return-1', amount: 0.4 }],
      }),
      makeTrack('t2', [makeClip('other', { startSec: 0, duration: 2 })], { kind: 'audio' }),
    ],
    fx: {
      masterVolume: 1,
      masterFxInstances: [],
      trackFx: {
        t1: { instances: [makeUtilityInstance('u1')] },
        t2: { instances: [makeUtilityInstance('u2')] },
      },
    },
    automationEnvelopes: [
      makeEnvelope('t1', 'volume'),
      makeEnvelope('t1', 'pan'),
      makeEnvelope('t1', 'utility.gainDb'),
      makeEnvelope('t2', 'utility.gainDb'),
      makeEnvelope(undefined, 'volume'),
    ],
    sidechainRoutes: [sidechainOut, sidechainIn],
    processors: [{ targetId: 't1', instanceId: 'vst-1' }, { targetId: 't2', instanceId: 'vst-2' }],
    freezes: [makeFreeze()],
    bpm: RENDERED_BPM,
  })

  it('turns a frozen instrument track into an audio track of derived clips and keeps its mixer fields', () => {
    const result = applyTrackFreezes(input())
    const frozen = result.tracks[0]

    expect(frozen).toMatchObject({
      id: 't1',
      kind: 'audio',
      volume: 0.3,
      pan: -0.4,
      muted: true,
      soloed: true,
      outputTargetId: 'group-1',
      groupId: 'group-1',
      sends: [{ targetId: 'return-1', amount: 0.4 }],
    })

    expect(frozen?.clips.map((clip) => clip.id)).toEqual(['c1', freezeTailClipId('c1')])
  })

  it('removes the frozen track devices and processors only', () => {
    const result = applyTrackFreezes(input())

    expect(Object.keys(result.fx.trackFx ?? {})).toEqual(['t2'])
    expect(result.processors.map((processor) => processor.instanceId)).toEqual(['vst-2'])
  })

  it('keeps volume and pan automation and drops other automation of the frozen track', () => {
    const result = applyTrackFreezes(input())

    expect(result.automationEnvelopes.map((envelope) => envelope.id)).toEqual([
      'env-t1-volume',
      'env-t1-pan',
      'env-t2-utility.gainDb',
      'env-master-volume',
    ])
  })

  it('keeps sidechain routes sourced from the track and drops routes targeting it', () => {
    expect(applyTrackFreezes(input()).sidechainRoutes).toEqual([sidechainOut])
  })

  it('leaves unfrozen tracks untouched', () => {
    const source = input()
    const result = applyTrackFreezes(source)

    expect(result.tracks[1]).toBe(source.tracks[1])
  })

  it('returns the inputs unchanged without freezes', () => {
    const source = { ...input(), freezes: [] }
    const result = applyTrackFreezes(source)

    expect(result.tracks).toEqual(source.tracks)
    expect(result.fx).toEqual(source.fx)
    expect(result.sidechainRoutes).toEqual(source.sidechainRoutes)
    expect(result.processors).toEqual(source.processors)
  })

  it('ignores a freeze whose track no longer exists', () => {
    const source = { ...input(), freezes: [makeFreeze({ trackId: 'deleted' })] }

    expect(applyTrackFreezes(source).tracks).toEqual(source.tracks)
  })
})

describe('frozen clip edge fades', () => {
  const edge = { fadeInSec: 0.002, fadeOutSec: 0, fadeInCurve: 0, fadeOutCurve: 0 }
  const edgeOut = { fadeInSec: 0, fadeOutSec: 0.002, fadeInCurve: 0, fadeOutCurve: 0 }

  it('fades out a clip trimmed to end inside the rendered body', () => {
    expect(derive([makeMidiClip('c1', 2, 3)]).get('c1')?.fades).toEqual(edgeOut)
  })

  it('fades in a clip trimmed to start inside the rendered content', () => {
    expect(derive([makeMidiClip('c1', 3, 3, { midiOffsetBeats: 2 })]).get('c1')?.fades).toEqual(edge)
  })

  it('leaves an untouched clip and its tail start unfaded, and fades only where the tail is cut short', () => {
    const derived = derive([makeMidiClip('c1', 2, 4)])

    expect(derived.get('c1')?.fades).toBeUndefined()
    expect(derived.get(tailId)?.fades).toBeUndefined()
    expect(derive([makeMidiClip('c1', 2, 4), makeMidiClip('next', 7, 1)], { clipWindowIds: { c1: 'w1' } }).get(tailId)?.fades).toEqual(edgeOut)
  })

  it('does not fade the seam between the two halves of a split', () => {
    const derived = derive(
      [makeMidiClip('c1', 2, 2), makeMidiClip('c1b', 4, 2, { historyRef: 'h-right', midiOffsetBeats: 4 })],
      { clipWindowIds: { c1: 'w1', 'h-right': 'w1' } },
    )

    expect(derived.get('c1')?.fades).toBeUndefined()
    expect(derived.get('c1b')?.fades).toBeUndefined()
  })

  it('fades a split half whose neighbour was moved away', () => {
    const derived = derive(
      [makeMidiClip('c1', 2, 2), makeMidiClip('c1b', 9, 2, { historyRef: 'h-right', midiOffsetBeats: 4 })],
      { clipWindowIds: { c1: 'w1', 'h-right': 'w1' } },
    )

    expect(derived.get('c1')?.fades).toEqual(edgeOut)
    expect(derived.get('c1b')?.fades).toEqual(edge)
  })
})
