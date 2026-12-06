import 'fake-indexeddb/auto'
import { expect, test } from 'bun:test'
import { clampBpm } from '@daw-browser/timeline-core/project-defaults'
import { convexApi, convexClient } from '~/lib/convex'
import { createLocalProject } from '~/lib/local-project-db'
import { createProjectControlClient } from '~/lib/project-control-client'
import { saveLocalProjectState } from '~/lib/local-project-state'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'
import type { HistoryEntry } from '~/lib/undo/types'
import { createTimelineTempo } from './create-timeline-tempo'

const setup = async (overrides: { cloud?: boolean; playing?: boolean; recording?: boolean; cloudMoveActive?: boolean; canChangeCloudTempo?: boolean; refuseCloudCommit?: boolean } = {}) => {
  const project = await createLocalProject(`Tempo control ${crypto.randomUUID()}`)
  const repository = createLocalTimelineRepository(project.id)
  const track = await repository.createTrack({ id: 'instrument', kind: 'instrument' })
  await repository.createClip({ id: 'midi', trackId: track.id, startSec: 3, duration: 2, midi: { wave: 'sine', notes: [] } })
  await saveLocalProjectState(project.id, 'bpm', 120)
  const calls: string[] = []
  const history: HistoryEntry[] = []
  const tracked: Promise<unknown>[] = []
  let playhead = 6
  const realControl = createProjectControlClient({ projectId: project.id, convexClient, convexApi })

  const control = {
    ...realControl,
    previewV1: (request: Parameters<typeof realControl.previewV1>[0]) => realControl.previewV1({ ...request, projectId: project.id }),
    commitV1: (request: Parameters<typeof realControl.commitV1>[0]) => {
      calls.push(`control:${request.actions[0]?.kind}`)

      if (overrides.refuseCloudCommit) return Promise.reject(new Error('Project write was refused.'))

      return realControl.commitV1({ ...request, projectId: project.id })
    },
  }

  const tempo = createTimelineTempo({
    projectId: () => overrides.cloud ? 'cloud-project' : project.id,
    clampBpm,
    control: () => control,
    canChangeCloudTempo: () => overrides.canChangeCloudTempo ?? true,
    cloudMoveActive: () => overrides.cloudMoveActive ?? false,
    isRecording: () => overrides.recording ?? false,
    isPlaying: () => overrides.playing ?? false,
    playheadSec: () => playhead,
    seekPlayhead: (sec) => {
      calls.push(`seek:${sec}`)
      playhead = sec
    },
    refreshLocalTimeline: async () => { calls.push('refresh') },
    reloadAutomation: async () => { calls.push('automation') },
    pushHistory: (entry) => { history.push(entry) },
    trackEdit: (edit) => {
      tracked.push(edit)

      return edit
    },
    notify: (title) => calls.push(`notify:${title}`),
  })

  return { project, repository, control: realControl, tempo, calls, history, tracked, playhead: () => playhead }
}

test('a local tempo change retimes the project, refreshes the views and records one history entry', async () => {
  const { project, repository, tempo, calls, history, tracked } = await setup()

  tempo.changeBpm(90)
  await Promise.all(tracked)

  expect((await repository.loadSnapshot()).clips[0]?.startSec).toBeCloseTo(4, 9)
  expect(calls).toEqual(['refresh', 'automation', 'seek:8'])
  expect(history).toEqual([{ type: 'tempo-change', projectId: project.id, data: { fromBpm: 120, toBpm: 90 } }])
})

test('the playhead keeps its beat while stopped', async () => {
  const { tempo, tracked, playhead } = await setup()

  tempo.changeBpm(90)
  await Promise.all(tracked)

  expect(playhead()).toBeCloseTo(8, 9)
})

test('the playhead of a playing project is left to the transport', async () => {
  const { tempo, tracked, playhead, calls } = await setup({ playing: true })

  tempo.changeBpm(90)
  await Promise.all(tracked)

  expect(playhead()).toBeCloseTo(8, 9)
  expect(calls).toEqual(['refresh', 'automation', 'seek:8'])
})

test('a change to the tempo it already has records nothing', async () => {
  const { tempo, tracked, history, calls } = await setup()

  tempo.changeBpm(120)
  await Promise.all(tracked)

  expect(history).toEqual([])
  expect(calls).toEqual([])
})

test('a cloud tempo change commits the control action once and records one history entry', async () => {
  const { repository, control, tempo, tracked, history, calls, playhead } = await setup({ cloud: true })

  tempo.changeBpm(90.4)
  await Promise.all(tracked)

  expect(calls).toEqual(['control:project.settings.set', 'seek:8'])
  expect(history).toEqual([{ type: 'tempo-change', projectId: 'cloud-project', data: { fromBpm: 120, toBpm: 90 } }])
  expect((await control.snapshotV2()).project.tempoBpm).toBe(90)
  expect((await repository.loadSnapshot()).clips[0]?.startSec).toBeCloseTo(4, 9)
  expect(playhead()).toBeCloseTo(8, 9)
})

test('back-to-back cloud tempo changes serialize against the latest project revision', async () => {
  const { tempo, tracked, history, calls } = await setup({ cloud: true })

  tempo.changeBpm(90)
  tempo.changeBpm(90)
  await Promise.all(tracked)

  expect(calls).toEqual(['control:project.settings.set', 'seek:8'])
  expect(calls).not.toContain('notify:Tempo')
  expect(history).toEqual([{ type: 'tempo-change', projectId: 'cloud-project', data: { fromBpm: 120, toBpm: 90 } }])
})

test('a refused cloud tempo change leaves project tempo and history unchanged', async () => {
  const { control, tempo, tracked, history, calls } = await setup({ cloud: true, refuseCloudCommit: true })

  tempo.changeBpm(90)
  await Promise.all(tracked)

  expect((await control.snapshotV2()).project.tempoBpm).toBe(120)
  expect(history).toEqual([])
  expect(calls).toContain('notify:Tempo')
})

test('a non-owner cannot change a cloud project tempo', async () => {
  const { tempo, tracked, history, calls } = await setup({ cloud: true, canChangeCloudTempo: false })

  tempo.changeBpm(90)
  await Promise.all(tracked)

  expect(calls).toEqual(['notify:Tempo'])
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
