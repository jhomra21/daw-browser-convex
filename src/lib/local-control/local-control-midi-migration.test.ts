import 'fake-indexeddb/auto'
import { expect, test } from 'bun:test'
import { z } from 'zod'
import { MAX_MIDI_MAPPINGS, MAX_PROJECT_MIDI_MAPPINGS } from '@daw-browser/shared'
import { projectSnapshotSchemaV2, type ControlActionV1 } from '@daw-browser/control'
import { subscribeToLocalProjectChanges } from '~/lib/local-project-changes'
import { createLocalProject, openLocalProjectDb } from '~/lib/local-project-db'
import { createLocalControlService } from './local-control-service'
import { migrateLocalLegacyMidiMappings } from './local-control-midi-migration'

const actor = { subject: 'local:00000000-0000-4000-8000-000000000000' }

const legacy = (id: string) => ({ id, source: { kind: 'cc' as const, controller: 7 }, target: { parameterId: 'volume' }, outputMin: 0, outputMax: 1 })

const setup = async (trackCount: number) => {
  const project = await createLocalProject(`Migration ${crypto.randomUUID()}`)
  const service = createLocalControlService({ actor })
  let key = 0

  const commit = (actions: ControlActionV1[]) => service.commit(z.json().parse(JSON.parse(JSON.stringify({
    version: 'v1', projectId: project.id, idempotencyKey: `migration-commit-${key++}`, actions,
  }))))

  const snapshot = async () => projectSnapshotSchemaV2.parse(await service.snapshotV2({ projectId: project.id }))

  await commit(Array.from({ length: trackCount }, (_, index) => ({ kind: 'track.create', clientRef: `track-${index}`, trackKind: 'instrument' }) satisfies ControlActionV1))

  const tracks = (await snapshot()).tracks.filter((track) => track.kind === 'instrument' && track.channelRole === 'track')

  const clip = (index: number, mappings: ReturnType<typeof legacy>[]) => ({
    kind: 'clip.midi.create',
    track: { source: 'persisted', id: tracks[index]?.id ?? '' },
    startSec: 0,
    duration: 1,
    wave: 'sine',
    notes: [],
    mappings,
  }) satisfies ControlActionV1

  return { project, commit, snapshot, clip }
}

test('legacy-midi-mappings-migrate-once-to-project: moves clip mappings to the project in one revision and a retry does nothing', async () => {
  const { project, commit, snapshot, clip } = await setup(2)

  await commit([clip(0, [legacy('a'), legacy('shared')]), clip(1, [legacy('shared')])])
  const before = await snapshot()
  const trackOfA = before.clips.find((entry) => entry.midi?.mappings?.some((mapping) => mapping.id === 'a'))?.trackId ?? ''

  expect(before.clips.flatMap((entry) => entry.midi?.mappings ?? [])).toHaveLength(3)
  expect(before.midiMappings).toEqual([])

  expect(await migrateLocalLegacyMidiMappings(project.id)).toEqual({ status: 'migrated' })

  const after = await snapshot()
  expect(after.project.revision).toBe(before.project.revision + 1)
  expect(after.clips.flatMap((entry) => entry.midi?.mappings ?? [])).toEqual([])
  expect(after.midiMappings.map((entry) => entry.id)).toEqual(['a', 'shared', expect.stringMatching(/^shared~/)])
  expect(after.midiMappings.find((entry) => entry.id === 'a')?.target).toEqual({ trackId: trackOfA, parameterId: 'volume' })
  expect(new Set(after.midiMappings.map((entry) => 'trackId' in entry.target && entry.target.trackId)).size).toBe(2)

  const db = await openLocalProjectDb(project.id)
  expect(await db.get('projectState', 'midi-mappings-migrated')).toBeDefined()

  expect(await migrateLocalLegacyMidiMappings(project.id)).toEqual({ status: 'already-migrated' })
  expect((await snapshot()).project.revision).toBe(after.project.revision)
})

test('a committed migration publishes a project change; a repeat does not', async () => {
  const { project, commit, clip } = await setup(1)
  await commit([clip(0, [legacy('a')])])

  let notified = 0
  const unsubscribe = subscribeToLocalProjectChanges(project.id, () => { notified++ })

  await migrateLocalLegacyMidiMappings(project.id)
  expect(notified).toBe(1)

  await migrateLocalLegacyMidiMappings(project.id)
  unsubscribe()
  expect(notified).toBe(1)
})

test('a colliding maximum-length ID migrates to a valid collection the snapshot still parses', async () => {
  const { project, commit, snapshot, clip } = await setup(2)
  const longId = 'x'.repeat(256)

  await commit([clip(0, [legacy(longId)]), clip(1, [{ ...legacy(longId), outputMax: 0.5 }])])
  expect(await migrateLocalLegacyMidiMappings(project.id)).toEqual({ status: 'migrated' })

  const after = await snapshot()
  expect(after.midiMappings).toHaveLength(2)
  expect(after.midiMappings.every((entry) => entry.id.length <= 256)).toBe(true)
})

test('legacy-midi-migration-retries-atomically: a failed migration changes nothing and the retry completes it', async () => {
  const clipCount = Math.ceil(MAX_PROJECT_MIDI_MAPPINGS / MAX_MIDI_MAPPINGS) + 1
  const { project, commit, snapshot, clip } = await setup(clipCount)

  await commit(Array.from({ length: clipCount }, (_, index) => clip(index, Array.from({ length: MAX_MIDI_MAPPINGS }, (_, slot) => legacy(`c${index}-${slot}`)))))
  const before = await snapshot()

  await expect(migrateLocalLegacyMidiMappings(project.id)).rejects.toThrow('limit')

  const failed = await snapshot()
  expect(failed.project.revision).toBe(before.project.revision)
  expect(failed.midiMappings).toEqual([])
  expect(failed.clips.flatMap((entry) => entry.midi?.mappings ?? [])).toHaveLength(clipCount * MAX_MIDI_MAPPINGS)
  expect(await (await openLocalProjectDb(project.id)).get('projectState', 'midi-mappings-migrated')).toBeUndefined()

  const drop = failed.clips.slice(0, 2).map((entry) => ({ kind: 'clip.midi.set', clip: { source: 'persisted', id: entry.id }, wave: 'sine', notes: [], mappings: [] }) satisfies ControlActionV1)
  await commit(drop)

  expect(await migrateLocalLegacyMidiMappings(project.id)).toEqual({ status: 'migrated' })
  const done = await snapshot()
  expect(done.midiMappings).toHaveLength((clipCount - 2) * MAX_MIDI_MAPPINGS)
  expect(done.clips.flatMap((entry) => entry.midi?.mappings ?? [])).toEqual([])
})
