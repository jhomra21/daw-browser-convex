import 'fake-indexeddb/auto'
import { expect, test } from 'bun:test'
import { convexApi, convexClient } from '~/lib/convex'
import { createLocalProject } from '~/lib/local-project-db'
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
