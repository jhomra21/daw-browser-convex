import { expect, test } from 'bun:test'
import { z } from 'zod'
import { planControlRequestV1 } from './planner'
import {
  parseControlPreviewRequestV1,
  projectCanonicalProjectSnapshotV1,
  projectSnapshotSchemaV2,
  type ControlActionV1,
  type ProjectSnapshotV2,
} from '@daw-browser/control'
import { MAX_PROJECT_LOCATORS, type ProjectLocator } from '@daw-browser/shared'

const snapshotInput = {
  version: 'v2',
  project: {
    id: 'project-1', name: 'Project', revision: 4, tempoBpm: 120, timeSignature: { numerator: 4, denominator: 4 },
    loop: { enabled: false, startSec: 0, endSec: 8 }, masterVolume: 0.8, updatedAt: 0,
  },
  tracks: [], clips: [], processors: [], automation: [], sidechains: [], assets: [], assetFolders: [],
}

const base = (locators: ProjectLocator[] = []): ProjectSnapshotV2 => projectSnapshotSchemaV2.parse({ ...snapshotInput, locators })

const plan = (snapshot: ProjectSnapshotV2, actions: ControlActionV1[]) => planControlRequestV1(
  snapshot,
  parseControlPreviewRequestV1({ version: 'v1', projectId: 'project-1', actions }),
)

const planErrorSchema = z.object({ code: z.string(), message: z.string(), actionIndex: z.number() })

const thrown = (run: () => void) => {
  try {
    run()
  } catch (error) {
    return planErrorSchema.parse(error)
  }

  return undefined
}

const intro = { id: 'locator-intro', timeSec: 0, name: 'Intro' }
const chorus = { id: 'locator-chorus', timeSec: 32 }

test('add keeps locators ordered by time, then ID, and changes the project', () => {
  const planned = plan(base(), [
    { kind: 'locator.add', locator: chorus },
    { kind: 'locator.add', locator: intro },
    { kind: 'locator.add', locator: { id: 'locator-a', timeSec: 32 } },
  ])

  expect(planned.snapshot.locators).toEqual([intro, { id: 'locator-a', timeSec: 32 }, chorus])
  expect(planned.actions.every((entry) => entry.changed)).toBe(true)
})

test('add refuses an existing ID and a full project; update and remove refuse an unknown ID', () => {
  expect(thrown(() => plan(base([intro]), [{ kind: 'locator.add', locator: intro }])))
    .toEqual({ code: 'validation', message: expect.stringContaining('already exists'), actionIndex: 0 })

  const full = base(Array.from({ length: MAX_PROJECT_LOCATORS }, (_, index) => ({ id: `l-${index}`, timeSec: index })))
  expect(thrown(() => plan(full, [{ kind: 'locator.add', locator: chorus }])))
    .toEqual({ code: 'limit-exceeded', message: expect.stringContaining(String(MAX_PROJECT_LOCATORS)), actionIndex: 0 })

  expect(thrown(() => plan(base(), [{ kind: 'locator.update', locator: intro }])))
    .toEqual({ code: 'not-found', message: expect.stringContaining('locator-intro'), actionIndex: 0 })
  expect(thrown(() => plan(base(), [{ kind: 'locator.remove', locatorId: 'locator-intro' }])))
    .toEqual({ code: 'not-found', message: expect.stringContaining('locator-intro'), actionIndex: 0 })
})

test('update replaces the whole record, re-sorts, and reports no change when nothing differs', () => {
  const moved = plan(base([intro, chorus]), [{ kind: 'locator.update', locator: { id: 'locator-intro', timeSec: 40 } }])

  expect(moved.snapshot.locators).toEqual([chorus, { id: 'locator-intro', timeSec: 40 }])
  expect(moved.actions[0]?.changed).toBe(true)

  const same = plan(base([intro]), [{ kind: 'locator.update', locator: intro }])
  expect(same.actions[0]?.changed).toBe(false)
})

test('remove drops one locator and never needs approval', () => {
  const removed = plan(base([intro, chorus]), [{ kind: 'locator.remove', locatorId: 'locator-intro' }])

  expect(removed.snapshot.locators).toEqual([chorus])
  expect(removed.actions[0]?.destructivePersisted).toBeUndefined()
})

test('restore puts a stored record back, never over an existing ID', () => {
  expect(plan(base(), [{ kind: 'locator.restore', locator: intro }]).snapshot.locators).toEqual([intro])
  expect(thrown(() => plan(base([intro]), [{ kind: 'locator.restore', locator: intro }])))
    .toEqual({ code: 'validation', message: expect.stringContaining('already exists'), actionIndex: 0 })
})

test('locators need a V2 snapshot', () => {
  const request = parseControlPreviewRequestV1({ version: 'v1', projectId: 'project-1', actions: [{ kind: 'locator.add', locator: intro }] })

  expect(thrown(() => planControlRequestV1(projectCanonicalProjectSnapshotV1(base()), request))?.code).toBe('validation')
})
