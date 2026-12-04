import { expect, test } from 'bun:test'
import {
  beginCloudMove,
  cloudMoveDoneRow,
  cloudMoveMapRow,
  cloudMoveStateRow,
  isCloudMoveSyncStateKey,
  readCloudMoveDone,
  readCloudMoveMap,
  readCloudMoveState,
  unfinishedCloudMoveKeys,
} from './journal'
import { isProjectManifestSyncStateKey } from '~/lib/project-manifest'

test('a resumed journal keeps its cloud id and phase', () => {
  const first = beginCloudMove([], { name: 'Song', now: 10, createCloudId: () => 'cloud-a' })
  const stored = [cloudMoveStateRow({ ...first, phase: 4 }, 11)]
  const resumed = beginCloudMove(stored, { name: 'Song', now: 20, createCloudId: () => 'cloud-b' })

  expect(first.cloudProjectId).toBe('cloud-a')
  expect(resumed).toEqual({ cloudProjectId: 'cloud-a', phase: 4, startedAt: 10, name: 'Song' })
  expect(readCloudMoveState(stored)).toEqual(resumed)
})

test('track and clip maps are read per kind and never reach a backup manifest', () => {
  const rows = [
    cloudMoveMapRow('track', { localId: 'track:1', cloudId: 'ct1' }, 1),
    cloudMoveMapRow('clip', { localId: 'clip:1', cloudId: 'cc1' }, 1),
    cloudMoveMapRow('clip', { localId: 'clip:2', cloudId: 'cc2' }, 1),
  ]

  expect(readCloudMoveMap(rows, 'track')).toEqual(new Map([['track:1', 'ct1']]))
  expect(readCloudMoveMap(rows, 'clip')).toEqual(new Map([['clip:1', 'cc1'], ['clip:2', 'cc2']]))
  expect(rows.some((row) => isProjectManifestSyncStateKey(row.key))).toBe(false)
})

test('an unfinished move is the state and the maps; the done marker is kept', () => {
  const rows = [
    cloudMoveStateRow({ cloudProjectId: 'c', phase: 2, startedAt: 1, name: 'n' }, 1),
    cloudMoveMapRow('track', { localId: 'track:1', cloudId: 'ct1' }, 1),
    cloudMoveDoneRow({ cloudProjectId: 'c', movedAt: 2 }, 2),
    { key: 'cloud-id:asset:asset:1', value: 'k', updatedAt: 1 },
  ]

  expect(unfinishedCloudMoveKeys(rows)).toEqual(['cloud-move:state', 'cloud-move:map:track:track:1'])
})

test('done marker round-trips', () => {
  const rows = [cloudMoveDoneRow({ cloudProjectId: 'cloud-a', movedAt: 5 }, 5)]

  expect(readCloudMoveDone(rows)).toEqual({ cloudProjectId: 'cloud-a', movedAt: 5 })
  expect(readCloudMoveDone([])).toBeUndefined()
})

test('journal keys share the cloud-move prefix', () => {
  expect(cloudMoveStateRow({ cloudProjectId: 'c', phase: 0, startedAt: 1, name: 'n' }, 1).key).toBe('cloud-move:state')
  expect(isCloudMoveSyncStateKey('cloud-move:done')).toBe(true)
  expect(isCloudMoveSyncStateKey('cloud-id:track:x')).toBe(false)
})
