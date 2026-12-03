import { describe, expect, it } from 'bun:test'
import { classifyFrozenEdit } from '@daw-browser/control-core'
import { makeFreeze } from './freeze-test-fixtures'

const freeze = makeFreeze({ clipWindowIds: { c1: 'w1', 'history-2': 'w1' } })
const current = { duration: 4, fades: undefined, audioWarp: undefined }

describe('frozen edit guard', () => {
  it('allows moving, deleting, renaming and recolouring clips', () => {
    expect(classifyFrozenEdit(freeze, { kind: 'clip-move' })).toEqual({ outcome: 'allowed' })
    expect(classifyFrozenEdit(freeze, { kind: 'clip-move-out' })).toEqual({ outcome: 'allowed' })
    expect(classifyFrozenEdit(freeze, { kind: 'clip-delete' })).toEqual({ outcome: 'allowed' })
    expect(classifyFrozenEdit(freeze, { kind: 'clip-cosmetic' })).toEqual({ outcome: 'allowed' })
  })

  it('allows mixer edits', () => {
    expect(classifyFrozenEdit(freeze, { kind: 'mixer' })).toEqual({ outcome: 'allowed' })
  })

  it('allows a timing patch that only changes timing', () => {
    const patch = { startSec: 3, duration: 3, leftPadSec: 0, bufferOffsetSec: 1, midiOffsetBeats: 2 }

    expect(classifyFrozenEdit(freeze, { kind: 'clip-timing', patch, current })).toEqual({ outcome: 'allowed' })
  })

  it('allows a timing patch that carries the fades or warp the clip already has', () => {
    const fades = { fadeInSec: 0, fadeOutSec: 0, fadeInCurve: 0, fadeOutCurve: 0 }
    const audioWarp = { enabled: true, mode: 'stretch' as const, sourceBpm: 100 }

    const verdict = classifyFrozenEdit(freeze, {
      kind: 'clip-timing',
      patch: { duration: 4, fades, audioWarp },
      current: { duration: 4, fades, audioWarp },
    })

    expect(verdict).toEqual({ outcome: 'allowed' })
  })

  it('refuses a timing patch that changes fades', () => {
    const verdict = classifyFrozenEdit(freeze, {
      kind: 'clip-timing',
      patch: { duration: 4, fades: { fadeInSec: 1, fadeOutSec: 0, fadeInCurve: 0, fadeOutCurve: 0 } },
      current,
    })

    expect(verdict).toEqual({ outcome: 'refused', reason: 'locked-clip-setting' })
  })

  it('refuses a timing patch that changes the warp', () => {
    const verdict = classifyFrozenEdit(freeze, {
      kind: 'clip-timing',
      patch: { startSec: 1, audioWarp: { enabled: true, mode: 'stretch', sourceBpm: 90 } },
      current,
    })

    expect(verdict).toEqual({ outcome: 'refused', reason: 'locked-clip-setting' })
  })

  it('refuses gain, fades, warp and MIDI note edits', () => {
    for (const setting of ['gain', 'fades', 'warp', 'midi-notes'] as const) {
      expect(classifyFrozenEdit(freeze, { kind: 'clip-setting', setting })).toEqual({ outcome: 'refused', reason: 'locked-clip-setting' })
    }
  })

  it('refuses device edits', () => {
    expect(classifyFrozenEdit(freeze, { kind: 'device' })).toEqual({ outcome: 'refused', reason: 'locked-device' })
  })

  it('asks for a window when a new clip copies a clip that has one', () => {
    expect(classifyFrozenEdit(freeze, { kind: 'clip-create', freezeSourceClipKey: 'history-2' })).toEqual({ outcome: 'needs-window', sourceKey: 'history-2' })
  })

  it('refuses a new clip with no source, a foreign source or a source without a window', () => {
    expect(classifyFrozenEdit(freeze, { kind: 'clip-create' })).toEqual({ outcome: 'refused', reason: 'windowless-clip' })
    expect(classifyFrozenEdit(freeze, { kind: 'clip-create', freezeSourceClipKey: 'foreign' })).toEqual({ outcome: 'refused', reason: 'windowless-clip' })
  })

  it('refuses a clip dragged in from another track', () => {
    expect(classifyFrozenEdit(freeze, { kind: 'clip-move-in' })).toEqual({ outcome: 'refused', reason: 'windowless-clip' })
  })
})
