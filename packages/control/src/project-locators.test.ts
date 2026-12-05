import { expect, test } from 'bun:test'
import {
  controlActionSchemaV1,
  controlCapabilitiesSchemaV1,
  controlCapabilitiesSchemaV2,
  controlCapabilitiesV1,
  controlCapabilitiesV2,
  localControlCapabilitiesV1,
  localControlCapabilitiesV2,
  parseControlPreviewRequestV1,
  projectCanonicalProjectSnapshotV1,
  projectWireSnapshotV2,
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

test('the wire snapshot omits locators when the project has none, so a client from before locators still parses it', () => {
  // The V2 snapshot schema as it stood before locators: strict, so an unknown key is rejected.
  const previous = projectSnapshotSchemaV2.omit({ locators: true })
  const empty = projectSnapshotSchemaV2.parse({ ...snapshotV1, version: 'v2' })

  expect(previous.safeParse(projectSnapshotSchemaV2.parse({ ...snapshotV1, version: 'v2', locators: [chorus] })).success).toBe(false)
  expect(previous.safeParse(empty).success).toBe(false)
  expect(previous.safeParse(projectWireSnapshotV2(empty)).success).toBe(true)
  expect(projectWireSnapshotV2(empty)).not.toHaveProperty('locators')
  expect(projectSnapshotSchemaV2.parse(projectWireSnapshotV2(empty))).toEqual(empty)

  const used = projectSnapshotSchemaV2.parse({ ...snapshotV1, version: 'v2', locators: [chorus] })
  expect(projectWireSnapshotV2(used).locators).toEqual([chorus])
})

test('cloud and local capabilities list the four locator actions without a new limit field', () => {
  const kinds = ['locator.add', 'locator.update', 'locator.remove', 'locator.restore']

  for (const capabilities of [controlCapabilitiesV1, controlCapabilitiesV2, localControlCapabilitiesV1, localControlCapabilitiesV2]) {
    for (const kind of kinds) expect(capabilities.actionKinds).toContain(kind)
  }

  expect(controlCapabilitiesV1.recovery.supportedKinds).toContain('locator.remove')
  // A client from before locators validates limits with a strict schema, so a new key would reject the whole reply.
  expect(controlCapabilitiesV2.limits).not.toHaveProperty('maxProjectLocators')
  expect(controlCapabilitiesSchemaV2.safeParse(controlCapabilitiesV2).success).toBe(true)
  expect(controlCapabilitiesSchemaV1.safeParse(controlCapabilitiesV1).success).toBe(true)
})

test('a reply from a server from before locators still parses: its action and recovery kinds are plain strings', () => {
  const previousKinds = controlCapabilitiesV2.actionKinds.filter((kind) => !kind.startsWith('locator.'))
  const previousRecoveryKinds = controlCapabilitiesV2.recovery.supportedKinds.filter((kind) => kind !== 'locator.remove')

  const reply = { ...controlCapabilitiesV2, actionKinds: previousKinds, recovery: { ...controlCapabilitiesV2.recovery, supportedKinds: previousRecoveryKinds } }

  expect(controlCapabilitiesSchemaV2.parse(reply).actionKinds).not.toContain('locator.add')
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
