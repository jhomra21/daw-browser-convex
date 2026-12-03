import 'fake-indexeddb/auto'
import { expect, test } from 'bun:test'
import { z } from 'zod'
import type { ProjectMidiMapping } from '@daw-browser/shared'
import { projectSnapshotSchemaV2, type ControlActionV1 } from '@daw-browser/control'
import { createLocalProject, openLocalProjectDb } from '~/lib/local-project-db'
import { createLocalControlService } from './local-control-service'

// Control requests are plain JSON on the wire; this drops the optional-undefined keys the typed actions allow.
type MappingRequest = {
  version: 'v1'
  projectId: string
  idempotencyKey?: string
  expectedRevision?: number
  actions: ControlActionV1[]
}

const wire = (value: MappingRequest) => z.json().parse(JSON.parse(JSON.stringify(value)))

const actor = { subject: 'local:00000000-0000-4000-8000-000000000000' }

const volumeDraft = (trackId: string) => ({
  id: 'mapping-volume',
  source: { kind: 'cc', controller: 7 },
  target: { kind: 'track', track: { source: 'persisted', id: trackId } },
  parameterId: 'volume',
  outputMin: 0,
  outputMax: 1,
}) satisfies Extract<ControlActionV1, { kind: 'midi.mapping.add' }>['mapping']

const setup = async () => {
  const project = await createLocalProject(`Mappings ${crypto.randomUUID()}`)
  const service = createLocalControlService({ actor })
  let key = 0

  const commit = async (actions: ControlActionV1[], expectedRevision?: number) => service.commit(wire({
    version: 'v1',
    projectId: project.id,
    idempotencyKey: `mapping-commit-${key++}`,
    expectedRevision,
    actions,
  }))

  const snapshot = async () => projectSnapshotSchemaV2.parse(await service.snapshotV2({ projectId: project.id }))

  await commit([{ kind: 'track.create', clientRef: 'first', trackKind: 'audio' }, { kind: 'track.create', clientRef: 'second', trackKind: 'audio' }])
  const tracks = (await snapshot()).tracks

  return { project, service, commit, snapshot, tracks }
}

test('project-mapping-actions-preview-commit-roundtrip: stores, updates and removes a mapping in the local project', async () => {
  const { project, service, commit, snapshot, tracks } = await setup()
  const track = tracks[0]

  if (!track) throw new Error('Expected a track.')
  const before = await snapshot()
  expect(before.midiMappings).toEqual([])

  const request: MappingRequest = { version: 'v1', projectId: project.id, expectedRevision: before.project.revision, actions: [{ kind: 'midi.mapping.add', mapping: volumeDraft(track.id) }] satisfies ControlActionV1[] }
  const preview = await service.preview(wire(request))
  expect(preview.applied).toBe(true)
  expect((await snapshot()).midiMappings).toEqual([])

  await commit(request.actions, before.project.revision)

  const stored = {
    id: 'mapping-volume',
    source: { kind: 'cc', controller: 7 },
    target: { trackId: track.id, parameterId: 'volume' },
    outputMin: 0,
    outputMax: 1,
  } satisfies ProjectMidiMapping

  const added = await snapshot()
  expect(added.midiMappings).toEqual([stored])
  expect(added.project.revision).toBe(before.project.revision + 1)
  // Reading again must not look like drift: the stored digest covers the mappings.
  expect((await snapshot()).project.revision).toBe(added.project.revision)

  const db = await openLocalProjectDb(project.id)
  expect((await db.get('projectState', 'midi-mappings'))?.value).toEqual([stored])

  await commit([{ kind: 'midi.mapping.update', mapping: { ...volumeDraft(track.id), source: { kind: 'pitch-bend' }, outputMin: 1, outputMax: 0 } }])
  expect((await snapshot()).midiMappings).toEqual([{ ...stored, source: { kind: 'pitch-bend' }, outputMin: 1, outputMax: 0 }])

  await commit([{ kind: 'midi.mapping.remove', mappingId: 'mapping-volume' }])
  expect((await snapshot()).midiMappings).toEqual([])
  expect(await db.get('projectState', 'midi-mappings')).toBeUndefined()

  const history = await service.history({ projectId: project.id, limit: 10 })
  expect(history.entries).toHaveLength(4)
})

test('project-mapping-snapshot-v2-and-v1-compatibility: V1 reads never see mappings and a mapping-free project keeps its digest', async () => {
  const { project, service, commit, snapshot, tracks } = await setup()
  const track = tracks[0]

  if (!track) throw new Error('Expected a track.')

  const revisionBefore = (await snapshot()).project.revision
  expect(await (await openLocalProjectDb(project.id)).get('projectState', 'midi-mappings')).toBeUndefined()
  expect((await snapshot()).project.revision).toBe(revisionBefore)

  await commit([{ kind: 'midi.mapping.add', mapping: volumeDraft(track.id) }])

  const v1 = await service.snapshot({ projectId: project.id })
  expect('midiMappings' in v1).toBe(false)
  expect(v1.tracks.map((entry) => entry.id)).toEqual(tracks.map((entry) => entry.id))
  expect((await snapshot()).midiMappings).toHaveLength(1)
})

test('keeps fan-in and fan-out mappings and rewrites a track created in the same request', async () => {
  const { commit, snapshot } = await setup()

  await commit([
    { kind: 'track.create', clientRef: 'third', trackKind: 'audio' },
    { kind: 'midi.mapping.add', mapping: { ...volumeDraft('unused'), target: { kind: 'track', track: { source: 'client', clientRef: 'third' } } } },
    { kind: 'midi.mapping.add', mapping: { ...volumeDraft('unused'), id: 'mapping-fan-in', source: { kind: 'cc', controller: 9 }, target: { kind: 'track', track: { source: 'client', clientRef: 'third' } } } },
    { kind: 'midi.mapping.add', mapping: { ...volumeDraft('unused'), id: 'mapping-master', target: { kind: 'master' } } },
  ])

  const stored = await snapshot()
  const third = stored.tracks.find((track) => track.name !== undefined && stored.midiMappings.some((mapping) => 'trackId' in mapping.target && mapping.target.trackId === track.id))

  expect(stored.midiMappings.map((mapping) => mapping.id)).toEqual(['mapping-fan-in', 'mapping-master', 'mapping-volume'])
  expect(third?.id.startsWith('control:')).toBe(false)
  expect(stored.midiMappings.filter((mapping) => 'trackId' in mapping.target && mapping.target.trackId === third?.id)).toHaveLength(2)
})

test('project-mapping-update-revision-conflict-rebuild: a stale update is refused, then rebuilt from a fresh snapshot', async () => {
  const { commit, snapshot, tracks, service, project } = await setup()
  const track = tracks[0]

  if (!track) throw new Error('Expected a track.')
  await commit([{ kind: 'midi.mapping.add', mapping: volumeDraft(track.id) }])
  const stale = await snapshot()

  await commit([{ kind: 'midi.mapping.update', mapping: { ...volumeDraft(track.id), outputMax: 0.5 } }])

  const staleUpdate = [{ kind: 'midi.mapping.update', mapping: { ...volumeDraft(track.id), source: { kind: 'cc', controller: 11 } } }] satisfies ControlActionV1[]

  await expect(commit(staleUpdate, stale.project.revision)).rejects.toMatchObject({ data: { code: 'revision-conflict' } })
  await expect(service.preview(wire({ version: 'v1', projectId: project.id, expectedRevision: stale.project.revision, actions: staleUpdate })))
    .rejects.toMatchObject({ data: { code: 'revision-conflict' } })

  const fresh = await snapshot()
  expect(fresh.midiMappings[0]?.outputMax).toBe(0.5)

  await commit(staleUpdate, fresh.project.revision)
  expect((await snapshot()).midiMappings).toEqual([{ ...fresh.midiMappings[0], source: { kind: 'cc', controller: 11 }, outputMax: 1 }])
})

test('undo of add, update and remove replays the inverse action and restores the stored mappings', async () => {
  const { commit, snapshot, tracks } = await setup()
  const track = tracks[0]

  if (!track) throw new Error('Expected a track.')
  const empty = (await snapshot()).midiMappings

  await commit([{ kind: 'midi.mapping.add', mapping: volumeDraft(track.id) }])
  const added = (await snapshot()).midiMappings
  await commit([{ kind: 'midi.mapping.remove', mappingId: 'mapping-volume' }])
  expect((await snapshot()).midiMappings).toEqual(empty)

  await commit([{ kind: 'midi.mapping.add', mapping: volumeDraft(track.id) }])
  await commit([{ kind: 'midi.mapping.update', mapping: { ...volumeDraft(track.id), outputMax: 0.25 } }])
  await commit([{ kind: 'midi.mapping.update', mapping: volumeDraft(track.id) }])
  expect((await snapshot()).midiMappings).toEqual(added)

  await commit([{ kind: 'midi.mapping.remove', mappingId: 'mapping-volume' }])
  await commit([{ kind: 'midi.mapping.add', mapping: volumeDraft(track.id) }])
  expect((await snapshot()).midiMappings).toEqual(added)
})
