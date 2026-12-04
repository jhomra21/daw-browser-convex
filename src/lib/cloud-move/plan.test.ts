import { expect, test } from 'bun:test'
import type { LocalProjectAssetRow, LocalProjectEntityRow } from '~/lib/local-project-db'
import { planCloudMove, preflightCloudMove, type CloudMoveRows } from './plan'

const entity = (kind: string, id: string, value: Record<string, unknown>): LocalProjectEntityRow => ({
  kind,
  id,
  value: JSON.parse(JSON.stringify(value)),
  updatedAt: 1,
})

const track = (id: string, index: number, extra: Record<string, unknown> = {}) => entity('track', id, {
  id, index, name: `Name ${id}`, volume: 0.8, muted: false, soloed: false, kind: 'audio', channelRole: 'track', sends: [], ...extra,
})

const clip = (id: string, trackId: string, extra: Record<string, unknown> = {}) => entity('clip', id, {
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
  projectState: [{ key: 'midi-mappings', value: [{ id: 'm1' }], updatedAt: 1 }],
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
  expect(steps.map((step) => step.phase)).toEqual([...steps.map((step) => step.phase)].sort((a, b) => a - b))
  expect(steps[0]?.phase).toBe(0)
  expect(steps.at(-1)?.phase).toBe(10)
})

test('operation ids are deterministic and follow the move convention', () => {
  const first = plan()
  const second = plan({ ...rows(), entities: [...rows().entities].reverse() })

  expect(second).toEqual(first)
  expect(first.find((step) => step.kind === 'clip.create')?.operationId).toBe('move:cloud1:clip:1')
  expect(first.find((step) => step.kind === 'freeze.set')?.operationId).toBe('move:cloud1:freeze:track:child')
  expect(new Set(first.map((step) => step.operationId)).size).toBe(first.length)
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

test('preflight lists missing assets without blocking', () => {
  const result = preflightCloudMove(rows({ assets: [asset('asset:1', { missing: true })] }))

  expect(result.blockers).toEqual([])
  expect(result.missingAssets).toEqual([{ id: 'asset:1', name: 'asset:1.wav' }])
})

test('missing assets are not uploaded', () => {
  const steps = plan(rows({ assets: [asset('asset:1', { missing: true })] }))

  expect(steps.some((step) => step.kind === 'asset.upload')).toBe(false)
})
