import { expect, test } from 'bun:test'
import type { ProjectMidiMapping } from '@daw-browser/shared'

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
  projectCanonicalProjectSnapshotV2,
  projectSnapshotSchemaV1,
  projectSnapshotSchemaV2,
} from '@daw-browser/control'

const snapshotV1 = {
  version: 'v1',
  project: {
    id: 'project-1',
    name: 'Project',
    revision: 3,
    tempoBpm: 120,
    timeSignature: { numerator: 4, denominator: 4 },
    loop: { enabled: false, startSec: 0, endSec: 8 },
    masterVolume: 0.8,
    updatedAt: 1,
  },
  tracks: [],
  clips: [],
  processors: [],
  automation: [],
  sidechains: [],
  assets: [],
  assetFolders: [],
}

const stored = {
  id: 'mapping-1',
  source: { kind: 'cc', controller: 7, channel: 1 },
  target: { trackId: 'track-1', parameterId: 'volume' },
  outputMin: 1,
  outputMax: 0,
} satisfies ProjectMidiMapping

const draft = {
  id: 'mapping-1',
  source: { kind: 'cc', controller: 7, channel: 1 },
  target: { kind: 'track', track: { source: 'persisted', id: 'track-1' } },
  parameterId: 'volume',
  outputMin: 1,
  outputMax: 0,
}

test('project-mapping-snapshot-v2-and-v1-compatibility', () => {
  const v2 = projectSnapshotSchemaV2.parse({ ...snapshotV1, version: 'v2', midiMappings: [stored] })

  expect(v2.midiMappings).toEqual([stored])
  expect(projectSnapshotSchemaV2.parse({ ...snapshotV1, version: 'v2' }).midiMappings).toEqual([])
  expect(projectCanonicalProjectSnapshotV2(projectSnapshotSchemaV1.parse(snapshotV1)).midiMappings).toEqual([])

  const v1 = projectCanonicalProjectSnapshotV1(v2)
  expect(v1).toEqual(projectSnapshotSchemaV1.parse(snapshotV1))
  expect(v1).not.toHaveProperty('midiMappings')
  expect(projectSnapshotSchemaV1.safeParse({ ...snapshotV1, midiMappings: [stored] }).success).toBe(false)

  expect(projectSnapshotSchemaV2.safeParse({ ...snapshotV1, version: 'v2', midiMappings: [stored, stored] }).success).toBe(false)
  expect(projectSnapshotSchemaV2.safeParse({
    ...snapshotV1,
    version: 'v2',
    midiMappings: [stored, { ...stored, id: 'mapping-2' }],
  }).success).toBe(true)
})

test('cloud and local capabilities advertise the mapping actions and the V2 mapping limit', () => {
  const kinds = ['midi.mapping.add', 'midi.mapping.update', 'midi.mapping.remove']

  for (const capabilities of [controlCapabilitiesV1, controlCapabilitiesV2, localControlCapabilitiesV1, localControlCapabilitiesV2]) {
    for (const kind of kinds) expect(capabilities.actionKinds).toContain(kind)
  }

  expect(controlCapabilitiesV2.limits.maxProjectMidiMappings).toBe(controlLimitsV2.maxProjectMidiMappings)
  expect(controlCapabilitiesSchemaV2.parse(controlCapabilitiesV2).limits.maxProjectMidiMappings).toBe(1000)
  expect(controlCapabilitiesV1.limits).not.toHaveProperty('maxProjectMidiMappings')

  expect(() => controlCapabilitiesSchemaV1.parse({
    ...controlCapabilitiesV1,
    limits: { ...controlCapabilitiesV1.limits, maxProjectMidiMappings: 1000 },
  })).toThrow()
})

test('mapping actions carry the full record and address a stored mapping by ID', () => {
  const actions = [
    { kind: 'midi.mapping.add', mapping: draft },
    { kind: 'midi.mapping.update', mapping: { ...draft, outputMin: 0, outputMax: 1 } },
    { kind: 'midi.mapping.remove', mappingId: 'mapping-1' },
    {
      kind: 'midi.mapping.add',
      mapping: {
        ...draft,
        id: 'mapping-2',
        source: { kind: 'note', pitch: 36 },
        target: { kind: 'master' },
        effect: { source: 'persisted', id: 'effect-1' },
        parameterId: 'vst3:instance-1:42',
      },
    },
  ]

  for (const action of actions) expect(controlActionSchemaV1.safeParse(action).success).toBe(true)

  expect(parseControlPreviewRequestV1({ version: 'v1', projectId: 'project-1', expectedRevision: 3, actions }).actions).toHaveLength(4)

  for (const action of [
    { kind: 'midi.mapping.add', mapping: { ...draft, outputMin: Number.NaN } },
    { kind: 'midi.mapping.add', mapping: { ...draft, source: { kind: 'program-change' } } },
    { kind: 'midi.mapping.add', mapping: { ...draft, extra: true } },
    { kind: 'midi.mapping.add', mapping: { ...draft, id: '' } },
    { kind: 'midi.mapping.update', mapping: { id: 'mapping-1', outputMin: 0 } },
    { kind: 'midi.mapping.remove', mapping: draft },
    { kind: 'midi.mapping.remove', mappingId: '' },
  ]) expect(controlActionSchemaV1.safeParse(action).success).toBe(false)
})
