import 'fake-indexeddb/auto'
import { afterAll, expect, test } from 'bun:test'
import { z } from 'zod'
import { projectSnapshotSchemaV1, projectSnapshotSchemaV2, type ControlActionV1 } from '@daw-browser/control'
import { createLocalProject, openLocalProjectDb, type LocalProjectAssetRow } from '~/lib/local-project-db'
import { listLocalTrackFreezes } from '~/lib/freeze/local-track-freeze-store'
import { freezeAssetRow } from '~/lib/freeze/local-freeze-test-support'
import { localControlTrackFreezeFingerprints } from './local-control-track-freezes'
import { createLocalControlService } from './local-control-service'

// Failure modes for the track.freeze.set and track.freeze.clear control actions on a local project. Written before the implementation.
const actor = { subject: 'local:00000000-0000-4000-8000-000000000000' }

const renderedWith = { runtime: 'browser' as const, timeSignature: { numerator: 4, denominator: 4 }, sampleRate: 48_000, tail: { thresholdDbfs: -60, holdSec: 1, maximumSec: 10 } }

const report: Record<string, string> = {}

afterAll(() => Bun.write(
  new URL('../../../acceptance-reports/track-freeze-control/local-control.json', import.meta.url),
  `${JSON.stringify({ suite: 'src/lib/local-control/track-freeze-control.test.ts', scenarios: report }, null, 2)}\n`,
))

type FreezeSetAction = Extract<ControlActionV1, { kind: 'track.freeze.set' }>

type RequestBody = { version: 'v1'; projectId: string; actions: ControlActionV1[]; idempotencyKey?: string; expectedRevision?: number; approvalToken?: string }

const wire = (value: RequestBody) => z.json().parse(JSON.parse(JSON.stringify(value)))
const ref = (id: string) => ({ source: 'persisted' as const, id })

const uploadAssetRow = (): LocalProjectAssetRow => ({ ...freezeAssetRow('upload-1'), sourceKind: 'upload', name: 'Loop' })

const setup = async () => {
  const project = await createLocalProject(`Freeze control ${crypto.randomUUID()}`)
  const service = createLocalControlService({ actor })
  let key = 0

  const commit = (actions: ControlActionV1[], expectedRevision?: number) => service.commit(wire({
    version: 'v1', projectId: project.id, idempotencyKey: `freeze-commit-${key++}`, expectedRevision, actions,
  }))

  const preview = (actions: ControlActionV1[]) => service.preview(wire({ version: 'v1', projectId: project.id, actions }))
  const snapshot = async () => projectSnapshotSchemaV2.parse(await service.snapshotV2({ projectId: project.id }))

  const created = await commit([
    { kind: 'track.create', clientRef: 'keys', trackKind: 'instrument' },
    { kind: 'track.create', clientRef: 'group', trackKind: 'audio', channelRole: 'group' },
    { kind: 'track.create', clientRef: 'return', trackKind: 'audio', channelRole: 'return' },
    { kind: 'track.create', clientRef: 'empty', trackKind: 'instrument' },
  ])

  const idOf = (clientRef: string) => created.resolvedRefs.find((entry) => entry.clientRef === clientRef)?.id ?? ''
  const clipCreated = await commit([{ kind: 'clip.midi.create', clientRef: 'clip', track: ref(idOf('keys')), startSec: 2, duration: 4, wave: 'sine', notes: [] }])
  const clip = clipCreated.resolvedRefs.find((entry) => entry.clientRef === 'clip')?.id ?? ''
  const db = await openLocalProjectDb(project.id)
  await db.put('assets', freezeAssetRow('freeze-asset-1'))
  await db.put('assets', freezeAssetRow('freeze-asset-2'))
  await db.put('assets', uploadAssetRow())

  const fingerprints = async (trackId: string) => {
    const value = localControlTrackFreezeFingerprints({ entities: await db.getAll('entities'), assets: await db.getAll('assets') }, trackId, renderedWith)

    if (!value) throw new Error('Expected the track to exist.')

    return value
  }

  const setAction = async (overrides: Partial<FreezeSetAction> = {}): Promise<FreezeSetAction> => ({
    kind: 'track.freeze.set',
    track: ref(idOf('keys')),
    freezeId: 'freeze-1',
    segments: [{ id: 'seg-1', asset: ref('freeze-asset-1'), startSec: 0, durationSec: 20, sampleRate: 48_000, channelCount: 2 }],
    windows: [{ id: 'w1', segmentId: 'seg-1', contentOriginFileSec: 2, bodyEndFileSec: 6, tailEndFileSec: 9 }],
    clipWindowIds: { [clip]: 'w1' },
    renderedBpm: 120,
    renderedWith,
    fingerprints: await fingerprints(idOf('keys')),
    ...overrides,
  })

  return { project, service, commit, preview, snapshot, idOf, clip, db, setAction, fingerprints }
}

const code = async (promise: Promise<unknown>) => {
  try {
    await promise
  } catch (error) {
    return z.object({ data: z.object({ code: z.string() }) }).safeParse(error).data?.data.code
  }

  return undefined
}

test('preview rejects every freeze that cannot be committed, and writes nothing', async () => {
  const world = await setup()
  const before = (await world.snapshot()).project.revision
  const good = await world.fingerprints(world.idOf('keys'))

  const cases: Array<[string, Partial<FreezeSetAction>]> = [
    ['group-track', { track: ref(world.idOf('group')) }],
    ['return-track', { track: ref(world.idOf('return')) }],
    ['empty-track', { track: ref(world.idOf('empty')) }],
    ['missing-asset', { segments: [{ id: 'seg-1', asset: ref('nope'), startSec: 0, durationSec: 20, sampleRate: 48_000, channelCount: 2 }] }],
    ['non-freeze-asset', { segments: [{ id: 'seg-1', asset: ref('upload-1'), startSec: 0, durationSec: 20, sampleRate: 48_000, channelCount: 2 }] }],
    ['wrong-locked-fingerprint', { fingerprints: { ...good, lockedInputs: '0'.repeat(64) } }],
    ['wrong-clips-fingerprint', { fingerprints: { ...good, clips: '0'.repeat(64) } }],
    ['window-without-segment', { windows: [{ id: 'w1', segmentId: 'seg-9', contentOriginFileSec: 0, bodyEndFileSec: 1, tailEndFileSec: 2 }] }],
    ['clip-window-without-window', { clipWindowIds: { [world.clip]: 'w9' } }],
    ['clip-key-of-no-clip-on-track', { clipWindowIds: { 'not-a-clip': 'w1' } }],
  ]

  for (const [name, overrides] of cases) {
    const failure = await code(world.preview([await world.setAction(overrides)]))
    expect(failure, name).toMatch(/validation|not-found/)
    report[name] = failure ?? 'accepted'
  }

  expect(await listLocalTrackFreezes(world.project.id)).toEqual([])
  expect((await world.snapshot()).project.revision).toBe(before)
})

test('commit stores one record, is idempotent by key and by content, and the snapshot shows it with the asset hidden', async () => {
  const world = await setup()
  const action = await world.setAction()
  const { fingerprints } = action
  const planned = await world.preview([action])
  expect(planned.approval?.required).toBe(false)
  expect(await listLocalTrackFreezes(world.project.id)).toEqual([])

  const first = await world.commit([action])
  expect(first.applied).toBe(true)
  const stored = await listLocalTrackFreezes(world.project.id)
  expect(stored).toHaveLength(1)
  expect(stored[0]).toMatchObject({
    version: 1, id: 'freeze-1', trackId: world.idOf('keys'), renderedBpm: 120, renderedWith,
    segments: [{ id: 'seg-1', assetKey: 'freeze-asset-1', startSec: 0, durationSec: 20, sampleRate: 48_000, channelCount: 2 }],
    lockedInputsFingerprint: fingerprints.lockedInputs, clipsFingerprintAtFreeze: fingerprints.clips, vst3: [],
  })

  const again = await world.commit([action])
  expect(again.applied).toBe(false)
  expect(again.revision).toBe(first.revision)

  const view = await world.snapshot()
  expect(view.trackFreezes).toEqual([{
    id: 'freeze-1', trackId: world.idOf('keys'), renderedBpm: 120, renderedWith,
    segments: [{ id: 'seg-1', assetId: 'freeze-asset-1', startSec: 0, durationSec: 20, sampleRate: 48_000, channelCount: 2 }],
    windows: action.windows, clipWindowIds: { [world.clip]: 'w1' }, fingerprints, vst3: [],
  }])

  expect(view.assets.map((asset) => asset.id)).not.toContain('freeze-asset-1')
  expect('trackFreezes' in projectSnapshotSchemaV1.parse(await world.service.snapshot({ projectId: world.project.id }))).toBe(false)
  report['commit'] = 'frozen record, no-op by content'
})

test('a stale expected revision is a revision conflict and rebuilding from a fresh snapshot commits', async () => {
  const world = await setup()
  const stale = (await world.snapshot()).project.revision
  await world.commit([{ kind: 'project.rename', name: 'Renamed' }])

  expect(await code(world.commit([await world.setAction()], stale))).toBe('revision-conflict')
  expect(await listLocalTrackFreezes(world.project.id)).toEqual([])

  const fresh = (await world.snapshot()).project.revision
  expect((await world.commit([await world.setAction()], fresh)).applied).toBe(true)
  report['revision-conflict'] = 'revision-conflict'
})

test('a frozen track keeps obeying the guards for control edits while mixer edits and clip moves pass', async () => {
  const world = await setup()
  await world.commit([await world.setAction()])
  const keys = ref(world.idOf('keys'))

  expect(await code(world.commit([{ kind: 'effect.upsert', target: { kind: 'track', track: keys }, effectKind: 'utility' }]))).toBe('validation')
  report['device-edit-on-frozen-track'] = 'validation'

  expect((await world.commit([{ kind: 'track.mix.set', track: keys, volume: 0.5 }])).applied).toBe(true)
  expect((await world.commit([{ kind: 'clip.move', clip: ref(world.clip), track: keys, startSec: 8 }])).applied).toBe(true)
  report['mixer-and-clip-move-on-frozen-track'] = 'accepted'
})

test('clear removes the record, captures it, and recovery.restore puts it back', async () => {
  const world = await setup()
  await world.commit([await world.setAction()])
  const before = await listLocalTrackFreezes(world.project.id)

  const cleared = await world.commit([{ kind: 'track.freeze.clear', track: ref(world.idOf('keys')) }])
  expect(cleared.applied).toBe(true)
  expect(await listLocalTrackFreezes(world.project.id)).toEqual([])
  expect((await world.snapshot()).trackFreezes).toEqual([])
  expect(cleared.recoveries).toEqual([expect.objectContaining({ actionIndex: 0, kind: 'track.freeze.clear' })])

  const recoveryId = cleared.recoveries[0]?.id ?? ''
  expect((await world.commit([{ kind: 'recovery.restore', recovery: { id: recoveryId } }])).applied).toBe(true)
  expect(await listLocalTrackFreezes(world.project.id)).toEqual(before.map((freeze) => ({ ...freeze, createdAt: expect.any(Number) })))
  expect(await code(world.commit([{ kind: 'recovery.restore', recovery: { id: recoveryId } }]))).toBeDefined()
  report['clear-then-recovery'] = 'restored'

  const noop = await world.commit([{ kind: 'track.freeze.clear', track: ref(world.idOf('empty')) }])
  expect(noop.applied).toBe(false)
  expect(noop.recoveries).toEqual([])
})

test('set over an existing freeze captures the previous one and recovery.restore brings it back', async () => {
  const world = await setup()
  await world.commit([await world.setAction()])

  const second = await world.setAction({
    freezeId: 'freeze-2',
    segments: [{ id: 'seg-2', asset: ref('freeze-asset-2'), startSec: 0, durationSec: 20, sampleRate: 48_000, channelCount: 2 }],
    windows: [{ id: 'w2', segmentId: 'seg-2', contentOriginFileSec: 2, bodyEndFileSec: 6, tailEndFileSec: 9 }],
    clipWindowIds: { [world.clip]: 'w2' },
  })

  const replaced = await world.commit([second])
  expect((await world.snapshot()).trackFreezes.map((freeze) => freeze.id)).toEqual(['freeze-2'])
  expect(replaced.recoveries).toEqual([expect.objectContaining({ kind: 'track.freeze.set' })])

  await world.commit([{ kind: 'recovery.restore', recovery: { id: replaced.recoveries[0]?.id ?? '' } }])
  expect((await world.snapshot()).trackFreezes.map((freeze) => freeze.id)).toEqual(['freeze-1'])
  report['set-then-recovery'] = 'previous restored'

  const again = await world.commit([second])
  await world.commit([{ kind: 'track.freeze.clear', track: ref(world.idOf('keys')) }])
  expect(await code(world.commit([{ kind: 'recovery.restore', recovery: { id: again.recoveries[0]?.id ?? '' } }]))).toBe('validation')
})

test('deleting a frozen track drops its record', async () => {
  const world = await setup()
  await world.commit([await world.setAction()])
  const actions: ControlActionV1[] = [{ kind: 'track.delete', track: ref(world.idOf('keys')) }]
  const approval = await world.service.requestApproval(wire({ version: 'v1', projectId: world.project.id, actions }))
  await world.service.commit(wire({ version: 'v1', projectId: world.project.id, idempotencyKey: 'delete-keys', actions, approvalToken: approval.approvalToken }))
  expect(await listLocalTrackFreezes(world.project.id)).toEqual([])
  expect((await world.snapshot()).trackFreezes).toEqual([])
})
