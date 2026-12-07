import 'fake-indexeddb/auto'
import { expect, test } from 'bun:test'
import { createRoot, createSignal, createStore, flush } from 'solid-js'
import { clampBpm } from '@daw-browser/timeline-core/project-defaults'
import { convexApi, convexClient } from '~/lib/convex'
import { createLocalProject } from '~/lib/local-project-db'
import { createProjectControlClient } from '~/lib/project-control-client'
import { saveLocalProjectState } from '~/lib/local-project-state'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'
import type { HistoryEntry } from '~/lib/undo/types'
import { createTimelineTempo } from './create-timeline-tempo'

type Arrival = 'before-commit-resolves' | 'after-commit-resolves' | 'never'

type Overrides = { cloud?: boolean; playing?: boolean; recording?: boolean; cloudMoveActive?: boolean; canChangeCloudTempo?: boolean; refuseCloudCommit?: boolean; playheadDuringWrite?: number }

const arrivalHooks = (arrival: Arrival) => ({ arrival })

const setup = async (overrides: Overrides = {}) => {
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
  const [openProjectId, setOpenProjectId] = createSignal(overrides.cloud ? 'cloud-project' : project.id)
  const hooks = arrivalHooks(overrides.cloud ? 'after-commit-resolves' : 'never')
  const commit = Promise.withResolvers<void>()

  // The query adapter hands the timeline one long-lived store proxy; a new snapshot changes its fields, never its identity.
  const [view, setView] = createStore<{ project?: { projectId: string; tempoBpm: number } }>({
    project: overrides.cloud ? { projectId: 'cloud-project', tempoBpm: 120 } : undefined,
  })

  const subscriptionShows = (projectId: string, tempoBpm: number) => {
    setView((draft) => {
      if (!draft.project) {
        draft.project = { projectId, tempoBpm }

        return
      }

      draft.project.projectId = projectId
      draft.project.tempoBpm = tempoBpm
    })
    flush()
  }

  const control = {
    ...realControl,
    previewV1: (request: Parameters<typeof realControl.previewV1>[0]) => realControl.previewV1({ ...request, projectId: project.id }),
    commitV1: (request: Parameters<typeof realControl.commitV1>[0]) => {
      calls.push(`control:${request.actions[0]?.kind}`)

      if (overrides.refuseCloudCommit) return Promise.reject(new Error('Project write was refused.'))

      const committed = realControl.commitV1({ ...request, projectId: project.id })
      const action = request.actions[0]

      if (action?.kind !== 'project.settings.set' || action.tempoBpm === undefined) return committed
      const { tempoBpm } = action
      const { arrival } = hooks

      // The transport kept running at the old tempo while the write was in flight.
      if (overrides.playheadDuringWrite !== undefined) playhead = overrides.playheadDuringWrite

      const settled = committed.then((result) => {
        commit.resolve()

        if (arrival === 'before-commit-resolves') subscriptionShows('cloud-project', tempoBpm)

        return result
      })

      if (arrival === 'after-commit-resolves') void settled.then(() => queueMicrotask(() => subscriptionShows('cloud-project', tempoBpm)))

      return settled
    },
  }

  const tempo = createRoot(() => createTimelineTempo({
    projectId: openProjectId,
    clampBpm,
    control: () => control,
    canChangeCloudTempo: () => overrides.canChangeCloudTempo ?? true,
    cloudMoveActive: () => overrides.cloudMoveActive ?? false,
    isRecording: () => overrides.recording ?? false,
    isPlaying: () => overrides.playing ?? false,
    playheadSec: () => playhead,
    cloudProject: () => view.project,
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
  }))

  // Lets a write's commit continuation, then a subscription queued behind it, run.
  const settle = async () => {
    await Promise.all(tracked)
    await Promise.resolve()
    await Promise.resolve()
  }

  return { project, repository, control: realControl, tempo, calls, history, tracked, hooks, committed: commit.promise, settle, playhead: () => playhead, subscriptionShows, switchProject: setOpenProjectId }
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
  const { repository, control, tempo, settle, history, calls, playhead } = await setup({ cloud: true })

  tempo.changeBpm(90.4)
  await settle()

  expect(calls).toEqual(['control:project.settings.set', 'seek:8'])
  expect(history).toEqual([{ type: 'tempo-change', projectId: 'cloud-project', data: { fromBpm: 120, toBpm: 90 } }])
  expect((await control.snapshotV2()).project.tempoBpm).toBe(90)
  expect((await repository.loadSnapshot()).clips[0]?.startSec).toBeCloseTo(4, 9)
  expect(playhead()).toBeCloseTo(8, 9)
})

test('back-to-back cloud tempo changes serialize against the latest project revision', async () => {
  const { tempo, settle, history, calls } = await setup({ cloud: true })

  tempo.changeBpm(90)
  tempo.changeBpm(90)
  await settle()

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

const seeks = (calls: string[]) => calls.filter((call) => call.startsWith('seek:'))

test('another client changing a playing cloud project tempo locates the transport to the same beat', async () => {
  const { subscriptionShows, calls, playhead } = await setup({ cloud: true, playing: true })

  subscriptionShows('cloud-project', 90)

  expect(seeks(calls)).toEqual(['seek:8'])
  expect(playhead()).toBeCloseTo(8, 9)
})

test('another client changing the tempo of a paused cloud project keeps the playhead on its beat, as an own change does', async () => {
  const { subscriptionShows, calls } = await setup({ cloud: true })

  subscriptionShows('cloud-project', 90)

  expect(seeks(calls)).toEqual(['seek:8'])
})

test('successive remote tempo changes each locate from the playhead they found', async () => {
  const { subscriptionShows, calls } = await setup({ cloud: true, playing: true })

  subscriptionShows('cloud-project', 90)
  subscriptionShows('cloud-project', 180)

  expect(seeks(calls)).toEqual(['seek:8', 'seek:4'])
})

test('a remote tempo change leaves the take being recorded where it is', async () => {
  const { subscriptionShows, calls } = await setup({ cloud: true, playing: true, recording: true })

  subscriptionShows('cloud-project', 90)

  expect(seeks(calls)).toEqual([])
})

test('opening or switching to a cloud project does not locate', async () => {
  const { subscriptionShows, switchProject, calls } = await setup({ cloud: true, playing: true })

  switchProject('other-project')
  flush()
  subscriptionShows('other-project', 90)
  subscriptionShows('cloud-project', 150)
  switchProject('cloud-project')
  flush()

  expect(seeks(calls)).toEqual([])
})

test('a local project tempo is not located by the cloud subscription', async () => {
  const { subscriptionShows, calls } = await setup({ playing: true })

  subscriptionShows('cloud-project', 90)

  expect(seeks(calls)).toEqual([])
})

for (const arrival of ['before-commit-resolves', 'after-commit-resolves'] as const) {
  test(`an own cloud tempo change locates once, from the current playhead, when the subscription shows it ${arrival.replaceAll('-', ' ')}`, async () => {
    const { tempo, settle, calls, hooks } = await setup({ cloud: true, playing: true, playheadDuringWrite: 9 })

    hooks.arrival = arrival
    tempo.changeBpm(90)
    await settle()

    expect(seeks(calls)).toEqual(['seek:12'])
  })

  test(`an own undo or redo of the tempo locates once, through the subscription, ${arrival.replaceAll('-', ' ')}`, async () => {
    const { tempo, subscriptionShows, calls } = await setup({ cloud: true, playing: true })

    // The history replay commits, then reports the change; the subscription races that report.
    if (arrival === 'before-commit-resolves') subscriptionShows('cloud-project', 90)
    await tempo.applyChange({ fromBpm: 120, toBpm: 90 })

    if (arrival === 'after-commit-resolves') subscriptionShows('cloud-project', 90)

    expect(seeks(calls)).toEqual(['seek:8'])
  })
}

test('reporting a cloud change does not locate or wait for the subscription', async () => {
  const { tempo, calls } = await setup({ cloud: true, playing: true })

  await tempo.applyChange({ fromBpm: 120, toBpm: 90 })

  expect(seeks(calls)).toEqual([])
})

test('a cloud write the subscription never shows does not block the writes behind it', async () => {
  const { tempo, settle, calls, hooks } = await setup({ cloud: true, playing: true })

  hooks.arrival = 'never'
  tempo.changeBpm(90)
  tempo.changeBpm(110)
  await settle()

  expect(calls.filter((call) => call === 'control:project.settings.set')).toHaveLength(2)
})

test('a remote change in another project locates while a write in the first project is unshown', async () => {
  const { tempo, settle, calls, hooks, committed, switchProject, subscriptionShows } = await setup({ cloud: true, playing: true })

  hooks.arrival = 'never'
  tempo.changeBpm(90)
  await committed
  switchProject('project-b')
  flush()
  subscriptionShows('project-b', 120)
  subscriptionShows('project-b', 90)
  await settle()

  expect(seeks(calls)).toEqual(['seek:8'])
})

test('a snapshot that jumps 120 to 90 over an own write of 110 to 90 locates once', async () => {
  const { tempo, settle, calls, hooks } = await setup({ cloud: true, playing: true })

  hooks.arrival = 'never'
  tempo.changeBpm(110)
  await settle()
  hooks.arrival = 'after-commit-resolves'
  tempo.changeBpm(90)
  await settle()

  expect(seeks(calls)).toEqual(['seek:8'])
})

test('an own cloud change is left where it is while a take records', async () => {
  const { tempo, settle, calls } = await setup({ cloud: true, playing: true, recording: true })

  tempo.changeBpm(90)
  await settle()

  expect(seeks(calls)).toEqual([])
})
