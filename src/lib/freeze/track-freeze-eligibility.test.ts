import { describe, expect, it } from 'bun:test'
import { getTrackFreezeEligibility } from './track-freeze-eligibility'
import { makeClip, makeFreeze, makeTrack } from './freeze-test-fixtures'

const eligibility = (overrides: Partial<Parameters<typeof getTrackFreezeEligibility>[0]> = {}) => (
  getTrackFreezeEligibility({
    track: makeTrack('t1', [makeClip('c1')]),
    existingFreeze: undefined,
    sidechainRoutes: [],
    unavailableSampleAssetKeys: [],
    manualVstOverrideActive: false,
    ...overrides,
  })
)

describe('track freeze eligibility', () => {
  it('accepts a track with clips', () => {
    expect(eligibility()).toEqual({ eligible: true })
  })

  it('treats a track without a channel role as a track', () => {
    expect(eligibility({ track: makeTrack('t1', [makeClip('c1')], { channelRole: undefined }) })).toEqual({ eligible: true })
  })

  it('refuses group and return channels', () => {
    expect(eligibility({ track: makeTrack('t1', [makeClip('c1')], { channelRole: 'group' }) })).toEqual({ eligible: false, reason: 'not-a-track' })
    expect(eligibility({ track: makeTrack('t1', [makeClip('c1')], { channelRole: 'return' }) })).toEqual({ eligible: false, reason: 'not-a-track' })
  })

  it('refuses an empty track', () => {
    expect(eligibility({ track: makeTrack('t1', []) })).toEqual({ eligible: false, reason: 'no-clips' })
  })

  it('refuses a track that is already frozen', () => {
    expect(eligibility({ existingFreeze: makeFreeze() })).toEqual({ eligible: false, reason: 'already-frozen' })
  })

  it('refuses a sidechain target but not a sidechain source', () => {
    const asTarget = [{ sourceTrackId: 't2', targetTrackId: 't1', effectInstanceId: 'fx' }]
    const asSource = [{ sourceTrackId: 't1', targetTrackId: 't2', effectInstanceId: 'fx' }]

    expect(eligibility({ sidechainRoutes: asTarget })).toEqual({ eligible: false, reason: 'sidechain-target' })
    expect(eligibility({ sidechainRoutes: asSource })).toEqual({ eligible: true })
  })

  it('refuses missing sampler assets, which would bake silence', () => {
    expect(eligibility({ unavailableSampleAssetKeys: ['sample-1'] })).toEqual({ eligible: false, reason: 'unavailable-sample-assets' })
  })

  it('refuses a warped clip with markers or a source beat offset, whose trimmed file offset the freeze would misread', () => {
    const warped = (audioWarp: NonNullable<Parameters<typeof makeClip>[1]>['audioWarp']) => eligibility({ track: makeTrack('t1', [makeClip('c1', { audioWarp })]) })
    const marker = { id: 'm', sourceBeat: 1, timelineBeat: 2 }

    expect(warped({ enabled: true, mode: 'stretch', sourceBpm: 100, markers: [marker, { ...marker, id: 'n', sourceBeat: 3, timelineBeat: 4 }] })).toEqual({ eligible: false, reason: 'warp-markers' })
    expect(warped({ enabled: true, mode: 'stretch', sourceBpm: 100, sourceBeatOffset: 2 })).toEqual({ eligible: false, reason: 'warp-markers' })
    expect(warped({ enabled: true, mode: 'stretch', sourceBpm: 100 })).toEqual({ eligible: true })
    expect(warped({ enabled: false, mode: 'stretch', sourceBpm: 100, sourceBeatOffset: 2, markers: [marker] })).toEqual({ eligible: true })
  })

  it('refuses while a manual VST parameter override is active', () => {
    expect(eligibility({ manualVstOverrideActive: true })).toEqual({ eligible: false, reason: 'manual-override' })
  })
})
