import { describe, expect, test } from 'bun:test'
import type { Clip } from './types'
import { splitClip } from './split-clip'

const clip = (input: Partial<Clip> & Pick<Clip, 'id' | 'startSec' | 'duration'>): Clip => ({
  id: input.id,
  name: input.name ?? input.id,
  startSec: input.startSec,
  duration: input.duration,
  color: input.color ?? '#fff',
  leftPadSec: input.leftPadSec,
  bufferOffsetSec: input.bufferOffsetSec,
  midiOffsetBeats: input.midiOffsetBeats,
  sourceDurationSec: input.sourceDurationSec,
  audioWarp: input.audioWarp,
  fades: input.fades,
  midi: input.midi,
})

describe('splitClip', () => {
  test('splits audio timing, fades, and warp at the split position', () => {
    const result = splitClip(clip({
      id: 'audio',
      startSec: 0,
      duration: 8,
      sourceDurationSec: 8,
      leftPadSec: 1,
      bufferOffsetSec: 0.5,
      audioWarp: { enabled: true, mode: 'repitch', sourceBpm: 120, sourceBeatOffset: 1 },
      fades: { fadeInSec: 1, fadeOutSec: 1, fadeInCurve: 0, fadeOutCurve: 0 },
    }), 4, 120)

    expect(result).toMatchObject({
      left: { startSec: 0, duration: 4, leftPadSec: 1, bufferOffsetSec: 0.5, fades: { fadeOutSec: 0 } },
      right: {
        startSec: 4,
        duration: 4,
        leftPadSec: 0,
        bufferOffsetSec: 3,
        fades: { fadeInSec: 0, fadeOutSec: 1 },
        audioWarp: { enabled: true, mode: 'repitch', sourceBpm: 120 },
      },
    })
  })

  test('advances MIDI offset beats without changing notes', () => {
    const midi = { wave: 'sine', notes: [] } satisfies NonNullable<Clip['midi']>

    const result = splitClip(clip({
      id: 'midi',
      startSec: 2,
      duration: 4,
      midi,
      midiOffsetBeats: 3,
    }), 3, 120)

    expect(result?.left).toMatchObject({ startSec: 2, duration: 1, midiOffsetBeats: 3, midi })
    expect(result?.right).toMatchObject({ startSec: 3, duration: 3, midiOffsetBeats: 5, midi })
  })

  test('returns no split at or beyond either clip boundary', () => {
    const source = clip({ id: 'clip', startSec: 2, duration: 4 })

    expect(splitClip(source, 2, 120)).toBeNull()
    expect(splitClip(source, 6, 120)).toBeNull()
    expect(splitClip(source, 1, 120)).toBeNull()
    expect(splitClip(source, 7, 120)).toBeNull()
  })
})
