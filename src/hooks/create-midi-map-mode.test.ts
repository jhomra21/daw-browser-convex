import 'fake-indexeddb/auto'
import { createRoot, createSignal, createStore, reconcile } from 'solid-js'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import type { ControlActionV1 } from '@daw-browser/control'
import { convexApi, convexClient } from '~/lib/convex'
import { createLocalProject } from '~/lib/local-project-db'
import { createProjectControlClient } from '~/lib/project-control-client'
import { commitProjectAction } from '~/lib/project-control-commit'
import { mappingDraft } from '~/lib/midi/midi-mapping-edit'
import type { HistoryEntry } from '~/lib/undo/types'
import { installHermeticWindow } from '~/lib/test/hermetic-browser-environment'
import { createMidiMapMode } from './create-midi-map-mode'

// Map Mode listens for its shortcut on the window; the edits under test never touch it. Earlier files can leave `window` as a
// non-writable property, which a plain assignment skips without error, so the stub is defined and restored as a property.
let restoreWindow = () => {}

beforeAll(() => { restoreWindow = installHermeticWindow({}) })

afterAll(() => restoreWindow())

const setup = async () => {
  const project = await createLocalProject(`Map mode ${crypto.randomUUID()}`)
  const control = createProjectControlClient({ projectId: project.id, convexClient, convexApi })

  await commitProjectAction(control, project.id, (): ControlActionV1 => ({ kind: 'track.create', clientRef: 'one', trackKind: 'audio' }))
  const track = (await control.snapshotV2()).tracks[0]

  if (!track) throw new Error('Expected a track.')
  const pushed: HistoryEntry[] = []
  const tracked: Promise<unknown>[] = []

  const map = createRoot(() => createMidiMapMode({
    projectId: () => project.id,
    userId: () => 'local',
    midi: { subscribe: () => () => undefined },
    pushHistory: (entry) => pushed.push(entry),
    trackEdit: (edit) => {
      tracked.push(edit)

      return edit
    },
    replays: () => 0,
  }))

  const add = (id: string, outputMin: number, outputMax: number) => commitProjectAction(control, project.id, (snapshot): ControlActionV1 => ({
    kind: 'midi.mapping.add',
    mapping: mappingDraft({ id, source: { kind: 'cc', controller: 7, channel: 1 }, target: { targetKey: track.id, parameterId: 'volume' }, outputMin, outputMax }, snapshot),
  }))

  return { project, control, map, pushed, tracked, add }
}

test('editing one endpoint keeps the other endpoint another editor just saved, and undo restores that record', async () => {
  const { project, control, map, pushed, tracked, add } = await setup()
  const shown = (await add('m1', 0, 1)).midiMappings[0]

  if (!shown) throw new Error('Expected a mapping.')

  await commitProjectAction(control, project.id, (snapshot): ControlActionV1 => ({
    kind: 'midi.mapping.update',
    mapping: { ...mappingDraftOf(snapshot, shown.id), outputMax: 0.4 },
  }))

  await map.setRange(shown, { outputMin: 0.2 })

  const stored = (await control.snapshotV2()).midiMappings[0]
  const entry = pushed[0]

  expect(tracked).toHaveLength(1)
  expect({ min: stored?.outputMin, max: stored?.outputMax }).toEqual({ min: 0.2, max: 0.4 })
  expect(entry?.type === 'midi-mapping-change' ? entry.data.before?.outputMax : undefined).toBe(0.4)
})

const mappingDraftOf = (snapshot: Awaited<ReturnType<ReturnType<typeof createProjectControlClient>['snapshotV2']>>, id: string) => {
  const record = snapshot.midiMappings.find((mapping) => mapping.id === id)

  if (!record) throw new Error('Expected the mapping.')

  return mappingDraft({ ...record, target: { targetKey: 'trackId' in record.target ? record.target.trackId : 'master', parameterId: record.target.parameterId } }, snapshot)
}

test('an open Mapping Browser follows a mapping another editor adds', async () => {
  const { map, add } = await setup()
  map.toggle()
  await add('m1', 0, 1)
  await waitFor(() => map.rows().map((row) => row.mapping.id), ['m1'])
  await add('m2', 0, 1)
  await waitFor(() => map.rows().map((row) => row.mapping.id).sort(), ['m1', 'm2'])
})

test('an open Mapping Browser refreshes after an in-place cloud view rewrite', async () => {
  const project = await createLocalProject(`Map mode ${crypto.randomUUID()}`)
  const control = createProjectControlClient({ projectId: project.id, convexClient, convexApi })

  const [cloudView, setCloudView] = createStore({
    midiMappings: [{ mappingId: 'initial' }],
    tracks: [],
    effects: [],
  })

  let snapshots = 0

  const pushed: HistoryEntry[] = []

  const map = createRoot(() => createMidiMapMode({
    projectId: () => 'cloud-project',
    userId: () => 'user-1',
    midi: { subscribe: () => () => undefined },
    pushHistory: (entry) => pushed.push(entry),
    trackEdit: (edit) => edit,
    replays: () => 0,
    cloudView: () => cloudView,
    control: () => ({
      ...control,
      snapshotV2: async () => {
        snapshots += 1

        return control.snapshotV2()
      },
    }),
  }))

  map.toggle()
  await waitFor(() => snapshots, 1)
  setCloudView(reconcile({
    midiMappings: [{ mappingId: 'updated' }],
    tracks: [],
    effects: [],
  }))
  await waitFor(() => snapshots, 2)
  expect(pushed).toEqual([])
})

test('an unrelated cloud track rewrite keeps unchanged Mapping Browser rows', async () => {
  const { project, control, add } = await setup()
  await add('m1', 0, 1)

  const [cloudView, setCloudView] = createStore({
    midiMappings: [{ mappingId: 'initial' }],
    tracks: [{ id: 'track-1', volume: 1 }],
    effects: [],
  })

  let snapshots = 0

  const mapping = createRoot(() => createMidiMapMode({
    projectId: () => project.id,
    userId: () => 'local',
    midi: { subscribe: () => () => undefined },
    pushHistory: () => undefined,
    trackEdit: (edit) => edit,
    replays: () => 0,
    cloudView: () => cloudView,
    control: () => ({
      ...control,
      snapshotV2: async () => {
        snapshots += 1

        return control.snapshotV2()
      },
    }),
  }))

  mapping.toggle()
  await waitFor(() => snapshots, 1)
  await waitFor(() => mapping.rows().length, 1)
  const row = mapping.rows()[0]

  if (!row) throw new Error('Expected a mapping row.')

  setCloudView(reconcile({
    midiMappings: [{ mappingId: 'initial' }],
    tracks: [{ id: 'track-1', volume: 0.5 }],
    effects: [],
  }))
  await waitFor(() => snapshots, 2)

  expect(mapping.rows()[0]).toBe(row)
})

test('an explicit refresh replaces a row after invalid range input', async () => {
  const { map, add } = await setup()
  await add('m1', 0.2, 0.8)
  map.toggle()
  await waitFor(() => map.rows().length, 1)
  const before = map.rows()[0]

  if (!before) throw new Error('Expected a mapping row.')

  await map.refresh()

  const after = map.rows()[0]

  expect(after).not.toBe(before)
  expect(after?.mapping.outputMin).toBe(0.2)
})

test('a failed range save replaces the row with the stored range', async () => {
  const { project, control, map, add } = await setup()
  await add('m1', 0.2, 0.8)
  map.toggle()
  await waitFor(() => map.rows().length, 1)
  const before = map.rows()[0]

  if (!before) throw new Error('Expected a mapping row.')

  const failedMap = createRoot(() => createMidiMapMode({
    projectId: () => project.id,
    userId: () => 'local',
    midi: { subscribe: () => () => undefined },
    pushHistory: () => undefined,
    trackEdit: (edit) => edit,
    replays: () => 0,
    control: () => ({
      ...control,
      commitV1: async () => { throw new Error('Save failed') },
    }),
  }))

  failedMap.toggle()
  await waitFor(() => failedMap.rows().length, 1)
  const stored = failedMap.rows()[0]

  if (!stored) throw new Error('Expected a mapping row.')

  await failedMap.setRange(stored.mapping, { outputMin: 0.6 })

  const refreshed = failedMap.rows()[0]

  expect(refreshed).not.toBe(stored)
  expect(refreshed?.mapping.outputMin).toBe(0.2)
})

test('a range save failure from a previous project does not set the current project error', async () => {
  const { project, control, add } = await setup()
  await add('m1', 0.2, 0.8)
  const projectB = await createLocalProject(`Map mode ${crypto.randomUUID()}`)
  const controlB = createProjectControlClient({ projectId: projectB.id, convexClient, convexApi })
  const [projectId, setProjectId] = createSignal(project.id)

  let rejectSave = (_cause: Error) => {}
  let beginSave = () => {}
  const saveStarted = new Promise<void>((resolve) => { beginSave = resolve })
  const saveFailure = new Promise<never>((_resolve, reject) => { rejectSave = reject })

  const map = createRoot(() => createMidiMapMode({
    projectId,
    userId: () => 'local',
    midi: { subscribe: () => () => undefined },
    pushHistory: () => undefined,
    trackEdit: (edit) => edit,
    replays: () => 0,
    control: () => {
      const selectedControl = projectId() === project.id ? control : controlB

      return projectId() === project.id
        ? {
          ...selectedControl,
          commitV1: () => {
            beginSave()

            return saveFailure
          },
        }
        : selectedControl
    },
  }))

  map.toggle()
  await waitFor(() => map.rows().length, 1)
  const row = map.rows()[0]

  if (!row) throw new Error('Expected a mapping row.')

  const save = map.setRange(row.mapping, { outputMin: 0.6 })
  await saveStarted
  setProjectId(projectB.id)
  await waitFor(() => map.error(), undefined)
  rejectSave(new Error('Project A save failed'))
  await save

  expect(map.error()).toBeUndefined()
})

test('a stale project refresh failure does not replace the current project error', async () => {
  const project = await createLocalProject(`Map mode ${crypto.randomUUID()}`)
  const control = createProjectControlClient({ projectId: project.id, convexClient, convexApi })
  const snapshot = await control.snapshotV2()
  const [projectId, setProjectId] = createSignal('project-a')

  type Snapshot = Awaited<ReturnType<typeof control.snapshotV2>>

  const requests: Array<{ resolve: (value: Snapshot) => void; reject: (cause: Error) => void }> = []

  const map = createRoot(() => createMidiMapMode({
    projectId,
    userId: () => 'user-1',
    midi: { subscribe: () => () => undefined },
    pushHistory: () => undefined,
    trackEdit: (edit) => edit,
    replays: () => 0,
    control: () => ({
      ...control,
      snapshotV2: () => new Promise<Snapshot>((resolve, reject) => {
        requests.push({
          resolve,
          reject,
        })
      }),
    }),
  }))

  map.toggle()
  await waitFor(() => requests.length, 1)
  setProjectId('project-b')
  await waitFor(() => requests.length, 2)
  requests[1]?.resolve(snapshot)
  await waitFor(() => map.rows().length, 0)
  requests[0]?.reject(new Error('Project A failed'))
  await Promise.resolve()
  await Promise.resolve()

  expect(map.error()).toBeUndefined()
})

const waitFor = async <Value>(read: () => Value, expected: Value) => {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (JSON.stringify(read()) === JSON.stringify(expected)) return
    await Bun.sleep(5)
  }

  expect(read()).toEqual(expected)
}
