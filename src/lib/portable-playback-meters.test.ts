import { expect, test } from 'bun:test'
import type { OutputMeterEntry } from '@daw-browser/audio-engine/output-meter'
import { nativeGraphNodeId } from '@daw-browser/audio-engine/native-host-wire'
import type { TrackStereoLevels } from '@daw-browser/audio-engine/audio-engine'
import { createPlaybackMeters } from '~/lib/portable-playback-meters'

type Graph = { masterNodeId: string; nodes: readonly { id: string }[] }

const graphOf = (...ids: string[]): Graph => ({ masterNodeId: '$master', nodes: [...ids, '$master'].map((id) => ({ id })) })
const entry = (id: string, left: number, right = left, clipped = false): OutputMeterEntry => ({ nodeId: nativeGraphNodeId(id), left, right, clipped })

// A session that hands its listener to the test and counts how many it has.
const fakeSession = () => {
  const listeners = new Set<(entries: readonly OutputMeterEntry[]) => void>()

  return {
    listeners,
    session: {
      onOutputMeters: (listener: (entries: readonly OutputMeterEntry[]) => void) => {
        listeners.add(listener)

        return () => listeners.delete(listener)
      },
    },
    push: (...entries: OutputMeterEntry[]) => {
      for (const listener of listeners) listener(entries)
    },
  }
}

const setup = (graph: Graph = graphOf('a', 'b')) => {
  let active: Graph | undefined = graph
  const meters = createPlaybackMeters(() => active)
  const tracks: Array<ReadonlyMap<string, TrackStereoLevels>> = []
  const masters: TrackStereoLevels[] = []

  return { meters, tracks, masters, adopt: (next: Graph | undefined) => { active = next },
    watch: () => ({ stopTracks: meters.subscribeTracks((levels) => tracks.push(levels)), stopMaster: meters.subscribeMaster((levels) => masters.push(levels)) }) }
}

test('a track level arrives under the id the UI uses and the master under "master"', () => {
  const { meters, tracks, masters, watch } = setup()
  const { session, push } = fakeSession()
  watch()
  meters.attach(session)
  push(entry('a', 0.5, 0.25), entry('b', 0.1, 0.1, true), entry('$master', 0.75))
  expect(tracks.at(-1)).toEqual(new Map([['a', { left: 0.5, right: 0.25, clipped: false }], ['b', { left: 0.1, right: 0.1, clipped: true }]]))
  expect(masters.at(-1)).toEqual({ left: 0.75, right: 0.75, clipped: false })
})

test('a node the graph does not name is ignored', () => {
  const { meters, tracks, watch } = setup()
  const { session, push } = fakeSession()
  watch()
  meters.attach(session)
  push(entry('ghost', 0.9))
  expect(tracks).toEqual([])
})

test('the session is measured only while someone listens, and stops when the last listener leaves', () => {
  const { meters, watch } = setup()
  const { session, listeners } = fakeSession()
  meters.attach(session)
  expect(listeners.size).toBe(0)
  const first = watch()
  expect(listeners.size).toBe(1)
  const second = watch()
  expect(listeners.size).toBe(1)
  first.stopTracks()
  first.stopMaster()
  expect(listeners.size).toBe(1)
  second.stopTracks()
  second.stopMaster()
  expect(listeners.size).toBe(0)
})

test('every level goes to zero when the session detaches', () => {
  const { meters, tracks, masters, watch } = setup()
  const { session, push } = fakeSession()
  watch()
  meters.attach(session)
  push(entry('a', 0.5), entry('$master', 0.5))
  meters.attach(undefined)
  expect(tracks.at(-1)).toEqual(new Map([['a', { left: 0, right: 0, clipped: false }]]))
  expect(masters.at(-1)).toEqual({ left: 0, right: 0, clipped: false })
})

test('reset (a pause) zeroes the levels and the next block lights them again', () => {
  const { meters, tracks, masters, watch } = setup()
  const { session, push } = fakeSession()
  watch()
  meters.attach(session)
  push(entry('a', 0.5), entry('$master', 0.5))
  meters.reset()
  expect(tracks.at(-1)?.get('a')).toEqual({ left: 0, right: 0, clipped: false })
  expect(masters.at(-1)?.left).toBe(0)
  push(entry('a', 0.4), entry('$master', 0.4))
  expect(tracks.at(-1)?.get('a')?.left).toBe(0.4)
})

test('a track removed while playing reads zero once and a track added reads from its first block', () => {
  const { meters, tracks, adopt, watch } = setup(graphOf('a', 'b'))
  const { session, push } = fakeSession()
  watch()
  meters.attach(session)
  push(entry('a', 0.5), entry('b', 0.5))
  adopt(graphOf('a', 'c'))
  push(entry('a', 0.5), entry('c', 0.3))
  expect(tracks.at(-1)).toEqual(new Map([['a', { left: 0.5, right: 0.5, clipped: false }], ['c', { left: 0.3, right: 0.3, clipped: false }], ['b', { left: 0, right: 0, clipped: false }]]))
  push(entry('a', 0.5), entry('c', 0.3))
  expect(tracks.at(-1)?.has('b')).toBe(false)
})

test('a new listener hears the latest levels at once, and a new session starts from silence', () => {
  const { meters, masters } = setup()
  const { session, push } = fakeSession()
  meters.subscribeTracks(() => undefined)
  meters.attach(session)
  push(entry('a', 0.5), entry('$master', 0.6))
  const late: Array<ReadonlyMap<string, TrackStereoLevels>> = []
  meters.subscribeTracks((levels) => late.push(levels))
  expect(late[0]?.get('a')?.left).toBe(0.5)
  meters.subscribeMaster((levels) => masters.push(levels))
  expect(masters[0]?.left).toBe(0.6)
  meters.attach(fakeSession().session)
  const fresh: TrackStereoLevels[] = []
  meters.subscribeMaster((levels) => fresh.push(levels))
  expect(fresh[0]?.left).toBe(0)
})

test('a clip is an event: a late listener hears the replayed level without the clip flag, and the next clipped frame still reports it', () => {
  const { meters } = setup()
  const { session, push } = fakeSession()
  meters.subscribeTracks(() => undefined)
  meters.attach(session)
  push(entry('a', 0.5, 0.5, true), entry('$master', 0.6, 0.6, true))
  const tracks: Array<ReadonlyMap<string, TrackStereoLevels>> = []
  const masters: TrackStereoLevels[] = []
  meters.subscribeTracks((levels) => tracks.push(levels))
  meters.subscribeMaster((levels) => masters.push(levels))
  expect(tracks[0]?.get('a')).toEqual({ left: 0.5, right: 0.5, clipped: false })
  expect(masters[0]).toEqual({ left: 0.6, right: 0.6, clipped: false })
  push(entry('a', 0.5, 0.5, true), entry('$master', 0.6, 0.6, true))
  expect(tracks.at(-1)?.get('a')?.clipped).toBe(true)
  expect(masters.at(-1)?.clipped).toBe(true)
})
