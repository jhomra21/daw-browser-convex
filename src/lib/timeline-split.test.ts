import { expect, test } from 'bun:test'
import { splitClip } from '@daw-browser/timeline-core/split-clip'
import { createSplitGate, planTimelineSplit, timelineSplitTarget } from './timeline-split'
import type { RuntimeClip, RuntimeTrack } from '~/lib/timeline-runtime-types'

const BPM = 120

const audioClip = (): RuntimeClip => ({
  id: 'audio-1',
  historyRef: 'audio-ref-1',
  name: 'Vocal',
  buffer: null,
  startSec: 1,
  duration: 8,
  color: '#abcdef',
  sampleUrl: '/api/samples/p/asset-1',
  sourceAssetKey: 'asset-1',
  sourceKind: 'upload',
  sourceDurationSec: 20,
  sourceSampleRate: 48_000,
  sourceChannelCount: 2,
  leftPadSec: 0.5,
  bufferOffsetSec: 2,
  audioWarp: { enabled: true, mode: 'repitch', sourceBpm: 100, sourceBeatOffset: 0.25 },
  fades: { fadeInSec: 1, fadeOutSec: 1.5, fadeInCurve: 0, fadeOutCurve: 0 },
})

const midiClip = (): RuntimeClip => ({
  id: 'midi-1',
  historyRef: 'midi-ref-1',
  name: 'Keys',
  buffer: null,
  startSec: 0,
  duration: 8,
  color: '#123456',
  midi: { wave: 'sine', notes: [] },
  midiOffsetBeats: 3,
})

const track = (id: string, clips: RuntimeClip[]): RuntimeTrack => ({
  id,
  name: id,
  volume: 0.8,
  kind: 'audio',
  clips,
})

const tracks = [track('t1', [audioClip()]), track('t2', [midiClip()])]
const allowed = (_clipId: string) => true

const plan = (target: Parameters<typeof planTimelineSplit>[0]['target'], canSplitClip = allowed) => (
  planTimelineSplit({ tracks, bpm: BPM, canSplitClip, target })
)

test('splits an audio clip at the insert marker into the halves splitClip computes', () => {
  const [planned] = plan(timelineSplitTarget(null, { sec: 3, trackIds: ['t1'] }))
  const expected = splitClip({ ...audioClip(), bufferDurationSec: undefined }, 3, BPM)

  if (!expected) throw new Error('splitClip refused a cut inside the clip')
  expect(planned?.clip.id).toBe('audio-1')
  expect(planned?.trackId).toBe('t1')
  expect(planned?.left).toEqual(expected.left)
  expect(planned?.creates).toHaveLength(1)

  const [right] = planned?.creates ?? []
  expect(right?.startSec).toBe(3)
  expect(right?.duration).toBe(6)
  expect(right?.timing).toEqual({
    leftPadSec: expected.right.leftPadSec,
    bufferOffsetSec: expected.right.bufferOffsetSec,
    midiOffsetBeats: expected.right.midiOffsetBeats,
  })
  expect(right?.audioWarp).toEqual(expected.right.audioWarp)
  expect(right?.fades).toEqual(expected.right.fades)
  expect(right?.historyRef).toBeUndefined()
  expect(planned?.left.startSec).toBe(1)
  expect(planned?.left.duration).toBe(2)
})

test('splits a MIDI clip at the marker and moves the right half into the clip by beats', () => {
  const [planned] = plan(timelineSplitTarget(null, { sec: 2, trackIds: ['t2'] }))
  const expected = splitClip(midiClip(), 2, BPM)

  if (!expected) throw new Error('the MIDI clip must split at 2s')
  expect(planned?.left).toEqual(expected.left)
  expect(planned?.creates[0]?.startSec).toBe(2)
  expect(planned?.creates[0]?.duration).toBe(6)
  expect(planned?.creates[0]?.timing?.midiOffsetBeats).toBe(3 + 2 * BPM / 60)
  expect(planned?.creates[0]?.midi).toEqual(midiClip().midi)
})

test('a time selection splits every clip on its tracks at both edges into three pieces', () => {
  const [planned] = plan(timelineSplitTarget({ startSec: 3, endSec: 6, trackIds: ['t1'], primaryTrackId: 't1' }, { sec: 0, trackIds: [] }))
  const first = splitClip({ ...audioClip(), bufferDurationSec: undefined }, 3, BPM)

  if (!first) throw new Error('splitClip refused the first cut')
  const second = splitClip({ ...audioClip(), ...first.right, bufferDurationSec: undefined }, 6, BPM)

  expect(planned?.left).toEqual(first.left)
  expect(planned?.creates.map((piece) => [piece.startSec, piece.duration])).toEqual([[3, 3], [6, 3]])
  expect(planned?.creates[0]?.timing?.bufferOffsetSec).toBe(first.right.bufferOffsetSec)
  expect(planned?.creates[0]?.fades).toEqual(second?.left.fades)
  expect(planned?.creates[1]?.timing?.bufferOffsetSec).toBe(second?.right.bufferOffsetSec)
  expect(planned?.creates[1]?.fades).toEqual(second?.right.fades)
})

test('a time selection edge outside the clip cuts only at the edge inside it', () => {
  const [planned] = plan(timelineSplitTarget({ startSec: 0, endSec: 4, trackIds: ['t1'], primaryTrackId: 't1' }, { sec: 0, trackIds: [] }))

  expect(planned?.left.duration).toBe(3)
  expect(planned?.creates.map((piece) => [piece.startSec, piece.duration])).toEqual([[4, 5]])
})

test('plans nothing when the marker is outside every clip, on an edge, or on another track', () => {
  expect(plan(timelineSplitTarget(null, { sec: 20, trackIds: ['t1'] }))).toEqual([])
  expect(plan(timelineSplitTarget(null, { sec: 1, trackIds: ['t1'] }))).toEqual([])
  expect(plan(timelineSplitTarget(null, { sec: 9, trackIds: ['t1'] }))).toEqual([])
  expect(plan(timelineSplitTarget(null, { sec: 3, trackIds: ['t2', 'missing'] })).map((entry) => entry.clip.id)).toEqual(['midi-1'])
  expect(plan(timelineSplitTarget(null, { sec: 3, trackIds: [] }))).toEqual([])
})

test('skips clips the user cannot write', () => {
  expect(plan(timelineSplitTarget(null, { sec: 3, trackIds: ['t1', 't2'] }), (clipId) => clipId !== 'audio-1').map((entry) => entry.clip.id)).toEqual(['midi-1'])
})

test('a single clip target splits that clip at the marker whatever tracks the marker is on', () => {
  const planned = plan({ cuts: [3], clipId: 'audio-1' })

  expect(planned.map((entry) => entry.clip.id)).toEqual(['audio-1'])
  expect(plan({ cuts: [30], clipId: 'audio-1' })).toEqual([])
})

test('a clip is refused a second split until the first one has finished', () => {
  const gate = createSplitGate()
  const [first] = plan({ cuts: [3], clipId: 'audio-1' })
  const [second] = plan({ cuts: [4], clipId: 'audio-1' })

  if (!first || !second) throw new Error('Expected both splits to plan')
  const release = gate.claim([first])

  expect(release).toBeDefined()
  expect(gate.claim([second])).toBeUndefined()
  release?.()
  expect(gate.claim([second])).toBeDefined()
})
