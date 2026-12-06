import 'fake-indexeddb/auto'
import { expect, test } from 'bun:test'
import { convexApi, convexClient } from '~/lib/convex'
import { createLocalProject } from '~/lib/local-project-db'
import { createProjectControlClient } from '~/lib/project-control-client'
import { saveLocalProjectState } from '~/lib/local-project-state'
import { unusedHistoryActions } from '~/test-support/unused-history-actions'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'
import type { ProjectTempoChange } from '~/lib/timeline-repository/types'
import { buildTempoHistoryEntry } from './builders'
import { execRedo, execUndo, type Deps } from './exec'

const setup = async () => {
  const project = await createLocalProject(`Tempo history ${crypto.randomUUID()}`)
  const repository = createLocalTimelineRepository(project.id)
  const track = await repository.createTrack({ id: 'instrument', kind: 'instrument' })
  await repository.createClip({ id: 'midi', trackId: track.id, startSec: 3, duration: 2, midi: { wave: 'sine', notes: [] } })
  await saveLocalProjectState(project.id, 'bpm', 120)
  const applied: ProjectTempoChange[] = []

  const deps: Deps = {
    convexClient,
    convexApi,
    getTracks: () => [],
    getHistoryEntries: () => [],
    projectId: project.id,
    userId: 'user',
    persistLocalMix: () => undefined,
    grantTrackWrite: () => undefined,
    grantClipWrite: () => undefined,
    actions: { ...unusedHistoryActions, applyProjectTempo: (change) => { applied.push(change) } },
  }

  return { project, repository, deps, applied }
}

const midiStart = async (repository: ReturnType<typeof createLocalTimelineRepository>) => (await repository.loadSnapshot()).clips[0]?.startSec

test('undoing a tempo change puts the exact seconds back and redo applies it again', async () => {
  const { project, repository, deps, applied } = await setup()
  await repository.setProjectTempo(90)
  const entry = buildTempoHistoryEntry({ projectId: project.id, fromBpm: 120, toBpm: 90 })
  expect(entry.type).toBe('tempo-change')
  expect(await midiStart(repository)).toBeCloseTo(4, 9)

  await execUndo(entry, deps)
  expect(await midiStart(repository)).toBe(3)
  expect(applied.map(({ fromBpm, toBpm }) => [fromBpm, toBpm])).toEqual([[90, 120]])

  await execRedo(entry, deps)
  expect(await midiStart(repository)).toBeCloseTo(4, 9)
  expect(applied.map(({ fromBpm, toBpm }) => [fromBpm, toBpm])).toEqual([[90, 120], [120, 90]])
})

test('replaying a tempo entry for a project that is already at the target tempo changes nothing', async () => {
  const { project, repository, deps, applied } = await setup()

  await execUndo(buildTempoHistoryEntry({ projectId: project.id, fromBpm: 120, toBpm: 90 }), deps)

  expect(await midiStart(repository)).toBe(3)
  expect(applied).toEqual([])
})

test('cloud tempo undo and redo replay project settings through the control client', async () => {
  const project = await createLocalProject(`Cloud tempo history ${crypto.randomUUID()}`)
  const repository = createLocalTimelineRepository(project.id)
  const track = await repository.createTrack({ id: 'instrument', kind: 'instrument' })
  await repository.createClip({ id: 'midi', trackId: track.id, startSec: 3, duration: 2, midi: { wave: 'sine', notes: [] } })
  const local = createProjectControlClient({ projectId: project.id, convexClient, convexApi })
  const actions: string[] = []
  const applied: ProjectTempoChange[] = []

  const control = {
    ...local,
    previewV1: (request: Parameters<typeof local.previewV1>[0]) => local.previewV1({ ...request, projectId: project.id }),
    commitV1: (request: Parameters<typeof local.commitV1>[0]) => {
      actions.push(`${request.actions[0]?.kind}:${request.actions[0]?.kind === 'project.settings.set' ? request.actions[0].tempoBpm : ''}`)

      return local.commitV1({ ...request, projectId: project.id })
    },
  }

  const deps: Deps = {
    convexClient,
    convexApi,
    getTracks: () => [],
    getHistoryEntries: () => [],
    projectId: 'cloud-project',
    userId: 'user',
    persistLocalMix: () => undefined,
    grantTrackWrite: () => undefined,
    grantClipWrite: () => undefined,
    controlClient: control,
    actions: { ...unusedHistoryActions, applyProjectTempo: (change) => { applied.push(change) } },
  }

  const entry = buildTempoHistoryEntry({ projectId: 'cloud-project', fromBpm: 120, toBpm: 90 })

  await local.commitV1({
    version: 'v1',
    projectId: project.id,
    expectedRevision: (await local.snapshotV2()).project.revision,
    idempotencyKey: crypto.randomUUID(),
    actions: [{ kind: 'project.settings.set', tempoBpm: 90 }],
  })
  await execUndo(entry, deps)
  expect((await local.snapshotV2()).project.tempoBpm).toBe(120)

  await execRedo(entry, deps)
  expect((await local.snapshotV2()).project.tempoBpm).toBe(90)
  expect(actions).toEqual(['project.settings.set:120', 'project.settings.set:90'])
  expect(applied).toEqual([{ fromBpm: 90, toBpm: 120 }, { fromBpm: 120, toBpm: 90 }])
})
