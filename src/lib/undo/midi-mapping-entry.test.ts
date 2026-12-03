import 'fake-indexeddb/auto'
import { expect, test } from 'bun:test'
import { projectSnapshotSchemaV2, type ControlActionV1 } from '@daw-browser/control'
import type { ProjectMidiMapping } from '@daw-browser/shared'
import { convexApi, convexClient } from '~/lib/convex'
import { createLocalProject } from '~/lib/local-project-db'
import { createProjectControlClient } from '~/lib/project-control-client'
import { commitProjectAction } from '~/lib/project-control-commit'
import { mappingDraft, mappingEditOf } from '~/lib/midi/midi-mapping-edit'
import { unusedHistoryActions } from '~/test-support/unused-history-actions'
import { buildMidiMappingHistoryEntry } from './builders'
import { execRedo, execUndo, type Deps } from './exec'

const setup = async () => {
  const project = await createLocalProject(`Mapping history ${crypto.randomUUID()}`)
  const control = createProjectControlClient({ projectId: project.id, convexClient, convexApi })

  const act = (actions: ControlActionV1[]) => control.snapshotV2().then((snapshot) => control.commitV1({
    version: 'v1',
    projectId: project.id,
    expectedRevision: snapshot.project.revision,
    idempotencyKey: crypto.randomUUID(),
    actions,
  }))

  await act([{ kind: 'track.create', clientRef: 'one', trackKind: 'audio' }])
  const track = (await control.snapshotV2()).tracks[0]

  if (!track) throw new Error('Expected a track.')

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
    controlClient: control,
    // The mapping entry only talks to the control client; any other action would be a bug in it.
    actions: unusedHistoryActions,
  }

  return { project, control, track, deps }
}

const stored = (mappings: readonly ProjectMidiMapping[], id: string) => mappings.find((mapping) => mapping.id === id)

test('mapping-history-entry-undoes-and-redoes-add-update-remove-through-project-control', async () => {
  const { project, control, track, deps } = await setup()
  const target = { targetKey: track.id, parameterId: 'volume' }
  const added = { id: 'mapping-1', source: { kind: 'cc', controller: 7, channel: 1 }, target, outputMin: 0, outputMax: 1 } as const

  const snapshot = await commitProjectAction(control, project.id, (current) => ({ kind: 'midi.mapping.add', mapping: mappingDraft(added, current) }))
  const addedRecord = stored(snapshot.midiMappings, 'mapping-1')

  if (!addedRecord) throw new Error('Expected the mapping to be stored.')

  const addEntry = buildMidiMappingHistoryEntry({ projectId: project.id, before: null, after: addedRecord })
  await execUndo(addEntry, deps)
  expect(projectSnapshotSchemaV2.parse(await control.snapshotV2()).midiMappings).toEqual([])
  await execRedo(addEntry, deps)
  expect((await control.snapshotV2()).midiMappings).toEqual([addedRecord])

  const inverted = { ...addedRecord, outputMin: 1, outputMax: 0 }
  await commitProjectAction(control, project.id, (current) => ({ kind: 'midi.mapping.update', mapping: mappingDraft(mappingEditOf(inverted), current) }))
  const updateEntry = buildMidiMappingHistoryEntry({ projectId: project.id, before: addedRecord, after: inverted })
  await execUndo(updateEntry, deps)
  expect((await control.snapshotV2()).midiMappings).toEqual([addedRecord])
  await execRedo(updateEntry, deps)
  expect((await control.snapshotV2()).midiMappings).toEqual([inverted])

  await commitProjectAction(control, project.id, () => ({ kind: 'midi.mapping.remove', mappingId: 'mapping-1' }))
  const removeEntry = buildMidiMappingHistoryEntry({ projectId: project.id, before: inverted, after: null })
  await execUndo(removeEntry, deps)
  expect((await control.snapshotV2()).midiMappings).toEqual([inverted])
  await execRedo(removeEntry, deps)
  expect((await control.snapshotV2()).midiMappings).toEqual([])
})

test('mapping-history-entry-restores-a-removed-mapping-whose-target-is-gone-and-removes-it-again', async () => {
  const { control, deps } = await setup()
  const unresolved = { id: 'mapping-gone', source: { kind: 'cc', channel: 1, controller: 7 }, target: { trackId: 'deleted-track', parameterId: 'volume' }, outputMin: 0.2, outputMax: 0.9 } as const

  // The project holds no such track: only a history replay may put this record back, exactly as it was stored.
  const removal = buildMidiMappingHistoryEntry({ projectId: deps.projectId, before: unresolved, after: null })
  await execUndo(removal, deps)
  expect((await control.snapshotV2()).midiMappings).toEqual([unresolved])

  await execRedo(removal, deps)
  expect((await control.snapshotV2()).midiMappings).toEqual([])
})
