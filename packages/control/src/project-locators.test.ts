import { expect, test } from 'bun:test'
import {
  controlActionSchemaV1,
  controlCapabilitiesSchemaV1,
  controlCapabilitiesSchemaV2,
  controlCapabilitiesV1,
  controlCapabilitiesV2,
  controlLimitsV2,
  localControlCapabilitiesV1,
  localControlCapabilitiesV2,
  parseControlPreviewRequestV1,
  projectCanonicalProjectSnapshotV1,
  projectSnapshotSchemaV1,
  projectSnapshotSchemaV2,
} from '@daw-browser/control'

const snapshotV1 = {
  version: 'v1',
  project: {
    id: 'project-1', name: 'Project', revision: 3, tempoBpm: 120, timeSignature: { numerator: 4, denominator: 4 },
    loop: { enabled: false, startSec: 0, endSec: 8 }, masterVolume: 0.8, updatedAt: 1,
  },
  tracks: [], clips: [], processors: [], automation: [], sidechains: [], assets: [], assetFolders: [],
}

const chorus = { id: 'locator-1', timeSec: 32, name: 'Chorus' }

test('V2 snapshots carry locators, default to none, and V1 never shows them', () => {
  const v2 = projectSnapshotSchemaV2.parse({ ...snapshotV1, version: 'v2', locators: [chorus] })

  expect(v2.locators).toEqual([chorus])
  expect(projectSnapshotSchemaV2.parse({ ...snapshotV1, version: 'v2' }).locators).toEqual([])

  const v1 = projectCanonicalProjectSnapshotV1(v2)
  expect(v1).toEqual(projectSnapshotSchemaV1.parse(snapshotV1))
  expect(v1).not.toHaveProperty('locators')
  expect(projectSnapshotSchemaV1.safeParse({ ...snapshotV1, locators: [chorus] }).success).toBe(false)
  expect(projectSnapshotSchemaV2.safeParse({ ...snapshotV1, version: 'v2', locators: [chorus, chorus] }).success).toBe(false)
})

test('cloud and local capabilities list the four locator actions and the V2 limit', () => {
  const kinds = ['locator.add', 'locator.update', 'locator.remove', 'locator.restore']

  for (const capabilities of [controlCapabilitiesV1, controlCapabilitiesV2, localControlCapabilitiesV1, localControlCapabilitiesV2]) {
    for (const kind of kinds) expect(capabilities.actionKinds).toContain(kind)
  }

  expect(controlCapabilitiesV1.recovery.supportedKinds).toContain('locator.remove')
  expect(controlCapabilitiesSchemaV2.parse(controlCapabilitiesV2).limits.maxProjectLocators).toBe(controlLimitsV2.maxProjectLocators)
  expect(controlLimitsV2.maxProjectLocators).toBe(1000)
  expect(controlCapabilitiesV1.limits).not.toHaveProperty('maxProjectLocators')
  expect(() => controlCapabilitiesSchemaV1.parse({ ...controlCapabilitiesV1, limits: { ...controlCapabilitiesV1.limits, maxProjectLocators: 1000 } })).toThrow()
})

test('locator actions carry the whole record or address one by ID', () => {
  const actions = [
    { kind: 'locator.add', locator: chorus },
    { kind: 'locator.update', locator: { ...chorus, timeSec: 40 } },
    { kind: 'locator.restore', locator: { id: 'locator-2', timeSec: 0 } },
    { kind: 'locator.remove', locatorId: 'locator-1' },
  ]

  for (const action of actions) expect(controlActionSchemaV1.safeParse(action).success).toBe(true)
  expect(parseControlPreviewRequestV1({ version: 'v1', projectId: 'project-1', expectedRevision: 3, actions }).actions).toHaveLength(4)

  for (const action of [
    { kind: 'locator.add', locator: { ...chorus, timeSec: -1 } },
    { kind: 'locator.add', locator: { ...chorus, extra: true } },
    { kind: 'locator.add', locatorId: 'locator-1' },
    { kind: 'locator.remove', locator: chorus },
    { kind: 'locator.restore', locator: { id: 'locator-2', timeSec: Number.NaN } },
  ]) expect(controlActionSchemaV1.safeParse(action).success).toBe(false)
})
