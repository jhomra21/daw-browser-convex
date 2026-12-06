import { describe, expect, test } from 'bun:test'
import type { AutomationPoint } from '@daw-browser/shared'
import { getAudioClipTimeMap } from './audio-clip-time-map'
import type { Clip } from './types'
import { clipTimebase, retempoAutomationPoints, retempoClip, retempoLocators, retempoLoopRange } from './retempo'

const clip = (overrides: Partial<Clip> = {}): Clip => ({
  id: 'clip-1',
  name: 'Clip',
  startSec: 2,
  duration: 4,
  color: '#fff',
  ...overrides,
})

const timeAtTempo = (sec: number, bpm: number) => sec * bpm / 60

describe('clipTimebase', () => {
  test('uses beats for MIDI and warped audio, seconds for unwarped audio', () => {
    expect(clipTimebase(clip({ midi: { wave: 'sine', notes: [] } }))).toBe('beats')
    expect(clipTimebase(clip({ audioWarp: { enabled: true, mode: 'repitch', sourceBpm: 120 } }))).toBe('beats')
    expect(clipTimebase(clip({ audioWarp: { enabled: false, mode: 'repitch', sourceBpm: 120 } }))).toBe('seconds')
  })
})

describe('retempoClip', () => {
  test('scales MIDI start, duration, and left pad while preserving beat data', () => {
    const original = clip({
      startSec: 2,
      duration: 4,
      leftPadSec: 0.5,
      midiOffsetBeats: 2,
      midi: { wave: 'sine', notes: [{ beat: 1, length: 2, pitch: 60 }] },
    })

    const patch = retempoClip(original, 120, 60)

    expect(patch).toMatchObject({ startSec: 4, duration: 8, leftPadSec: 0.5 })
    expect(original.midiOffsetBeats).toBe(2)
    expect(original.midi).toEqual({ wave: 'sine', notes: [{ beat: 1, length: 2, pitch: 60 }] })
  })

  test('scales warped timing and preserves the same source range', () => {
    const original = clip({
      startSec: 1,
      duration: 4,
      leftPadSec: 0.5,
      bufferOffsetSec: 1,
      sourceDurationSec: 10,
      audioWarp: {
        enabled: true,
        mode: 'stretch',
        sourceBpm: 120,
        sourceBeatOffset: 1,
        markers: [
          { id: 'marker-1', sourceBeat: 0, timelineBeat: 0 },
          { id: 'marker-2', sourceBeat: 8, timelineBeat: 8 },
        ],
      },
    })

    const before = getAudioClipTimeMap({
      clip: original,
      bufferDurationSec: 10,
      projectBpm: 120,
      rangeStartSec: 0,
    })

    const afterClip = { ...original, ...retempoClip(original, 120, 60) }

    const after = getAudioClipTimeMap({
      clip: afterClip,
      bufferDurationSec: 10,
      projectBpm: 60,
      rangeStartSec: 0,
    })

    expect(retempoClip(original, 120, 60)).toMatchObject({
      startSec: 2,
      duration: 8,
      leftPadSec: 1,
    })
    expect(after?.sourceStartSec).toBe(before?.sourceStartSec)
    expect(after?.sourceEndSec).toBe(before?.sourceEndSec)
    expect(afterClip.bufferOffsetSec).toBe(1)
    expect(afterClip.audioWarp).toEqual(original.audioWarp)
  })

  test('moves unwarped audio start but preserves its duration and left pad', () => {
    expect(retempoClip(clip({ leftPadSec: 0.25, bufferOffsetSec: 3 }), 120, 60)).toMatchObject({
      startSec: 4, duration: 4, leftPadSec: 0.25,
    })
  })

  test('keeps fades in seconds and clamps them to the new duration', () => {
    const patch = retempoClip(clip({
      duration: 4,
      fades: {
        fadeInSec: 3,
        fadeOutSec: 2,
        fadeInCurve: 0,
        fadeOutCurve: 0,
      },
      midi: { wave: 'sine', notes: [] },
    }), 120, 60)

    expect(patch.duration).toBe(8)
    expect(patch.fades).toMatchObject({ fadeInSec: 3, fadeOutSec: 2 })
    expect(retempoClip(clip({
      duration: 4,
      fades: { fadeInSec: 3, fadeOutSec: 2, fadeInCurve: 0, fadeOutCurve: 0 },
      midi: { wave: 'sine', notes: [] },
    }), 120, 300).fades).toMatchObject({ fadeInSec: 1.6, fadeOutSec: 0 })
  })

  test('same tempo is an identity and round trips remain exact to 1e-9 beat', () => {
    const original = clip({ startSec: 2.123456789, duration: 4.987654321, midi: { wave: 'sine', notes: [] } })
    const sameTempo = retempoClip(original, 120, 120)
    expect(sameTempo.startSec).toBe(original.startSec)
    expect(sameTempo.duration).toBe(original.duration)

    for (const tempos of [[120, 90, 120], [120, 77, 200, 120]]) {
      const result = tempos.slice(1).reduce((current, newBpm, index) => ({
        ...current,
        ...retempoClip(current, tempos[index] ?? 120, newBpm ?? 120),
      }), original)

      expect(Math.abs(timeAtTempo(result.startSec, 120) - timeAtTempo(original.startSec, 120))).toBeLessThanOrEqual(1e-9)

      expect(Math.abs(timeAtTempo(result.duration, 120) - timeAtTempo(original.duration, 120))).toBeLessThanOrEqual(1e-9)
    }
  })

  test('supports the tempo bounds of 30 and 300 BPM', () => {
    const midiClip = clip({ midi: { wave: 'sine', notes: [] } })
    expect(retempoClip(midiClip, 30, 300)).toMatchObject({ startSec: 0.2, duration: 0.4 })
    expect(retempoClip(midiClip, 300, 30)).toMatchObject({ startSec: 20, duration: 40 })
  })
})

test('retempoLoopRange moves both boundaries by beats', () => {
  expect(retempoLoopRange({ startSec: 2, endSec: 6 }, 120, 60)).toEqual({ startSec: 4, endSec: 12 })
})

test('retempoAutomationPoints scales every envelope point and preserves its other fields', () => {
  const points: AutomationPoint[] = [
    { id: 'linear', timeSec: 2, value: 0.25, interpolation: 'linear' },
    { id: 'hold', timeSec: 4, value: 0.75, interpolation: 'hold' },
  ]

  expect(retempoAutomationPoints(points, 120, 60)).toEqual([
    { ...points[0], timeSec: 4 },
    { ...points[1], timeSec: 8 },
  ])
})

test('retempoLocators scales locator time and preserves identity and name', () => {
  const locators = [{ id: 'locator-1', timeSec: 2, name: 'Chorus' }, { id: 'locator-2', timeSec: 4 }]

  expect(retempoLocators(locators, 120, 60)).toEqual([
    { id: 'locator-1', timeSec: 4, name: 'Chorus' },
    { id: 'locator-2', timeSec: 8 },
  ])
})
