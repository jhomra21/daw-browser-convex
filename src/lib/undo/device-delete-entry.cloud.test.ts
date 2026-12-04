// The same undo and redo of a device delete against a cloud project: the project control path runs on the Convex test backend,
// and the history entry replays through it as the app does.
//
// How it could fail, and the scenario that catches each
// - the cloud restore puts the effect at the end of the chain or loses its automation -> chain, indexes, params and automation equal the state before
// - redo of a cloud delete leaves the device, or needs the recovery undo already spent  -> redo, undo, redo end in the exact state they name
// - an instrument is not restored by the cloud recovery                                 -> same equality for the instrument
import { expect, test } from 'bun:test'
import { convexTest } from 'convex-test'
import type { ControlActionV1 } from '@daw-browser/control'
import type { Track } from '@daw-browser/timeline-core/types'
import { api } from '../../../convex/_generated/api'
import schema from '../../../convex/schema'
import { convexApi, convexClient } from '~/lib/convex'
import { createProjectControlClient } from '~/lib/project-control-client'
import { unusedHistoryActions } from '~/test-support/unused-history-actions'
import { buildDeviceDeleteHistoryEntry, removeDevice, type DeviceRef } from './device-delete-entry'
import { execRedo, execUndo, type Deps } from './exec'

const modules = {
  './_generated/api.ts': () => import('../../../convex/_generated/api'),
  './assets.ts': () => import('../../../convex/assets'),
  './resumableAssetUploads.ts': () => import('../../../convex/resumableAssetUploads'),
  './control.ts': () => import('../../../convex/control'),
  './projects.ts': () => import('../../../convex/projects'),
  './r2Deletes.ts': () => import('../../../convex/r2Deletes'),
  './tracks.ts': () => import('../../../convex/tracks'),
}

const persisted = (id: string) => ({ source: 'persisted' as const, id })

const seed = async () => {
  const projectId = `cloud-device-delete-${crypto.randomUUID()}`
  const t = convexTest(schema, modules)
  const user = t.withIdentity({ subject: 'owner-1' })
  await user.mutation(api.projects.createOwnedRoom, { projectId })
  // The client's calls go to the signed-in test user.
  const client: typeof convexClient = Object.assign(Object.create(convexClient), { mutation: user.mutation.bind(user), query: user.query.bind(user) })
  const control = createProjectControlClient({ projectId, convexClient: client, convexApi })

  const act = (actions: ControlActionV1[]) => control.snapshotV2().then((snapshot) => control.commitV1({
    version: 'v1', projectId, expectedRevision: snapshot.project.revision, idempotencyKey: crypto.randomUUID(), actions,
  }))

  await act([{ kind: 'track.create', name: 'Keys', trackKind: 'instrument' }])
  const keys = (await control.snapshotV2()).tracks.find((track) => track.name === 'Keys')

  if (!keys) throw new Error('Expected the Keys track.')
  const target = { kind: 'track' as const, track: persisted(keys.id) }

  await act([
    { kind: 'instrument.set', target, instrumentKind: 'synth' },
    { kind: 'effect.upsert', clientRef: 'utility', target, effectKind: 'utility' },
    { kind: 'effect.upsert', clientRef: 'gate', target, effectKind: 'gate' },
    { kind: 'effect.upsert', clientRef: 'compressor', target, effectKind: 'compressor' },
  ])

  const gate = (await control.snapshotV2()).processors.find((processor) => processor.processor.kind === 'gate')

  if (!gate?.instanceId) throw new Error('Expected a gate effect.')
  const gateInstanceId = gate.instanceId
  await act([{ kind: 'automation.set', target, effect: persisted(gate.id), parameterId: 'gate.thresholdDb', enabled: true, points: [] }])

  const runtimeTracks: Track[] = [{ id: keys.id, name: keys.name, volume: 1, clips: [], kind: 'instrument', channelRole: 'track', sends: [] }]

  const deps: Deps = {
    convexClient: client, convexApi, getTracks: () => runtimeTracks, getHistoryEntries: () => [], projectId, userId: 'owner-1',
    persistLocalMix: () => undefined, grantTrackWrite: () => undefined, grantClipWrite: () => undefined, controlClient: control, actions: unusedHistoryActions,
  }

  const stateOf = async () => {
    const snapshot = await control.snapshotV2()

    return { processors: snapshot.processors.map(({ id: _id, ...processor }) => processor), automation: snapshot.automation }
  }

  const deleteDevice = async (device: DeviceRef) => {
    const recoveryId = await removeDevice(control, projectId, { trackId: keys.id, device })

    if (!recoveryId) throw new Error('Expected the delete to capture a recovery.')

    return buildDeviceDeleteHistoryEntry({ projectId, tracks: runtimeTracks, targetId: keys.id, device, recoveryId })
  }

  return { gateInstanceId, deps, stateOf, deleteDevice }
}

test('cloud: deleting a device from the middle of the chain: undo restores it in place with its automation; redo deletes it; undo works again', async () => {
  const world = await seed()
  const before = await world.stateOf()
  expect(before.processors.map((processor) => processor.processor.kind)).toEqual(['instrument', 'utility', 'gate', 'compressor'])

  const entry = await world.deleteDevice({ kind: 'effect', effectKind: 'gate', instanceId: world.gateInstanceId })
  const deleted = await world.stateOf()
  expect(deleted.processors.map((processor) => processor.processor.kind)).toEqual(['instrument', 'utility', 'compressor'])
  expect(deleted.automation).toEqual([])

  await execUndo(entry, world.deps)
  expect(await world.stateOf()).toEqual(before)
  await execRedo(entry, world.deps)
  expect(await world.stateOf()).toEqual(deleted)
  await execUndo(entry, world.deps)
  expect(await world.stateOf()).toEqual(before)
})

test('cloud: deleting an instrument: undo restores it, redo deletes it again', async () => {
  const world = await seed()
  const before = await world.stateOf()

  const entry = await world.deleteDevice({ kind: 'instrument' })
  const deleted = await world.stateOf()
  expect(deleted.processors.map((processor) => processor.processor.kind)).toEqual(['utility', 'gate', 'compressor'])

  await execUndo(entry, world.deps)
  expect(await world.stateOf()).toEqual(before)
  await execRedo(entry, world.deps)
  expect(await world.stateOf()).toEqual(deleted)
})
