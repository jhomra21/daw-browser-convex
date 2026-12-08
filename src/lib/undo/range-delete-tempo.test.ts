import 'fake-indexeddb/auto'
import { expect, test } from 'bun:test'
import type { Track } from '@daw-browser/timeline-core/types'
import { convexApi, convexClient } from '~/lib/convex'
import { createLocalProject } from '~/lib/local-project-db'
import { createProjectControlClient } from '~/lib/project-control-client'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'
import { unusedHistoryActions } from '~/test-support/unused-history-actions'
import { buildControlRangeDeleteHistoryEntry } from './builders'
import { execRedo, type Deps } from './exec'

const track: Track = {
  id: 'instrument', historyRef: 'instrument', name: 'Instrument', volume: 0.8, clips: [], muted: false, soloed: false,
  kind: 'instrument', channelRole: 'track', sends: [],
}

const setup = async () => {
  const project = await createLocalProject(`Range delete tempo ${crypto.randomUUID()}`)
  const repository = createLocalTimelineRepository(project.id)
  await repository.createTrack({ id: track.id, kind: 'instrument' })
  await repository.createClip({ id: 'midi', trackId: track.id, startSec: 0, duration: 20, midi: { wave: 'sine', notes: [] } })
  const control = createProjectControlClient({ projectId: project.id, convexClient, convexApi })
  const previewed: Array<{ startSec: number; endSec: number }> = []

  const spied: typeof control = {
    ...control,
    previewV1: (request) => {
      for (const action of request.actions) if (action.kind === 'timeline.range.delete') previewed.push({ startSec: action.startSec, endSec: action.endSec })

      return control.previewV1(request)
    },
  }

  const deps: Deps = {
    convexClient, convexApi, getTracks: () => [track], getHistoryEntries: () => [], projectId: project.id, userId: 'user',
    persistLocalMix: () => undefined, grantTrackWrite: () => undefined, grantClipWrite: () => undefined,
    controlClient: spied, actions: { ...unusedHistoryActions, refreshLocalTimeline: async () => undefined }, getBpm: () => 90,
  }

  const entry = {
    ...buildControlRangeDeleteHistoryEntry({ projectId: project.id, tracks: [track], trackIds: [track.id], startSec: 4, endSec: 8, recoveryId: 'recovery-old' }),
    basisTempoBpm: 120,
  }

  return { deps, entry, previewed }
}

// The range was selected at 120 BPM and the project then went to 90: redo cuts the same beats, not the same seconds.
test('redoing a range delete after a tempo change cuts the beats it first cut', async () => {
  const { deps, entry, previewed } = await setup()
  await execRedo(entry, deps)

  expect(previewed).toHaveLength(1)
  expect(previewed[0]?.startSec).toBeCloseTo(4 * 120 / 90, 9)
  expect(previewed[0]?.endSec).toBeCloseTo(8 * 120 / 90, 9)
  expect(entry.basisTempoBpm).toBe(90)
  expect(entry.data.startSec).toBeCloseTo(4 * 120 / 90, 9)
  expect(entry.data.endSec).toBeCloseTo(8 * 120 / 90, 9)
})

// An approval from an interrupted redo covers the old seconds, so it cannot ride along with the converted range.
test('a tempo change drops the approval an interrupted redo kept for the old range', async () => {
  const { deps, entry, previewed } = await setup()
  entry.data.deleteOperationId = 'operation-old'
  entry.data.deleteExpectedRevision = 1
  entry.data.deleteApprovalToken = 'a'.repeat(40)
  await execRedo(entry, deps)

  expect(previewed).toHaveLength(1)
  expect(previewed[0]?.startSec).toBeCloseTo(4 * 120 / 90, 9)
  expect(entry.data.deleteApprovalToken).toBeUndefined()
})
