// How the clips a Flatten writes could differ from what the frozen track plays, and the case that catches each.
import { describe, expect, it } from 'bun:test'
import type { Clip } from '@daw-browser/timeline-core/types'
import { deriveFrozenTrackClips, freezeTailClipId } from './apply-track-freezes'
import { flattenRefusal, flattenRefusalMessage, flattenTrackClips } from './flatten-track'
import { makeFreeze, makeMidiClip, makeTrack, RENDERED_BPM } from './freeze-test-fixtures'

const withoutFlattenedNameOrWarp = (clips: Clip[]) => clips.map((clip) => ({ ...clip, name: undefined, audioWarp: undefined }))

const track = (clips = [makeMidiClip('c1', 2, 4)]) => makeTrack('t1', clips)

describe('flattened clips', () => {
  it('are the clips the frozen track plays at the project tempo, tail included', () => {
    const flattened = flattenTrackClips(track(), makeFreeze(), RENDERED_BPM)
    const played = deriveFrozenTrackClips(track(), makeFreeze(), RENDERED_BPM)

    expect(withoutFlattenedNameOrWarp(flattened)).toEqual(withoutFlattenedNameOrWarp(played))
    expect(flattened.map((clip) => clip.id)).toEqual(['c1', freezeTailClipId('c1')])
  })

  it('match frozen playback at another tempo', () => {
    const flattened = flattenTrackClips(track(), makeFreeze(), 90)
    const played = deriveFrozenTrackClips(track(), makeFreeze(), 90)

    expect(withoutFlattenedNameOrWarp(flattened)).toEqual(withoutFlattenedNameOrWarp(played))
  })

  it('name body and tail clips after the track', () => {
    const source = makeTrack('t1', [makeMidiClip('c1', 2, 4)], { name: 'Bass' })

    expect(flattenTrackClips(source, makeFreeze(), RENDERED_BPM).map((clip) => clip.name)).toEqual(['Bass (Flattened)', 'Bass (Flattened)'])
  })

  it('take the name of the action that made them', () => {
    const source = makeTrack('t1', [makeMidiClip('c1', 2, 4)], { name: 'Bass' })

    expect(flattenTrackClips(source, makeFreeze(), RENDERED_BPM, 'Bass (Bounce)').map((clip) => clip.name)).toEqual(['Bass (Bounce)', 'Bass (Bounce)'])
  })

  it('keep stretch on at every tempo, with the freeze tempo as their source tempo', () => {
    for (const bpm of [RENDERED_BPM, 90]) {
      for (const clip of flattenTrackClips(track(), makeFreeze(), bpm)) expect(clip.audioWarp).toEqual({ enabled: true, mode: 'stretch', sourceBpm: RENDERED_BPM })
    }
  })

  it('carry no MIDI, gain or device state', () => {
    const [body] = flattenTrackClips(track([makeMidiClip('c1', 2, 4, { gain: 0.5, midiOffsetBeats: 0 })]), makeFreeze(), RENDERED_BPM)

    expect(body?.midi).toBeUndefined()
    expect(body?.gain).toBeUndefined()
    expect(body?.midiOffsetBeats).toBeUndefined()
  })

  it('follow moved, split and trimmed clips', () => {
    const edited = track([makeMidiClip('c1', 10, 4), makeMidiClip('c1b', 20, 2, { historyRef: 'c1', midiOffsetBeats: 4 })])
    const flattened = flattenTrackClips(edited, makeFreeze(), RENDERED_BPM)

    expect(flattened.map((clip) => [clip.id, clip.startSec, clip.bufferOffsetSec])).toEqual(
      deriveFrozenTrackClips(edited, makeFreeze(), RENDERED_BPM).map((clip) => [clip.id, clip.startSec, clip.bufferOffsetSec]),
    )
  })
})

describe('what stops a Flatten', () => {
  it('refuses a track that is not frozen, a stale freeze and a freeze whose file is missing, in that order', () => {
    expect(flattenRefusal({ freeze: undefined, stale: false, missing: false })).toBe('not-frozen')
    expect(flattenRefusal({ freeze: makeFreeze(), stale: true, missing: true })).toBe('asset-missing')
    expect(flattenRefusal({ freeze: makeFreeze(), stale: true, missing: false })).toBe('stale')
    expect(flattenRefusal({ freeze: makeFreeze(), stale: false, missing: false })).toBeUndefined()
  })

  it('says why in words', () => {
    expect(flattenRefusalMessage('not-frozen')).toMatch(/freeze/i)
    expect(flattenRefusalMessage('stale')).toMatch(/unfreeze|freeze again/i)
    expect(flattenRefusalMessage('asset-missing')).toMatch(/missing|not available/i)
  })
})
