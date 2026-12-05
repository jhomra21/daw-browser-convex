import { describe, expect, it } from 'bun:test'
import type { ExportFx } from '@daw-browser/audio-engine/export-mixdown'
import { buildFreezeRenderTracks, FREEZE_RENDER_SETTINGS } from './build-freeze-render-tracks'
import { makeClip, makeEnvelope, makeTrack, makeUtilityInstance } from './freeze-test-fixtures'

const fx: ExportFx = {
  masterVolume: 0.4,
  masterFxInstances: [makeUtilityInstance('master-utility')],
  trackFx: {
    t1: { instances: [makeUtilityInstance('u1')] },
    t2: { instances: [makeUtilityInstance('u2')] },
  },
}

const recipe = (sidechainRoutes = [{ sourceTrackId: 't1', targetTrackId: 't2', effectInstanceId: 'fx-a' }]) => buildFreezeRenderTracks({
  track: makeTrack('t1', [makeClip('c1')], {
    volume: 0.2,
    pan: -1,
    muted: true,
    soloed: true,
    outputTargetId: 'group-1',
    groupId: 'group-1',
    sends: [{ targetId: 'return-1', amount: 0.7 }],
  }),
  fx,
  automationEnvelopes: [
    makeEnvelope('t1', 'volume'),
    makeEnvelope('t1', 'pan'),
    makeEnvelope('t1', 'utility.gainDb'),
    makeEnvelope('t2', 'utility.gainDb'),
    makeEnvelope(undefined, 'utility.gainDb'),
    makeEnvelope(undefined, 'volume'),
  ],
  sidechainRoutes,
})

describe('freeze render recipe', () => {
  it('renders only the target, neutralising every mixer field', () => {
    const { tracks } = recipe()

    expect(tracks).toHaveLength(1)
    expect(tracks[0]).toMatchObject({ id: 't1', volume: 1, pan: 0, muted: false, soloed: false, sends: [] })
    expect(tracks[0] && 'outputTargetId' in tracks[0]).toBe(false)
    expect(tracks[0] && 'groupId' in tracks[0]).toBe(false)
    expect(tracks[0]?.clips.map((clip) => clip.id)).toEqual(['c1'])
  })

  it('drops master effects and resets the master volume', () => {
    const result = recipe().fx

    expect(result.masterFxInstances).toEqual([])
    expect(result.masterVolume).toBe(1)
  })

  it('limits track effects to the target', () => {
    expect(Object.keys(recipe().fx.trackFx ?? {})).toEqual(['t1'])
  })

  it('bakes device automation of the target and leaves volume and pan automation live', () => {
    expect(recipe().automationEnvelopes.map((envelope) => envelope.id)).toEqual(['env-t1-utility.gainDb'])
  })

  it('keeps routes sourced from the target and drops every other route', () => {
    const source = { sourceTrackId: 't1', targetTrackId: 't2', effectInstanceId: 'fx-a' }
    const unrelated = { sourceTrackId: 't2', targetTrackId: 't3', effectInstanceId: 'fx-b' }
    const target = { sourceTrackId: 't2', targetTrackId: 't1', effectInstanceId: 'fx-c' }

    expect(recipe([source, unrelated, target]).sidechainRoutes).toEqual([source])
  })

  it('does not mutate its inputs', () => {
    const before = structuredClone(fx.trackFx ? Object.keys(fx.trackFx) : [])

    recipe()
    expect(Object.keys(fx.trackFx ?? {})).toEqual(before)
    expect(fx.masterFxInstances).toHaveLength(1)
    expect(fx.masterVolume).toBe(0.4)
  })

  it('renders unnormalised f32 stereo with an automatic tail of at most 10 seconds', () => {
    expect(FREEZE_RENDER_SETTINGS.normalization).toEqual({ mode: 'none' })
    expect(FREEZE_RENDER_SETTINGS.encoding).toEqual({ codec: 'pcm-f32', dither: 'none' })
    expect(FREEZE_RENDER_SETTINGS).toMatchObject({ sampleRate: 48_000, channelCount: 2 })
    expect(FREEZE_RENDER_SETTINGS.tail).toMatchObject({ mode: 'automatic', maximumSec: 10 })
  })
})
