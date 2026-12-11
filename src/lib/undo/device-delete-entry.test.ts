// Undo of deleting a device, end to end over the real local project control: the history entry restores the device through the
// recovery that the delete captured, and redo deletes it again.
//
// How it could fail, and the scenario that catches each
// - undo puts the effect back at the end of the chain, or with default params   -> the chain, indexes and params equal the chain before the delete
// - undo drops the automation or the sidechain route that named the effect        -> both are back, naming the effect instance
// - redo leaves the device, or a second undo uses the recovery redo already spent -> redo, undo, redo, undo each end in the exact state they name
// - an instrument is not restored with its params and automation                  -> same equality for the instrument
// - a frozen track loses a device, or a refused delete still adds history        -> the delete is refused with the freeze reason and nothing changed
import 'fake-indexeddb/auto'
import { expect, test } from 'bun:test'
import { readControlErrorV1, type ControlActionV1 } from '@daw-browser/control'
import { createDefaultSynthParams } from '@daw-browser/shared'
import type { Track } from '@daw-browser/timeline-core/types'
import { freezeAssetRow } from '~/lib/freeze/local-freeze-test-support'
import { makeFreeze } from '~/lib/freeze/freeze-test-fixtures'
import { setLocalTrackFreeze } from '~/lib/freeze/local-track-freeze-store'
import { convexApi, convexClient } from '~/lib/convex'
import { setLocalEffect } from '~/lib/local-effects'
import { createLocalProject, openLocalProjectDb } from '~/lib/local-project-db'
import { createProjectControlClient } from '~/lib/project-control-client'
import { unusedHistoryActions } from '~/test-support/unused-history-actions'
import { buildDeviceDeleteHistoryEntry, removeDevice } from './device-delete-entry'
import { execRedo, execUndo, type Deps } from './exec'
import type { DeviceRef } from './types'

const persisted = (id: string) => ({ source: 'persisted' as const, id })
const FROZEN = 'This track is frozen. Unfreeze it to change its devices.'

const seed = async () => {
  const project = await createLocalProject(`Device delete ${crypto.randomUUID()}`)
  const control = createProjectControlClient({ projectId: project.id, convexClient, convexApi })

  const act = (actions: ControlActionV1[]) => control.snapshotV2().then((snapshot) => control.commitV1({
    version: 'v1', projectId: project.id, expectedRevision: snapshot.project.revision, idempotencyKey: crypto.randomUUID(), actions,
  }))

  await act([{ kind: 'track.create', name: 'Source', trackKind: 'audio' }, { kind: 'track.create', name: 'Keys', trackKind: 'instrument' }])
  const tracks = (await control.snapshotV2()).tracks
  const source = tracks.find((track) => track.name === 'Source')
  const keys = tracks.find((track) => track.name === 'Keys')

  if (!source || !keys) throw new Error('Expected the two tracks.')
  const target = { kind: 'track' as const, track: persisted(keys.id) }

  await act([
    { kind: 'effect.upsert', clientRef: 'utility', target, effectKind: 'utility' },
    { kind: 'effect.upsert', clientRef: 'gate', target, effectKind: 'gate' },
    { kind: 'effect.upsert', clientRef: 'compressor', target, effectKind: 'compressor' },
  ])

  // The instrument is stored the way the app stores it, beside a chain whose indexes start at 0.
  await setLocalEffect(project.id, keys.id, 'instrument', { kind: 'synth', instanceId: `synth:${keys.id}`, params: createDefaultSynthParams() })

  const effectOf = async (kind: string) => {
    const found = (await control.snapshotV2()).processors.find((processor) => processor.processor.kind === kind && 'trackId' in processor.target && processor.target.trackId === keys.id)

    if (!found?.instanceId) throw new Error(`Expected a ${kind} effect.`)

    return { id: found.id, instanceId: found.instanceId }
  }

  const gate = await effectOf('gate')
  const compressor = await effectOf('compressor')

  await act([
    { kind: 'automation.set', target, effect: persisted(gate.id), parameterId: 'gate.thresholdDb', enabled: true, points: [] },
    { kind: 'sidechain.set', source: persisted(source.id), target: persisted(keys.id), effect: persisted(compressor.id) },
  ])

  const runtimeTracks: Track[] = [source, keys].map((track) => ({ id: track.id, name: track.name, volume: 1, clips: [], kind: track.kind, channelRole: 'track', sends: [] }))

  const deps: Deps = {
    convexClient, convexApi, getTracks: () => runtimeTracks, getHistoryEntries: () => [], projectId: project.id, userId: 'user',
    persistLocalMix: () => undefined, grantTrackWrite: () => undefined, grantClipWrite: () => undefined, controlClient: control, actions: unusedHistoryActions,
  }

  // What a replay must reproduce: the chain in order with its params, and the automation and routes that name a device. Row ids are new after a
  // restore, and a restored instrument shifts the chain's indexes by one, so a position is the order, not the index.
  const stateOf = async () => {
    const snapshot = await control.snapshotV2()
    const onKeys = snapshot.processors.filter((processor) => 'trackId' in processor.target && processor.target.trackId === keys.id)

    return {
      chain: onKeys.filter((processor) => processor.processor.kind !== 'instrument').toSorted((left, right) => left.index - right.index).map(({ id: _id, index: _index, ...processor }) => processor),
      instrument: onKeys.filter((processor) => processor.processor.kind === 'instrument').map(({ id: _id, index: _index, ...processor }) => processor),
      automation: snapshot.automation.filter((entry) => 'trackId' in entry.target && entry.target.trackId === keys.id),
      sidechains: snapshot.sidechains,
    }
  }

  const deleteDevice = async (device: DeviceRef) => {
    const recoveryId = await removeDevice(control, project.id, { trackId: keys.id, device })

    if (!recoveryId) throw new Error('Expected the delete to capture a recovery.')

    return buildDeviceDeleteHistoryEntry({ projectId: project.id, tracks: runtimeTracks, targetId: keys.id, device, recoveryId })
  }

  return { project, control, keys, gate, compressor, deps, stateOf, deleteDevice, runtimeTracks }
}

test('deleting a device from the middle of the chain: undo restores it in place with its params and automation; redo deletes it; undo works again', async () => {
  const world = await seed()
  const before = await world.stateOf()
  expect(before.chain.map((processor) => processor.processor.kind)).toEqual(['utility', 'gate', 'compressor'])
  expect(before.instrument).toHaveLength(1)
  expect(before.automation).toHaveLength(1)

  const entry = await world.deleteDevice({ kind: 'effect', effectKind: 'gate', instanceId: world.gate.instanceId })
  expect(entry).toMatchObject({ type: 'device-delete', data: { trackRef: world.keys.id, device: { kind: 'effect', effectKind: 'gate', instanceId: world.gate.instanceId } } })
  const deleted = await world.stateOf()
  expect(deleted.chain.map((processor) => processor.processor.kind)).toEqual(['utility', 'compressor'])
  expect(deleted.automation).toEqual([])

  await execUndo(entry, world.deps)
  expect(await world.stateOf()).toEqual(before)

  await execRedo(entry, world.deps)
  expect(await world.stateOf()).toEqual(deleted)

  await execUndo(entry, world.deps)
  expect(await world.stateOf()).toEqual(before)
  await execRedo(entry, world.deps)
  expect(await world.stateOf()).toEqual(deleted)
})

test('deleting the sidechained compressor: undo restores the sidechain route that named it', async () => {
  const world = await seed()
  const before = await world.stateOf()
  expect(before.sidechains).toHaveLength(1)

  const entry = await world.deleteDevice({ kind: 'effect', effectKind: 'compressor', instanceId: world.compressor.instanceId })
  expect((await world.stateOf()).sidechains).toEqual([])

  await execUndo(entry, world.deps)
  expect(await world.stateOf()).toEqual(before)
  await execRedo(entry, world.deps)
  expect((await world.stateOf()).sidechains).toEqual([])
})

test('deleting an instrument: undo restores it with its params, redo deletes it again', async () => {
  const world = await seed()
  const before = await world.stateOf()

  const entry = await world.deleteDevice({ kind: 'instrument' })
  expect(entry).toMatchObject({ type: 'device-delete', data: { trackRef: world.keys.id, device: { kind: 'instrument' } } })
  const deleted = await world.stateOf()
  expect(deleted.chain.map((processor) => processor.processor.kind)).toEqual(['utility', 'gate', 'compressor'])
  expect(deleted.instrument).toEqual([])

  await execUndo(entry, world.deps)
  expect(await world.stateOf()).toEqual(before)
  await execRedo(entry, world.deps)
  expect(await world.stateOf()).toEqual(deleted)
  await execUndo(entry, world.deps)
  expect(await world.stateOf()).toEqual(before)
})

test('a device that is not on the track deletes nothing and captures no recovery', async () => {
  const world = await seed()
  const before = await world.stateOf()

  expect(await removeDevice(world.control, world.project.id, { trackId: world.keys.id, device: { kind: 'effect', effectKind: 'gate', instanceId: 'missing-instance' } })).toBeUndefined()
  expect(await world.stateOf()).toEqual(before)
})

test('a frozen track refuses to delete a device or its instrument with the freeze reason and changes nothing', async () => {
  const world = await seed()
  const asset = freezeAssetRow()
  await (await openLocalProjectDb(world.project.id)).put('assets', asset)

  await setLocalTrackFreeze(world.project.id, makeFreeze({
    trackId: world.keys.id,
    segments: [{ id: 'seg-1', assetKey: asset.id, startSec: 0, durationSec: 20, sampleRate: 48_000, channelCount: 2 }],
    windows: [{ id: 'w1', segmentId: 'seg-1', contentOriginFileSec: 2, bodyEndFileSec: 6, tailEndFileSec: 9 }],
    clipWindowIds: {},
  }))

  const before = await world.stateOf()

  const devices: DeviceRef[] = [{ kind: 'effect', effectKind: 'gate', instanceId: world.gate.instanceId }, { kind: 'instrument' }]

  for (const device of devices) {
    const refusal = await removeDevice(world.control, world.project.id, { trackId: world.keys.id, device }).then(() => undefined, readControlErrorV1)
    expect(refusal?.message).toBe(FROZEN)
  }

  expect(await world.stateOf()).toEqual(before)
})

test('deleting devices from several places at once removes each once and every request settles', async () => {
  const world = await seed()
  const gate: DeviceRef = { kind: 'effect', effectKind: 'gate', instanceId: world.gate.instanceId }
  const compressor: DeviceRef = { kind: 'effect', effectKind: 'compressor', instanceId: world.compressor.instanceId }

  const results = await Promise.allSettled([gate, gate, compressor, compressor, gate, compressor].map((device) => removeDevice(world.control, world.project.id, { trackId: world.keys.id, device })))

  expect(results.map((result) => result.status)).toEqual(Array(6).fill('fulfilled'))
  expect(results.flatMap((result) => result.status === 'fulfilled' && result.value ? [result.value] : [])).toHaveLength(2)
  expect((await world.stateOf()).chain.map((processor) => processor.processor.kind)).toEqual(['utility'])
})
