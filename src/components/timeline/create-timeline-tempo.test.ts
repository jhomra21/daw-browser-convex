import 'fake-indexeddb/auto'
import { expect, test } from 'bun:test'
import { clampBpm } from '@daw-browser/timeline-core/project-defaults'
import { createLocalProject } from '~/lib/local-project-db'
import { saveLocalProjectState } from '~/lib/local-project-state'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'
import type { HistoryEntry } from '~/lib/undo/types'
import { createTimelineTempo } from './create-timeline-tempo'

const setup = async (overrides: { cloud?: boolean; playing?: boolean; recording?: boolean; cloudMoveActive?: boolean } = {}) => {
  const project = await createLocalProject(`Tempo control ${crypto.randomUUID()}`)
  const repository = createLocalTimelineRepository(project.id)
  const track = await repository.createTrack({ id: 'instrument', kind: 'instrument' })
  await repository.createClip({ id: 'midi', trackId: track.id, startSec: 3, duration: 2, midi: { wave: 'sine', notes: [] } })
  await saveLocalProjectState(project.id, 'bpm', 120)
  const calls: string[] = []
  const history: HistoryEntry[] = []
  const tracked: Promise<unknown>[] = []
  let playhead = 6

  const tempo = createTimelineTempo({
    projectId: () => overrides.cloud ? 'cloud-project' : project.id,
    clampBpm,
    setCloudBpm: (bpm) => calls.push(`cloud:${bpm}`),
    cloudMoveActive: () => overrides.cloudMoveActive ?? false,
    isRecording: () => overrides.recording ?? false,
    isPlaying: () => overrides.playing ?? false,
    playheadSec: () => playhead,
    seekPlayhead: (sec) => { playhead = sec },
    refreshLocalTimeline: async () => { calls.push('refresh') },
    reloadAutomation: async () => { calls.push('automation') },
    pushHistory: (entry) => { history.push(entry) },
    trackEdit: (edit) => {
      tracked.push(edit)

      return edit
    },
    notify: (title) => calls.push(`notify:${title}`),
  })

  return { project, repository, tempo, calls, history, tracked, playhead: () => playhead }
}

test('a local tempo change retimes the project, refreshes the views and records one history entry', async () => {
  const { project, repository, tempo, calls, history, tracked } = await setup()

  tempo.changeBpm(90)
  await Promise.all(tracked)

  expect((await repository.loadSnapshot()).clips[0]?.startSec).toBeCloseTo(4, 9)
  expect(calls).toEqual(['refresh', 'automation'])
  expect(history).toEqual([{ type: 'tempo-change', projectId: project.id, data: { fromBpm: 120, toBpm: 90 } }])
})

test('the playhead keeps its beat while stopped', async () => {
  const { tempo, tracked, playhead } = await setup()

  tempo.changeBpm(90)
  await Promise.all(tracked)

  expect(playhead()).toBeCloseTo(8, 9)
})

test('the playhead of a playing project is left to the transport', async () => {
  const { tempo, tracked, playhead } = await setup({ playing: true })

  tempo.changeBpm(90)
  await Promise.all(tracked)

  expect(playhead()).toBe(6)
})

test('a change to the tempo it already has records nothing', async () => {
  const { tempo, tracked, history, calls } = await setup()

  tempo.changeBpm(120)
  await Promise.all(tracked)

  expect(history).toEqual([])
  expect(calls).toEqual([])
})

test('a cloud project only writes its tempo setting, as before', async () => {
  const { tempo, tracked, history, calls } = await setup({ cloud: true })

  tempo.changeBpm(90.4)

  expect(calls).toEqual(['cloud:90'])
  expect(tracked).toEqual([])
  expect(history).toEqual([])
})

test('a project being moved to the cloud keeps its tempo', async () => {
  const { tempo, calls, tracked } = await setup({ cloudMoveActive: true })

  tempo.changeBpm(90)

  expect(calls).toEqual([])
  expect(tracked).toEqual([])
})

test('a local tempo change waits for the take in progress, which captured the tempo when it started', async () => {
  const { repository, tempo, calls, tracked } = await setup({ recording: true })

  tempo.changeBpm(90)

  expect(calls).toEqual(['notify:Tempo'])
  expect(tracked).toEqual([])
  expect((await repository.loadSnapshot()).clips[0]?.startSec).toBe(3)
})
