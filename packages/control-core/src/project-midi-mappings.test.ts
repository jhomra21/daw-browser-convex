import { expect, test } from 'bun:test'
import { z } from 'zod'
import {
  controlApprovalRequirementV1,
  planControlRequestV1,
  type ControlPlanV1,
} from './planner'
import { projectControlSnapshotV1, projectControlSnapshotV2 } from './index'
import {
  controlActionSchemaV1,
  parseControlPreviewRequestV1,
  projectSnapshotSchemaV1,
  projectSnapshotSchemaV2,
  type ControlActionV1,
  type ProjectSnapshotV2,
} from '@daw-browser/control'
import { AUDIO_EFFECT_CONTRACTS, createDefaultEqParams, type ProjectMidiMapping } from '@daw-browser/shared'

const persisted = (id: string) => ({ source: 'persisted', id }) satisfies { source: 'persisted'; id: string }

const snapshotInput = {
  version: 'v2',
  project: {
    id: 'project-1',
    name: 'Project',
    revision: 4,
    tempoBpm: 120,
    timeSignature: { numerator: 4, denominator: 4 },
    loop: { enabled: false, startSec: 0, endSec: 8 },
    masterVolume: 0.8,
    updatedAt: 0,
  },
  tracks: [
    { id: 'track-1', name: 'Bass', index: 0, kind: 'audio', channelRole: 'track', volume: 0.8, muted: false, soloed: false, sends: [], collapsed: false },
    { id: 'track-2', name: 'Lead', index: 1, kind: 'audio', channelRole: 'track', volume: 0.8, muted: false, soloed: false, sends: [], collapsed: false },
  ],
  clips: [],
  processors: [
    { id: 'effect-1', target: { trackId: 'track-1' }, instanceId: 'audio-effect:util', index: 0, processor: { kind: 'utility', params: AUDIO_EFFECT_CONTRACTS.utility.createDefaultParams() } },
    { id: 'effect-2', target: { trackId: 'track-2' }, instanceId: 'audio-effect:other', index: 0, processor: { kind: 'utility', params: AUDIO_EFFECT_CONTRACTS.utility.createDefaultParams() } },
  ],
  automation: [],
  sidechains: [],
  assets: [],
  assetFolders: [],
  midiMappings: [],
}

const base = (midiMappings: ProjectMidiMapping[] = []): ProjectSnapshotV2 => projectSnapshotSchemaV2.parse({ ...snapshotInput, midiMappings })

const volumeDraft = {
  id: 'mapping-volume',
  source: { kind: 'cc', controller: 7 },
  target: { kind: 'track', track: persisted('track-1') },
  parameterId: 'volume',
  outputMin: 0,
  outputMax: 1,
} satisfies Extract<ControlActionV1, { kind: 'midi.mapping.add' }>['mapping']

const volumeRecord = {
  id: 'mapping-volume',
  source: { kind: 'cc', controller: 7 },
  target: { trackId: 'track-1', parameterId: 'volume' },
  outputMin: 0,
  outputMax: 1,
} satisfies ProjectMidiMapping

const gainDraft = {
  id: 'mapping-gain',
  source: { kind: 'note', pitch: 36 },
  target: { kind: 'track', track: persisted('track-1') },
  effect: persisted('effect-1'),
  parameterId: 'utility.gainDb',
  outputMin: 6,
  outputMax: -6,
} satisfies Extract<ControlActionV1, { kind: 'midi.mapping.add' }>['mapping']

const plan = (snapshot: ProjectSnapshotV2, actions: ControlActionV1[]) => planControlRequestV1(
  snapshot,
  parseControlPreviewRequestV1({ version: 'v1', projectId: 'project-1', actions }),
)

const toDraft = (mapping: ProjectMidiMapping, snapshot: ProjectSnapshotV2) => {
  const processor = mapping.target.processorInstanceId === undefined
    ? undefined
    : snapshot.processors.find((entry) => entry.instanceId === mapping.target.processorInstanceId)

  return {
    id: mapping.id,
    source: mapping.source,
    target: 'trackId' in mapping.target
      ? { kind: 'track', track: persisted(mapping.target.trackId) }
      : { kind: 'master' },
    effect: processor === undefined ? undefined : persisted(processor.id),
    parameterId: mapping.target.parameterId,
    outputMin: mapping.outputMin,
    outputMax: mapping.outputMax,
  } satisfies Extract<ControlActionV1, { kind: 'midi.mapping.add' }>['mapping']
}

// The inverse of an edit, built only from the snapshot before it: what history replays to undo.
const invert = (before: ProjectSnapshotV2, action: ControlActionV1): ControlActionV1 => {
  if (action.kind === 'midi.mapping.add') return { kind: 'midi.mapping.remove', mappingId: action.mapping.id }

  const prior = before.midiMappings.find((mapping) => mapping.id === (action.kind === 'midi.mapping.update' ? action.mapping.id : action.kind === 'midi.mapping.remove' ? action.mappingId : ''))

  if (!prior) throw new Error('No prior mapping to restore.')

  return action.kind === 'midi.mapping.update'
    ? { kind: 'midi.mapping.update', mapping: toDraft(prior, before) }
    : { kind: 'midi.mapping.add', mapping: toDraft(prior, before) }
}

const planErrorSchema = z.object({ code: z.string(), message: z.string(), actionIndex: z.number() })

const thrown = (run: () => void) => {
  try {
    run()
  } catch (error) {
    return planErrorSchema.parse(error)
  }

  return undefined
}

test('project-mapping-actions-preview-commit-roundtrip', () => {
  const added = plan(base(), [
    { kind: 'midi.mapping.add', mapping: volumeDraft },
    { kind: 'midi.mapping.add', mapping: gainDraft },
  ])

  expect(added.applied).toBe(true)
  expect(added.priorRevision).toBe(4)
  expect(added.revision).toBe(5)
  expect(added.snapshot.midiMappings).toEqual([
    {
      id: 'mapping-gain',
      source: { kind: 'note', pitch: 36 },
      target: { trackId: 'track-1', processorInstanceId: 'audio-effect:util', parameterId: 'utility.gainDb' },
      outputMin: 6,
      outputMax: -6,
    },
    volumeRecord,
  ])

  expect(added.changeSummary.changes.map((change) => change.kind)).toEqual(['midi.mapping.add', 'midi.mapping.add'])
  expect(added.baseSnapshot.midiMappings).toEqual([])

  // Mapping edits are reversible through history, so previews never ask for approval.
  const approval = controlApprovalRequirementV1(added, 'a'.repeat(64))
  expect(approval.required).toBe(false)
  expect(added.actions.every((entry) => entry.destructivePersisted === undefined)).toBe(true)

  const updated = plan(added.snapshot, [{ kind: 'midi.mapping.update', mapping: { ...volumeDraft, source: { kind: 'cc', controller: 11, channel: 2 }, outputMin: 1, outputMax: 0 } }])
  expect(updated.applied).toBe(true)
  expect(updated.snapshot.midiMappings.find((mapping) => mapping.id === 'mapping-volume')).toEqual({
    ...volumeRecord,
    source: { kind: 'cc', controller: 11, channel: 2 },
    outputMin: 1,
    outputMax: 0,
  })
  expect(updated.snapshot.midiMappings).toHaveLength(2)

  const removed = plan(updated.snapshot, [{ kind: 'midi.mapping.remove', mappingId: 'mapping-volume' }])
  expect(removed.applied).toBe(true)
  expect(removed.snapshot.midiMappings.map((mapping) => mapping.id)).toEqual(['mapping-gain'])
  expect(controlApprovalRequirementV1(removed, 'b'.repeat(64)).required).toBe(false)

  const unchanged = plan(added.snapshot, [{ kind: 'midi.mapping.update', mapping: volumeDraft }])
  expect(unchanged.applied).toBe(false)
  expect(unchanged.revision).toBe(unchanged.priorRevision)
})

test('rejects a mapping ID that already exists, in the snapshot or earlier in the request', () => {
  const stored = base([volumeRecord])

  expect(thrown(() => plan(stored, [{ kind: 'midi.mapping.add', mapping: { ...volumeDraft, outputMax: 2 } }])))
    .toEqual({ code: 'validation', message: expect.stringContaining('already exists'), actionIndex: 0 })

  expect(thrown(() => plan(base(), [
    { kind: 'midi.mapping.add', mapping: volumeDraft },
    { kind: 'midi.mapping.add', mapping: volumeDraft },
  ]))).toEqual({ code: 'validation', message: expect.stringContaining('already exists'), actionIndex: 1 })
})

test('keeps every mapping that shares a source or a target parameter', () => {
  const fanIn = plan(base(), [
    { kind: 'midi.mapping.add', mapping: volumeDraft },
    { kind: 'midi.mapping.add', mapping: { ...volumeDraft, id: 'mapping-volume-2', source: { kind: 'cc', controller: 8, channel: 3 }, outputMin: 1, outputMax: 0 } },
    { kind: 'midi.mapping.add', mapping: { ...volumeDraft, id: 'mapping-volume-3', source: { kind: 'note', pitch: 60 } } },
  ])

  expect(fanIn.snapshot.midiMappings.map((mapping) => mapping.id)).toEqual(['mapping-volume', 'mapping-volume-2', 'mapping-volume-3'])
  expect(new Set(fanIn.snapshot.midiMappings.map((mapping) => JSON.stringify(mapping.target))).size).toBe(1)

  const fanOut = plan(fanIn.snapshot, [
    { kind: 'midi.mapping.add', mapping: { ...volumeDraft, id: 'mapping-other-track', target: { kind: 'track', track: persisted('track-2') } } },
    { kind: 'midi.mapping.add', mapping: { ...volumeDraft, id: 'mapping-master', target: { kind: 'master' } } },
  ])

  expect(fanOut.snapshot.midiMappings).toHaveLength(5)
  expect(fanOut.snapshot.midiMappings.find((mapping) => mapping.id === 'mapping-master')?.target).toEqual({ master: true, parameterId: 'volume' })
  expect(fanOut.snapshot.midiMappings.filter((mapping) => JSON.stringify(mapping.source) === JSON.stringify(volumeDraft.source))).toHaveLength(3)
})

test('undo of add, update and remove restores the mappings that existed before', () => {
  const stored = base([volumeRecord])

  const edits = [
    { before: base(), action: { kind: 'midi.mapping.add', mapping: volumeDraft } },
    { before: stored, action: { kind: 'midi.mapping.update', mapping: { ...volumeDraft, source: { kind: 'pitch-bend' }, outputMin: 1, outputMax: 0 } } },
    { before: stored, action: { kind: 'midi.mapping.remove', mappingId: 'mapping-volume' } },
    { before: base([{ ...volumeRecord, id: 'mapping-gain', target: { trackId: 'track-1', processorInstanceId: 'audio-effect:util', parameterId: 'utility.gainDb' }, outputMin: 6, outputMax: -6 }, volumeRecord]), action: { kind: 'midi.mapping.remove', mappingId: 'mapping-gain' } },
  ] satisfies Array<{ before: ProjectSnapshotV2; action: ControlActionV1 }>

  for (const { before, action } of edits) {
    const edited = plan(before, [action])
    expect(edited.snapshot.midiMappings).not.toEqual(before.midiMappings)

    const undone = plan(edited.snapshot, [invert(before, action)])
    expect(undone.snapshot.midiMappings).toEqual(before.midiMappings)

    const redone = plan(undone.snapshot, [action])
    expect(redone.snapshot.midiMappings).toEqual(edited.snapshot.midiMappings)
  }
})

test('retains a mapping whose target track was deleted instead of retargeting or dropping it', () => {
  const deleted = plan(base([volumeRecord]), [{ kind: 'track.delete', track: persisted('track-1') }])

  expect(deleted.snapshot.tracks.map((track) => track.id)).toEqual(['track-2'])
  expect(deleted.snapshot.midiMappings).toEqual([volumeRecord])
})

test('validates the target, the parameter and the output range against the project', () => {
  const failure = (actions: ControlActionV1[], snapshot = base()) => thrown(() => plan(snapshot, actions))

  expect(failure([{ kind: 'midi.mapping.add', mapping: { ...volumeDraft, target: { kind: 'track', track: persisted('track-9') } } }]))
    .toEqual({ code: 'not-found', message: expect.stringContaining('track-9'), actionIndex: 0 })
  expect(failure([{ kind: 'midi.mapping.add', mapping: { ...gainDraft, effect: persisted('effect-9') } }]))
    .toEqual({ code: 'not-found', message: expect.stringContaining('effect-9'), actionIndex: 0 })
  expect(failure([{ kind: 'midi.mapping.add', mapping: { ...gainDraft, effect: persisted('effect-2') } }]))
    .toEqual({ code: 'validation', message: expect.any(String), actionIndex: 0 })
  expect(failure([{ kind: 'midi.mapping.add', mapping: { ...volumeDraft, parameterId: 'not-a-parameter' } }]))
    .toEqual({ code: 'validation', message: expect.any(String), actionIndex: 0 })
  expect(failure([{ kind: 'midi.mapping.add', mapping: { ...gainDraft, effect: undefined } }]))
    .toEqual({ code: 'validation', message: expect.any(String), actionIndex: 0 })
  expect(failure([{ kind: 'midi.mapping.add', mapping: { ...volumeDraft, outputMax: 2.5 } }]))
    .toEqual({ code: 'validation', message: expect.stringContaining('range'), actionIndex: 0 })
  expect(failure([{ kind: 'midi.mapping.update', mapping: volumeDraft }]))
    .toEqual({ code: 'not-found', message: expect.stringContaining('mapping-volume'), actionIndex: 0 })
  expect(failure([{ kind: 'midi.mapping.remove', mappingId: 'mapping-volume' }]))
    .toEqual({ code: 'not-found', message: expect.stringContaining('mapping-volume'), actionIndex: 0 })
})

test('addresses a track created earlier in the same request', () => {
  const created = plan(base(), [
    { kind: 'track.create', clientRef: 'new-track', trackKind: 'audio' },
    { kind: 'midi.mapping.add', mapping: { ...volumeDraft, target: { kind: 'track', track: { source: 'client', clientRef: 'new-track' } } } },
  ])

  const [mapping] = created.snapshot.midiMappings
  expect(mapping?.target).toEqual({ trackId: 'control:track:new-track', parameterId: 'volume' })
  expect(created.snapshot.tracks.some((track) => 'trackId' in (mapping?.target ?? {}) && track.id === 'control:track:new-track')).toBe(true)
})

test('bounds the project mapping count and refuses to edit a snapshot that cannot hold mappings', () => {
  const full = base(Array.from({ length: 1000 }, (_, index) => ({ ...volumeRecord, id: `mapping-${index}` })))

  expect(thrown(() => plan(full, [{ kind: 'midi.mapping.add', mapping: volumeDraft }])))
    .toEqual({ code: 'limit-exceeded', message: expect.any(String), actionIndex: 0 })

  const { midiMappings: _midiMappings, ...v1Input } = snapshotInput
  const v1 = projectSnapshotSchemaV1.parse({ ...v1Input, version: 'v1' })
  const action = controlActionSchemaV1.parse({ kind: 'midi.mapping.add', mapping: volumeDraft })

  expect(thrown(() => planControlRequestV1(v1, { projectId: 'project-1', actions: [action] })))
    .toEqual({ code: 'validation', message: expect.stringContaining('V2'), actionIndex: 0 })
})

test('plans a request with mapping and non-mapping actions as one revision', () => {
  const mixed: ControlPlanV1<ProjectSnapshotV2> = plan(base(), [
    { kind: 'track.rename', track: persisted('track-1'), name: 'Sub' },
    { kind: 'midi.mapping.add', mapping: volumeDraft },
  ])

  expect(mixed.revision).toBe(5)
  expect(mixed.snapshot.tracks[0]?.name).toBe('Sub')
  expect(mixed.snapshot.midiMappings).toEqual([volumeRecord])
})

test('projects stored mappings into the V2 snapshot sorted by id and leaves V1 untouched', () => {
  const input = {
    project: {
      projectId: 'project-1', name: 'Project', revision: 4, tempoBpm: 120, timeSignatureNumerator: 4, timeSignatureDenominator: 4,
      loopEnabled: false, loopStartSec: 0, loopEndSec: 8, updatedAt: 0,
    },
    masterVolume: 0.8,
    tracks: [], clips: [], effects: [], automationEnvelopes: [], sidechainRoutes: [], assets: [], assetFolders: [],
    midiMappings: [volumeRecord, { ...volumeRecord, id: 'mapping-a' }],
  } satisfies Parameters<typeof projectControlSnapshotV2>[0]

  expect(projectControlSnapshotV2(input).midiMappings.map((mapping) => mapping.id)).toEqual(['mapping-a', 'mapping-volume'])
  expect('midiMappings' in projectControlSnapshotV1(input)).toBe(false)
  expect(projectControlSnapshotV2({ ...input, midiMappings: undefined }).midiMappings).toEqual([])
})

test('a mapping must name a VST3 parameter the plugin lists and lets be written, and an EQ band it still has', () => {
  const external = (parameters: { id: number; readOnly: boolean }[]) => ({
    id: 'effect-vst',
    target: { trackId: 'track-1' },
    instanceId: 'vst-1',
    index: 1,
    processor: {
      kind: 'external-vst3',
      params: { identity: { name: 'Plugin', vendor: 'Vendor', classId: 'class', role: 'effect' }, bypassed: false, parameterOverrides: {}, parameters },
    },
  })

  const eq = { id: 'effect-eq', target: { trackId: 'track-1' }, instanceId: 'audio-effect:eq', index: 2, processor: { kind: 'eq', params: createDefaultEqParams() } }
  const bandId = createDefaultEqParams().bands[0]?.id ?? ''

  const withProcessors = (...processors: unknown[]) => projectSnapshotSchemaV2.parse({ ...snapshotInput, processors: [...snapshotInput.processors, ...processors], midiMappings: [] })
  const draft = (effect: string, parameterId: string) => ({ kind: 'midi.mapping.add', mapping: { ...volumeDraft, effect: persisted(effect), parameterId } }) satisfies ControlActionV1
  const failure = (snapshot: ProjectSnapshotV2, action: ControlActionV1) => thrown(() => plan(snapshot, [action]))
  const rejected = { code: 'validation', message: expect.stringContaining('parameter'), actionIndex: 0 }

  const vst = withProcessors(external([{ id: 7, readOnly: false }, { id: 8, readOnly: true }]))
  expect(failure(vst, draft('effect-vst', 'vst3:vst-1:7'))).toBeUndefined()
  expect(failure(vst, draft('effect-vst', 'vst3:vst-1:9'))).toEqual(rejected)
  expect(failure(vst, draft('effect-vst', 'vst3:vst-1:8'))).toEqual(rejected)

  const bands = withProcessors(eq)
  expect(failure(bands, draft('effect-eq', `eq.${bandId}.gainDb`))).toBeUndefined()
  expect(failure(bands, draft('effect-eq', 'eq.deleted-band.gainDb'))).toEqual(rejected)
})

test('restore puts back a record whose target is gone, never over an existing ID, while add still validates the target', () => {
  const orphan = { id: 'mapping-orphan', source: { kind: 'cc', controller: 9 }, target: { trackId: 'track-deleted', parameterId: 'volume' }, outputMin: 0.25, outputMax: 0.75 } satisfies ProjectMidiMapping

  const restored = plan(base(), [{ kind: 'midi.mapping.restore', mapping: orphan }])
  expect(restored.snapshot.midiMappings).toEqual([orphan])

  expect(thrown(() => plan(base([orphan]), [{ kind: 'midi.mapping.restore', mapping: orphan }])))
    .toEqual({ code: 'validation', message: expect.stringContaining('already exists'), actionIndex: 0 })
  expect(thrown(() => plan(base(), [{ kind: 'midi.mapping.add', mapping: { ...volumeDraft, target: { kind: 'track', track: persisted('track-deleted') } } }])))
    .toEqual({ code: 'not-found', message: expect.stringContaining('track-deleted'), actionIndex: 0 })
  expect(() => controlActionSchemaV1.parse({ kind: 'midi.mapping.restore', mapping: { ...orphan, outputMin: Number.NaN } })).toThrow()
})
