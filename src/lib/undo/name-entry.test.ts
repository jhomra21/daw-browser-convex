import 'fake-indexeddb/auto'
import { expect, test } from 'bun:test'
import type { Track } from '@daw-browser/timeline-core/types'
import { convexApi, convexClient } from '~/lib/convex'
import { createLocalProject } from '~/lib/local-project-db'
import { createProjectControlClient } from '~/lib/project-control-client'
import { commitProjectAction } from '~/lib/project-control-commit'
import { timelineRenameAction } from '~/lib/timeline-rename'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'
import { unusedHistoryActions } from '~/test-support/unused-history-actions'
import { buildNameHistoryEntry } from './builders'
import { execRedo, execUndo, type Deps } from './exec'
import type { HistoryEntry } from './types'

const midi = { wave: 'sine' as const, notes: [{ id: 'n', beat: 0, length: 2, pitch: 60, velocity: 1 }] }

const setup = async (historyFor: (ids: { clipId: string; projectId: string }) => HistoryEntry[] = () => []) => {
  const project = await createLocalProject(`Name entry ${crypto.randomUUID()}`)
  const repository = createLocalTimelineRepository(project.id)
  const keys = await repository.createTrack({ name: 'Keys', kind: 'instrument' })
  const clip = await repository.createClip({ trackId: keys.id, startSec: 0, duration: 2, name: 'Intro', midi })
  const control = createProjectControlClient({ projectId: project.id, convexClient, convexApi })

  // After a reload a clip's history ref is its own id.
  const tracks: Track[] = [
    { id: keys.id, name: 'Keys', volume: 1, kind: 'instrument', clips: [{ id: clip.id, name: 'Intro', startSec: 0, duration: 2, color: 'clip-midi' }] },
  ]

  const deps: Deps = {
    convexClient,
    convexApi,
    getTracks: () => tracks,
    getHistoryEntries: () => historyFor({ clipId: clip.id, projectId: project.id }),
    projectId: project.id,
    userId: 'user',
    persistLocalMix: () => undefined,
    grantTrackWrite: () => undefined,
    grantClipWrite: () => undefined,
    controlClient: control,
    actions: { ...unusedHistoryActions, refreshLocalTimeline: async () => undefined },
  }

  const clipName = async () => (await control.snapshotV2()).clips.find((candidate) => candidate.id === clip.id)?.name
  const collaboratorRenames = (name: string) => commitProjectAction(control, project.id, () => timelineRenameAction({ kind: 'clip', id: clip.id }, name))

  return { projectId: project.id, clipId: clip.id, deps, clipName, collaboratorRenames }
}

test('a clip rename resolves through a consolidation that recreated the clip under a new id', async () => {
  const { projectId, deps, clipName, collaboratorRenames } = await setup(({ clipId, projectId }) => [
    { type: 'section-edit', projectId, data: { entries: [{ type: 'clip-delete', projectId, data: { items: [], recreatedClips: [{ clipRef: 'consolidated-away', clipId }] } }] } },
  ])

  await collaboratorRenames('Lead')
  await execUndo(buildNameHistoryEntry({ projectId, target: 'clip', ref: 'consolidated-away', from: 'Intro', to: 'Lead' }), deps)
  expect(await clipName()).toBe('Intro')
})

test('undo and redo leave a name that someone else changed since', async () => {
  const { projectId, clipId, deps, clipName, collaboratorRenames } = await setup()
  const entry = buildNameHistoryEntry({ projectId, target: 'clip', ref: clipId, from: 'Intro', to: 'Lead' })

  await collaboratorRenames('Synth')
  await execUndo(entry, deps)
  expect(await clipName()).toBe('Synth')

  await execRedo(entry, deps)
  expect(await clipName()).toBe('Synth')
})

test('undo and redo write when the name is still the one the entry expects', async () => {
  const { projectId, clipId, deps, clipName, collaboratorRenames } = await setup()
  const entry = buildNameHistoryEntry({ projectId, target: 'clip', ref: clipId, from: 'Intro', to: 'Lead' })

  await collaboratorRenames('Lead')
  await execUndo(entry, deps)
  expect(await clipName()).toBe('Intro')

  await execRedo(entry, deps)
  expect(await clipName()).toBe('Lead')
})
