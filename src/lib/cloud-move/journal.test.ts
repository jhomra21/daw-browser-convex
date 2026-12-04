import { expect, test } from 'bun:test'
import {
  beginCloudMove,
  cloudMoveCursorRow,
  cloudMoveDoneRow,
  cloudMoveStateRow,
  isCloudMoveSyncStateKey,
  readCloudMoveCursors,
  readCloudMoveDone,
  readCloudMoveState,
} from './journal'

test('a resumed journal keeps its cloud id and phase', () => {
  const first = beginCloudMove([], { name: 'Song', now: 10, createCloudId: () => 'cloud-a' })
  const stored = [cloudMoveStateRow({ ...first, phase: 4 }, 11)]
  const resumed = beginCloudMove(stored, { name: 'Song', now: 20, createCloudId: () => 'cloud-b' })

  expect(first.cloudProjectId).toBe('cloud-a')
  expect(resumed).toEqual({ cloudProjectId: 'cloud-a', phase: 4, startedAt: 10, name: 'Song' })
  expect(readCloudMoveState(stored)).toEqual(resumed)
})

test('cursors are kept per phase', () => {
  const rows = [cloudMoveCursorRow(3, 7, 1), cloudMoveCursorRow(4, 2, 1)]

  expect(readCloudMoveCursors(rows)).toEqual(new Map([[3, 7], [4, 2]]))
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
