// The same undo and redo of a device insert against a cloud project, replayed through project control on the Convex test backend.
//
// How it could fail, and the scenario that catches each
// - undo of a cloud insert leaves the effect, or redo restores it without its params -> the processors after redo equal the processors after the insert
// - a collaborator removed the device first and undo deletes something else or throws  -> the undo applies nothing and leaves the project as the collaborator left it
import { expect, test } from 'bun:test'
import { convexTest } from 'convex-test'
import type { ControlActionV1 } from '@daw-browser/control'
import { createDefaultCompressorParams } from '@daw-browser/shared'
import type { Track } from '@daw-browser/timeline-core/types'
import { api } from '../../../convex/_generated/api'
import schema from '../../../convex/schema'
import { convexApi, convexClient } from '~/lib/convex'
import { createProjectControlClient } from '~/lib/project-control-client'
import { unusedHistoryActions } from '~/test-support/unused-history-actions'
import { removeDevice } from './device-delete-entry'
import { buildDeviceInsertHistoryEntry } from './device-insert-entry'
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

const seed = async () => {
  const projectId = `cloud-device-insert-${crypto.randomUUID()}`
  const t = convexTest(schema, modules)
  const user = t.withIdentity({ subject: 'owner-1' })
  await user.mutation(api.projects.createOwnedRoom, { projectId })
  const client: typeof convexClient = Object.assign(Object.create(convexClient), { mutation: user.mutation.bind(user), query: user.query.bind(user) })
  const control = createProjectControlClient({ projectId, convexClient: client, convexApi })

  const act = (actions: ControlActionV1[]) => control.snapshotV2().then((snapshot) => control.commitV1({
    version: 'v1', projectId, expectedRevision: snapshot.project.revision, idempotencyKey: crypto.randomUUID(), actions,
  }))

  await act([{ kind: 'track.create', name: 'Track', trackKind: 'audio' }])
  const track = (await control.snapshotV2()).tracks.find((candidate) => candidate.name === 'Track')

  if (!track) throw new Error('Expected the track.')
  await act([{ kind: 'effect.upsert', clientRef: 'comp', target: { kind: 'track', track: { source: 'persisted', id: track.id } }, effectKind: 'compressor', params: { ...createDefaultCompressorParams(), thresholdDb: -30 } }])
  const compressor = (await control.snapshotV2()).processors.find((processor) => processor.processor.kind === 'compressor')

  if (!compressor?.instanceId) throw new Error('Expected a compressor.')
  const runtimeTracks: Track[] = [{ id: track.id, name: track.name, volume: 1, clips: [], kind: 'audio', channelRole: 'track', sends: [] }]

  const deps: Deps = {
    convexClient: client, convexApi, getTracks: () => runtimeTracks, getHistoryEntries: () => [], projectId, userId: 'owner-1',
    persistLocalMix: () => undefined, grantTrackWrite: () => undefined, grantClipWrite: () => undefined, controlClient: control, actions: unusedHistoryActions,
  }

  const device = { kind: 'effect' as const, effectKind: 'compressor' as const, instanceId: compressor.instanceId }
  const entry = buildDeviceInsertHistoryEntry({ projectId, tracks: runtimeTracks, targetId: track.id, devices: [device] })
  const processorsOf = async () => (await control.snapshotV2()).processors.map(({ id: _id, ...processor }) => processor)

  return { control, projectId, track, deps, entry, device, processorsOf }
}

test('cloud: undo of an insert removes the device; redo restores it with its params', async () => {
  const world = await seed()
  const inserted = await world.processorsOf()
  expect(inserted).toHaveLength(1)

  expect(await execUndo(world.entry, world.deps)).toEqual({ applied: true, skipped: [] })
  expect(await world.processorsOf()).toEqual([])

  await execRedo(world.entry, world.deps)
  expect(await world.processorsOf()).toEqual(inserted)
  await execUndo(world.entry, world.deps)
  expect(await world.processorsOf()).toEqual([])
})

test('cloud: undo of an insert applies nothing when a collaborator already removed the device', async () => {
  const world = await seed()
  await removeDevice(world.control, world.projectId, { trackId: world.track.id, device: world.device })

  expect(await execUndo(world.entry, world.deps)).toEqual({ applied: false, skipped: ['device'] })
  expect(await world.processorsOf()).toEqual([])
})
