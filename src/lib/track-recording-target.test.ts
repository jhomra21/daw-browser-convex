import { createRoot, flush } from 'solid-js'
import { expect, test } from 'bun:test'
import type { HistoryEntry } from '~/lib/undo/types'
import { createRecordingTargetLock, RECORDING_TARGET_TEMPO_LOCKED_REASON } from './track-recording-target'

const tempoEntry: HistoryEntry = { type: 'tempo-change', projectId: 'project:tempo', data: { fromBpm: 120, toBpm: 90 } }

test('a take holds the tempo: undo and redo of a tempo change wait until it is saved', () => {
  const lock = createRoot(() => createRecordingTargetLock(() => []))

  expect(lock.refuseHistory(tempoEntry, 'undo')).toBeUndefined()
  lock.start('track-1')
  flush()
  expect(lock.refuseHistory(tempoEntry, 'undo')).toBe(RECORDING_TARGET_TEMPO_LOCKED_REASON)
  expect(lock.refuseHistory(tempoEntry, 'redo')).toBe(RECORDING_TARGET_TEMPO_LOCKED_REASON)
  expect(lock.holdsTempo()).toBe(true)
  lock.release()
  flush()
  expect(lock.refuseHistory(tempoEntry, 'undo')).toBeUndefined()
  expect(lock.holdsTempo()).toBe(false)
})
