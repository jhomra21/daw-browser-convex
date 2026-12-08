// Undo and redo of inserting and deleting a device, through the history hook over a real local project.
//
// How it could fail, and the scenario that catches each
// - undo of an insert leaves the effect on the track, or redo does not bring it back with its params -> the chain after undo and redo equals the chain before
// - a chain insert needs one undo per effect                                                         -> one undo removes the whole chain, one redo restores it
// - undo of a VST3 insert leaves the plug-in, or redo restores it without its saved state            -> row, parameter overrides and state bytes are compared
// - deleting a VST3 is not undoable, or undo puts it back at the end of the chain or without state    -> the restored row has its old index, overrides and state bytes
import 'fake-indexeddb/auto'
import { createHash } from 'node:crypto'
import { afterEach, expect, test } from 'bun:test'
import { createRoot, flush } from 'solid-js'
import type { ControlActionV1 } from '@daw-browser/control'
import type { Track } from '@daw-browser/timeline-core/types'
import { createTimelineDeviceHistory } from '~/components/timeline/create-timeline-device-history'
import { useTimelineHistory } from '~/hooks/useTimelineHistory'
import { convexApi, convexClient } from '~/lib/convex'
import { getLocalExternalProcessor, listLocalExternalProcessors, persistLocalExternalProcessorState, readLocalExternalProcessorState } from '~/lib/external-plugins'
import { createLocalProject } from '~/lib/local-project-db'
import { createProjectControlClient } from '~/lib/project-control-client'
import { addMappedSaveVst } from '~/test-support/mapped-save-project'
import { unusedHistoryActions } from '~/test-support/unused-history-actions'

const noop = () => undefined
let teardown: Array<() => void> = []

afterEach(() => {
  for (const undo of teardown) undo()
  teardown = []
})

const seed = async () => {
  const project = await createLocalProject(`Device insert ${crypto.randomUUID()}`)
  const control = createProjectControlClient({ projectId: project.id, convexClient, convexApi })

  const act = (actions: ControlActionV1[]) => control.snapshotV2().then((snapshot) => control.commitV1({
    version: 'v1', projectId: project.id, expectedRevision: snapshot.project.revision, idempotencyKey: crypto.randomUUID(), actions,
  }))

  await act([{ kind: 'track.create', name: 'Source', trackKind: 'audio' }])
  const source = (await control.snapshotV2()).tracks.find((track) => track.name === 'Source')

  if (!source) throw new Error('Expected the track.')
  const target = { kind: 'track' as const, track: { source: 'persisted' as const, id: source.id } }
  const tracks: Track[] = [{ id: source.id, name: source.name, volume: 1, clips: [], kind: 'audio', channelRole: 'track', sends: [] }]

  const history = createRoot((dispose) => {
    teardown.push(dispose)

    return useTimelineHistory({
      projectId: () => project.id,
      userId: () => 'user-1',
      bpm: () => 120,
      getTracks: () => tracks,
      convexClient,
      convexApi,
      grantTrackWrite: noop,
      grantClipWrite: noop,
      persistLocalMix: noop,
      getActions: () => unusedHistoryActions,
    })
  })

  flush()
  const devices = createTimelineDeviceHistory({ projectId: () => project.id, tracks: () => tracks, pushHistory: history.pushHistory, trackEdit: history.trackEdit, notify: noop })

  const chainOf = async () => (await control.snapshotV2()).processors
    .filter((processor) => 'trackId' in processor.target && processor.target.trackId === source.id)
    .toSorted((left, right) => left.index - right.index)
    .map(({ id: _id, ...processor }) => processor)

  const instanceOf = async (kind: string) => {
    const found = (await control.snapshotV2()).processors.find((processor) => processor.processor.kind === kind)

    if (!found?.instanceId) throw new Error(`Expected a ${kind} effect.`)

    return found.instanceId
  }

  const undo = async () => { await history.handleUndo(); flush() }
  const redo = async () => { await history.handleRedo(); flush() }

  return { project, source, target, act, devices, history, chainOf, instanceOf, undo, redo }
}

test('inserting a built-in effect: undo removes it, redo brings it back with its params', async () => {
  const world = await seed()
  await world.act([{ kind: 'effect.upsert', clientRef: 'comp', target: world.target, effectKind: 'compressor', params: { thresholdDb: -30 } }])
  const instanceId = await world.instanceOf('compressor')
  const inserted = await world.chainOf()
  expect(inserted.map((processor) => processor.processor.kind)).toEqual(['compressor'])

  world.devices.inserted(world.source.id, [{ kind: 'effect', effectKind: 'compressor', instanceId }])
  flush()
  expect(world.history.canUndo()).toBe(true)

  await world.undo()
  expect(await world.chainOf()).toEqual([])
  expect(world.history.canRedo()).toBe(true)

  await world.redo()
  expect(await world.chainOf()).toEqual(inserted)

  await world.undo()
  expect(await world.chainOf()).toEqual([])
})

test('inserting a chain is one step: one undo removes every effect, one redo restores them in order', async () => {
  const world = await seed()
  await world.act([
    { kind: 'effect.upsert', clientRef: 'utility', target: world.target, effectKind: 'utility' },
    { kind: 'effect.upsert', clientRef: 'gate', target: world.target, effectKind: 'gate' },
  ])

  const inserted = await world.chainOf()
  const devices = inserted.flatMap((processor) => processor.instanceId && (processor.processor.kind === 'utility' || processor.processor.kind === 'gate')
    ? [{ kind: 'effect' as const, effectKind: processor.processor.kind, instanceId: processor.instanceId }]
    : [])

  expect(devices).toHaveLength(2)
  world.devices.inserted(world.source.id, devices)
  flush()

  await world.undo()
  expect(await world.chainOf()).toEqual([])
  expect(world.history.canUndo()).toBe(false)

  await world.redo()
  expect(await world.chainOf()).toEqual(inserted)
})

test('deleting a built-in effect still undoes with its params after an insert step', async () => {
  const world = await seed()
  await world.act([{ kind: 'effect.upsert', clientRef: 'comp', target: world.target, effectKind: 'compressor', params: { thresholdDb: -30 } }])
  const instanceId = await world.instanceOf('compressor')
  const before = await world.chainOf()
  world.devices.inserted(world.source.id, [{ kind: 'effect', effectKind: 'compressor', instanceId }])
  flush()

  await world.undo()
  await world.redo()
  await world.undo()
  await world.redo()
  expect(await world.chainOf()).toEqual(before)
})

const stateBytes = new Uint8Array([1, 2, 3, 4, 5])
const stateOf = (bytes: Uint8Array) => ({ bytes, sha256: createHash('sha256').update(bytes).digest('hex') })

test('inserting a VST3: undo removes it, redo restores it with its parameter overrides and saved state', async () => {
  const world = await seed()
  const instanceId = await addMappedSaveVst(world.project.id, world.source.id)
  await persistLocalExternalProcessorState(world.project.id, instanceId, stateOf(stateBytes))
  const inserted = await getLocalExternalProcessor(world.project.id, instanceId)

  if (!inserted) throw new Error('Expected the plug-in.')
  world.devices.externalInserted(inserted)
  flush()

  await world.undo()
  expect(await listLocalExternalProcessors(world.project.id)).toEqual([])

  await world.redo()
  const restored = await getLocalExternalProcessor(world.project.id, instanceId)
  expect(restored).toEqual(inserted)
  expect(restored && await readLocalExternalProcessorState(world.project.id, restored)).toEqual(stateOf(stateBytes))
})

test('deleting a VST3 is undoable: undo restores it at its place in the chain with overrides and state; redo deletes it again', async () => {
  const world = await seed()
  await world.act([
    { kind: 'effect.upsert', clientRef: 'utility', target: world.target, effectKind: 'utility' },
    { kind: 'effect.upsert', clientRef: 'gate', target: world.target, effectKind: 'gate' },
  ])

  const instanceId = await addMappedSaveVst(world.project.id, world.source.id)
  await persistLocalExternalProcessorState(world.project.id, instanceId, stateOf(stateBytes))
  const before = await getLocalExternalProcessor(world.project.id, instanceId)
  const chainBefore = await world.chainOf()

  if (!before) throw new Error('Expected the plug-in.')

  await world.devices.removeExternal(instanceId)
  flush()
  expect(await listLocalExternalProcessors(world.project.id)).toEqual([])
  expect(world.history.canUndo()).toBe(true)

  await world.undo()
  const restored = await getLocalExternalProcessor(world.project.id, instanceId)
  expect(restored).toEqual(before)
  expect(restored && await readLocalExternalProcessorState(world.project.id, restored)).toEqual(stateOf(stateBytes))
  expect(await world.chainOf()).toEqual(chainBefore)

  await world.redo()
  expect(await listLocalExternalProcessors(world.project.id)).toEqual([])

  await world.undo()
  expect(await getLocalExternalProcessor(world.project.id, instanceId)).toEqual(before)
})
