import { expect, test } from 'bun:test'
import type { LocalProjectAssetRow, LocalProjectEntityRow } from '~/lib/local-project-db'
import { summarizeCloudMove } from './summary'
import { cloudMoveAvailability } from './view'

const entity = (kind: string, id: string, value: Record<string, string | number | boolean>): LocalProjectEntityRow => ({ kind, id, value, updatedAt: 1 })

const asset = (id: string, extra: Partial<LocalProjectAssetRow> = {}): LocalProjectAssetRow => ({
  id, name: `${id}.wav`, mimeType: 'audio/wav', sizeBytes: 1000, storagePath: `assets/${id}`, createdAt: 1, updatedAt: 1, ...extra,
})

const rows = {
  entities: [
    entity('track', 'track:1', { id: 'track:1', name: 'Vocals', index: 0, kind: 'audio', channelRole: 'track', volume: 1, muted: false, soloed: false }),
    entity('clip', 'clip:1', { id: 'clip:1', trackId: 'track:1', name: 'Take 1', sourceAssetId: 'asset:ok' }),
    entity('clip', 'clip:2', { id: 'clip:2', trackId: 'track:1', name: 'Take 2', sourceAssetId: 'asset:gone' }),
  ],
  assets: [asset('asset:ok', { sizeBytes: 2_000_000 }), asset('asset:gone', { missing: true, sizeBytes: 9_000_000 }), asset('asset:freeze', { sourceKind: 'freeze', sizeBytes: 500_000 })],
  projectState: [],
}

test('the summary lists blockers by clip and track name and counts only the files that will be uploaded', () => {
  const summary = summarizeCloudMove(rows)

  expect(summary.blockers).toEqual([
    { reason: 'missing-audio', clipId: 'clip:2', clipName: 'Take 2', trackId: 'track:1', trackName: 'Vocals' },
  ])
  expect(summary.uploadBytes).toBe(2_500_000)
  expect(summary.assetCount).toBe(2)
})

test('Move is disabled signed out, with the sign-in copy', () => {
  expect(cloudMoveAvailability({ signedIn: false, blockers: [] })).toEqual({
    enabled: false,
    reason: 'Sign in to move this project to the cloud',
  })
})

test('Move is disabled while any blocker is listed, and enabled otherwise', () => {
  const { blockers } = summarizeCloudMove(rows)

  expect(cloudMoveAvailability({ signedIn: true, blockers }).enabled).toBe(false)
  expect(cloudMoveAvailability({ signedIn: true, blockers: [] })).toEqual({ enabled: true })
})
