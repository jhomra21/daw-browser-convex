import { expect, test } from 'bun:test'
import type { JsonObject } from '@daw-browser/shared'
import type { LocalProjectAssetRow, LocalProjectEntityRow } from '~/lib/local-project-db'
import { planCloudMove, preflightCloudMove, type CloudMoveRows } from './plan'

const entity = (kind: string, id: string, value: JsonObject): LocalProjectEntityRow => ({
  kind,
  id,
  value,
  updatedAt: 1,
})

const track = (id: string, index: number, extra: JsonObject = {}) => entity('track', id, {
  id, index, name: `Name ${id}`, volume: 0.8, muted: false, soloed: false, kind: 'audio', channelRole: 'track', sends: [], ...extra,
})

const operationKeyPattern = /^[A-Za-z0-9._~-]{8,128}$/

const clip = (id: string, trackId: string, extra: JsonObject = {}) => entity('clip', id, {
  id, trackId, startSec: 0, duration: 1, name: id, ...extra,
})

const asset = (id: string, extra: Partial<LocalProjectAssetRow> = {}): LocalProjectAssetRow => ({
  id, name: `${id}.wav`, mimeType: 'audio/wav', sizeBytes: 4, storagePath: `assets/${id}`, createdAt: 1, updatedAt: 1, ...extra,
})

const rows = (overrides: Partial<CloudMoveRows> = {}): CloudMoveRows => ({
  entities: [
    clip('clip:1', 'track:child', { sourceAssetId: 'asset:1' }),
    track('track:child', 1, { groupId: 'track:group' }),
    track('track:group', 0),
    entity('effect', 'track:child:effect:fx1', { id: 'track:child:effect:fx1', targetId: 'track:child', effect: 'reverb', instanceId: 'fx1', params: {}, index: 0 }),
    entity('automation-envelope', 'auto1', { targetKey: 'auto1', parameterId: 'p', points: [] }),
    entity('sidechain-route', 'track:child:sidechain:fx1', { sourceTrackId: 'track:group', targetTrackId: 'track:child', effectInstanceId: 'fx1' }),
    entity('track-freeze', 'track:child', { trackId: 'track:child' }),
  ],
  assets: [asset('asset:1'), asset('asset:freeze', { sourceKind: 'freeze' })],
  projectState: [{ key: 'midi-mappings', value: [{ id: 'm1' }, { id: 'm2' }], updatedAt: 1 }],
  ...overrides,
})

const plan = (r = rows()) => planCloudMove({ cloudProjectId: 'cloud1', rows: r })

test('orders groups before children, assets before clips, freeze last', () => {
  const steps = plan()
  const at = (kind: string, localId?: string) => steps.findIndex((step) => step.kind === kind && step.localId === localId)

  expect(at('track.create', 'track:group')).toBeLessThan(at('track.create', 'track:child'))
  expect(at('asset.upload', 'asset:1')).toBeLessThan(at('clip.create', 'clip:1'))
  expect(steps.at(-2)?.kind).toBe('freeze.set')
  expect(steps.at(-1)?.kind).toBe('verify')
  expect(steps.map((step) => step.phase)).toEqual(steps.map((step) => step.phase).sort((a, b) => a - b))
  expect(steps[0]?.phase).toBe(0)
  expect(steps.at(-1)?.phase).toBe(10)
})

test('operation keys are deterministic, unique and accepted by the upload and control writers', () => {
  const first = plan()
  const second = plan({ ...rows(), entities: [...rows().entities].reverse() })

  expect(second).toEqual(first)
  expect(first.every((step) => operationKeyPattern.test(step.operationId))).toBe(true)
  expect(new Set(first.map((step) => step.operationId)).size).toBe(first.length)
  expect(plan().map((step) => step.operationId)).toEqual(first.map((step) => step.operationId))
  expect(planCloudMove({ cloudProjectId: 'cloud2', rows: rows() }).some((step) => first.some((other) => other.operationId === step.operationId))).toBe(false)
})

test('operation keys stay valid for long project and row ids', () => {
  const longId = `clip:${'x'.repeat(400)}`
  const steps = planCloudMove({ cloudProjectId: 'p'.repeat(300), rows: rows({ entities: [clip(longId, 'track:child'), track('track:child', 1)] }) })

  expect(steps.every((step) => operationKeyPattern.test(step.operationId))).toBe(true)
  expect(new Set(steps.map((step) => step.operationId)).size).toBe(steps.length)
})

test('track steps carry the full track row the executor writes', () => {
  const full = track('track:full', 0, {
    kind: 'instrument', channelRole: 'return', color: 'track-3', collapsed: true, volume: 0.5, muted: true, soloed: true,
    outputTargetId: 'track:group', groupId: 'track:group', sends: [{ targetId: 'track:child', amount: 0.25, tap: 'pre-fader' }],
  })

  const created = planCloudMove({ cloudProjectId: 'cloud1', rows: rows({ entities: [full, track('track:group', 1), track('track:child', 2)] }) })
    .find((step) => step.kind === 'track.create' && step.localId === 'track:full')

  expect(created?.track).toEqual({
    id: 'track:full', name: 'Name track:full', index: 0, kind: 'instrument', channelRole: 'return', color: 'track-3', collapsed: true,
    volume: 0.5, muted: true, soloed: true, groupId: 'track:group', outputTargetId: 'track:group',
    sends: [{ targetId: 'track:child', amount: 0.25, tap: 'pre-fader' }],
  })
})

test('the master chain and master volume have their own steps, not a track restore', () => {
  const steps = plan(rows({ entities: [...rows().entities, entity('effect', 'master:effect:fx2', { id: 'master:effect:fx2', targetId: 'master', effect: 'master-reverb', instanceId: 'fx2', params: {}, index: 0 })] }))

  expect(steps.filter((step) => step.kind === 'master.effects').map((step) => step.phase)).toEqual([5])
  expect(steps.filter((step) => step.kind === 'master.volume').map((step) => step.phase)).toEqual([1])
  expect(steps.some((step) => step.kind === 'effects.restoreChain' && step.localId === 'master')).toBe(false)
  expect(plan().some((step) => step.kind === 'master.effects')).toBe(false)
})

test('an instrument track is restored even when it has no effect rows of its own', () => {
  const steps = plan(rows({ entities: [track('track:keys', 0, { kind: 'instrument' }), track('track:plain', 1)] }))

  expect(steps.filter((step) => step.kind === 'effects.restoreChain').map((step) => step.localId)).toEqual(['track:keys'])
})

test('one layout step sets order, groups and outputs after every track exists, and each midi mapping has a step', () => {
  const steps = plan()
  const layout = steps.findIndex((step) => step.kind === 'track.layout')

  expect(layout).toBeGreaterThan(steps.map((step) => step.kind).lastIndexOf('track.create'))
  expect(layout).toBeLessThan(steps.findIndex((step) => step.kind === 'clip.create'))
  expect(steps.filter((step) => step.kind === 'midi.mapping').map((step) => step.localId)).toEqual(['m1', 'm2'])
})

test('freeze assets are uploaded in the freeze phase, not with samples', () => {
  const steps = plan()

  expect(steps.find((step) => step.localId === 'asset:freeze')?.phase).toBe(9)
  expect(steps.find((step) => step.localId === 'asset:1')?.phase).toBe(2)
})

test('preflight blocks tracks with a VST3 insert and lists their names', () => {
  const vst3 = entity('external-plugin', 'plugin1', { instanceId: 'plugin1', targetId: 'track:child' })
  const result = preflightCloudMove({ ...rows(), entities: [...rows().entities, vst3] })

  expect(result.blockers).toEqual([{ reason: 'vst3', trackId: 'track:child', trackName: 'Name track:child' }])
})

test('preflight blocks clips whose audio file is missing and names the clip and track', () => {
  const result = preflightCloudMove(rows({ assets: [asset('asset:1', { missing: true })] }))

  expect(result.blockers).toEqual([{ reason: 'missing-audio', clipId: 'clip:1', clipName: 'clip:1', trackId: 'track:child', trackName: 'Name track:child' }])
})

test('preflight blocks a clip whose asset row is gone, and lists these blockers after the VST3 ones', () => {
  const vst3 = entity('external-plugin', 'plugin1', { instanceId: 'plugin1', targetId: 'track:group' })
  const result = preflightCloudMove({ ...rows({ assets: [] }), entities: [...rows().entities, vst3] })

  expect(result.blockers.map((blocker) => blocker.reason)).toEqual(['vst3', 'missing-audio'])
})

test('preflight lets a MIDI clip and an unused missing asset through', () => {
  const result = preflightCloudMove(rows({
    entities: [clip('clip:midi', 'track:child', { midi: { wave: 'sine', notes: [] } }), track('track:child', 0)],
    assets: [asset('asset:orphan', { missing: true })],
  }))

  expect(result.blockers).toEqual([])
})

test('missing assets are not uploaded', () => {
  const steps = plan(rows({ assets: [asset('asset:1', { missing: true })] }))

  expect(steps.some((step) => step.kind === 'asset.upload')).toBe(false)
})

test('each locator has a step in the MIDI mapping phase, in ID order', () => {
  const steps = plan(rows({ entities: [...rows().entities, entity('locator', 'loc-b', { id: 'loc-b', timeSec: 8 }), entity('locator', 'loc-a', { id: 'loc-a', timeSec: 2, name: 'Intro' })] }))

  expect(steps.filter((step) => step.kind === 'locator.add').map((step) => [step.localId, step.phase])).toEqual([['loc-a', 8], ['loc-b', 8]])
  expect(plan().some((step) => step.kind === 'locator.add')).toBe(false)
})
