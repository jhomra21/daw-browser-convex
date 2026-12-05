import { expect, test } from 'bun:test'
import type { RuntimeClip, RuntimeTrack } from '~/lib/timeline-runtime-types'
import { makeFreeze } from '~/lib/freeze/freeze-test-fixtures'
import { planMidiConsolidate } from './timeline-consolidate'

const BPM = 120
const allowed = () => true

const midiClip = (id: string, startSec: number, duration: number, notes: Array<{ id: string; beat: number; length: number }> = []): RuntimeClip => ({
  id,
  historyRef: `${id}-ref`,
  name: id,
  buffer: null,
  startSec,
  duration,
  color: '#123456',
  midi: { wave: 'sine', notes: notes.map((note) => ({ ...note, pitch: 60 })) },
})

const audioClip = (id: string, startSec: number, duration: number): RuntimeClip => ({
  id, historyRef: `${id}-ref`, name: id, buffer: null, startSec, duration, color: '#abcdef', sourceAssetKey: 'asset-1', sourceKind: 'upload',
})

const track = (id: string, clips: RuntimeClip[], overrides: Partial<RuntimeTrack> = {}): RuntimeTrack => ({
  id, name: id, volume: 0.8, kind: 'instrument', clips, ...overrides,
})

const plan = (tracks: RuntimeTrack[], selected: string[], range: Parameters<typeof planMidiConsolidate>[0]['range'] = null, canEditClip: (clipId: string) => boolean = allowed) => (
  planMidiConsolidate({ tracks, bpm: BPM, canEditClip, selectedClipIds: new Set(selected), range })
)

test('two selected clips on a track become one create spanning them, and both are sources', () => {
  const keys = track('t1', [midiClip('a', 2, 2, [{ id: 'n1', beat: 0, length: 1 }]), midiClip('b', 6, 2, [{ id: 'n2', beat: 1, length: 1 }])])
  const result = plan([keys], ['a', 'b'])

  expect(result.reason).toBeUndefined()
  expect(result.plan).toHaveLength(1)
  expect(result.plan[0]?.sources.map((clip) => clip.id)).toEqual(['a', 'b'])
  expect(result.plan[0]?.creates).toHaveLength(1)
  expect(result.plan[0]?.creates[0]).toMatchObject({ startSec: 2, duration: 6, name: 'a' })
  expect(result.plan[0]?.creates[0]?.midi?.notes.map((note) => note.beat)).toEqual([0, 9])
})

test('each track with two or more selected clips is consolidated on its own', () => {
  const tracks = [
    track('t1', [midiClip('a', 0, 2), midiClip('b', 2, 2)]),
    track('t2', [midiClip('c', 0, 2), midiClip('d', 4, 2)]),
    track('t3', [midiClip('e', 0, 2)]),
  ]

  const result = plan(tracks, ['a', 'b', 'c', 'd', 'e'])

  expect(result.plan.map((item) => item.trackId)).toEqual(['t1', 't2'])
})

test('one clip, or nothing selected, is nothing to consolidate and carries no reason', () => {
  const keys = track('t1', [midiClip('a', 0, 2), midiClip('b', 2, 2)])

  expect(plan([keys], ['a'])).toEqual({ plan: [] })
  expect(plan([keys], [])).toEqual({ plan: [] })
})

test('a clip the user cannot edit is left out', () => {
  const keys = track('t1', [midiClip('a', 0, 2), midiClip('b', 2, 2), midiClip('c', 4, 2)])
  const result = plan([keys], ['a', 'b', 'c'], null, (clipId) => clipId !== 'c')

  expect(result.plan[0]?.sources.map((clip) => clip.id)).toEqual(['a', 'b'])
})

test('an audio clip in the selection refuses the command with a reason', () => {
  const tracks = [track('t1', [midiClip('a', 0, 2), midiClip('b', 2, 2)]), track('t2', [audioClip('x', 0, 2), audioClip('y', 2, 2)], { kind: 'audio' })]

  expect(plan(tracks, ['a', 'b', 'x'])).toEqual({ plan: [], reason: 'Consolidate of audio clips is not available yet' })
})

test('a frozen track refuses the command with a reason', () => {
  const keys = track('t1', [midiClip('a', 0, 2), midiClip('b', 2, 2)], { freeze: makeFreeze({ trackId: 't1' }) })

  expect(plan([keys], ['a', 'b'])).toEqual({ plan: [], reason: 'Consolidate creates a new clip, which a frozen track does not allow. Unfreeze the track first.' })
})

test('a time range consolidates the part of each clip inside it and keeps the parts outside as clips', () => {
  const keys = track('t1', [midiClip('a', 0, 3), midiClip('b', 4, 4)])
  const result = plan([keys], [], { startSec: 1, endSec: 5, trackIds: ['t1'], primaryTrackId: 't1' })
  const creates = result.plan[0]?.creates ?? []

  expect(result.plan[0]?.sources.map((clip) => clip.id)).toEqual(['a', 'b'])
  expect(creates.map((create) => [create.startSec, create.duration])).toEqual([[1, 4], [0, 1], [5, 3]])
})

test('a time range makes one clip per track spanning exactly the range, even around a single clip or a part of one', () => {
  const tracks = [
    track('t1', [midiClip('a', 2, 1), midiClip('b', 6, 1)]),
    track('t2', [midiClip('c', 2, 1)]),
    track('t3', [midiClip('d', 0, 8)]),
    track('t4', []),
  ]

  const result = plan(tracks, [], { startSec: 0, endSec: 10, trackIds: ['t1', 't2', 't3', 't4'], primaryTrackId: 't1' })

  expect(result.plan.map((item) => [item.trackId, item.creates[0]?.startSec, item.creates[0]?.duration])).toEqual([['t1', 0, 10], ['t2', 0, 10], ['t3', 0, 10]])
  expect(result.plan[2]?.creates).toHaveLength(1)
})

test('a time range inside one clip cuts it and keeps its outside parts', () => {
  const result = plan([track('t1', [midiClip('a', 0, 8)])], [], { startSec: 2, endSec: 4, trackIds: ['t1'], primaryTrackId: 't1' })

  expect(result.plan[0]?.creates.map((create) => [create.startSec, create.duration])).toEqual([[2, 2], [0, 2], [4, 4]])
})

test('a time range ignores selected clips and tracks outside it', () => {
  const tracks = [track('t1', [midiClip('a', 0, 2), midiClip('b', 2, 2)]), track('t2', [midiClip('c', 0, 2), midiClip('d', 2, 2)])]
  const result = plan(tracks, ['c', 'd'], { startSec: 0, endSec: 4, trackIds: ['t1'], primaryTrackId: 't1' })

  expect(result.plan.map((item) => item.trackId)).toEqual(['t1'])
})

test('a merge that would hold more than 500 events is refused with a reason', () => {
  const many = Array.from({ length: 300 }, (_, index) => ({ id: `n${index}`, beat: index / 100, length: 0.001 }))
  const keys = track('t1', [midiClip('a', 0, 2, many), midiClip('b', 4, 2, many.map((note) => ({ ...note, id: `m${note.id}` })))])

  expect(plan([keys], ['a', 'b']).reason).toBe('The merged clip would hold more than 500 MIDI events')
})

test('overlapping clips refuse the command with a reason, a time range that trims the overlap away does not', () => {
  const keys = track('t1', [midiClip('a', 0, 3), midiClip('b', 2, 4)])

  expect(plan([keys], ['a', 'b'])).toEqual({ plan: [], reason: 'Clips overlap; move them apart before consolidating' })
  expect(plan([keys], [], { startSec: 3, endSec: 6, trackIds: ['t1'], primaryTrackId: 't1' }).reason).toBeUndefined()
  expect(plan([keys], [], { startSec: 1, endSec: 6, trackIds: ['t1'], primaryTrackId: 't1' }).reason).toBe('Clips overlap; move them apart before consolidating')
})
