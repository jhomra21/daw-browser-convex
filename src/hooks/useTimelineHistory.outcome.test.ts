// A replay reports what it applied. Nothing applied drops the step from both stacks, some skipped finishes it with a notice,
// and a full replay says nothing.
import 'fake-indexeddb/auto'
import { afterAll, afterEach, expect, mock, test } from 'bun:test'
import { createRoot, flush } from 'solid-js'
import type { Track } from '@daw-browser/timeline-core/types'
import { convexApi, convexClient } from '~/lib/convex'
import * as realExec from '~/lib/undo/exec'
import type { HistoryEntry } from '~/lib/undo/types'
import { unusedHistoryActions } from '~/test-support/unused-history-actions'

type Outcome = { applied: boolean; skipped: string[] }

const noop = () => undefined
const tracks: Track[] = []

const deletion = (projectId: string): HistoryEntry => ({
  type: 'clip-delete',
  projectId,
  basisTempoBpm: 120,
  data: { items: [{ trackRef: 'track-1', clip: { clipRef: 'clip-ref-del', startSec: 4, duration: 2, recoveryId: 'rec-1' } }] },
})

let outcome: Outcome = { applied: true, skipped: [] }
let replays = 0

mock.module('~/lib/undo/exec', () => ({
  ...realExec,
  execUndo: async () => { replays += 1; return outcome },
  execRedo: async () => { replays += 1; return outcome },
}))

const { useTimelineHistory } = await import('~/hooks/useTimelineHistory')

afterAll(() => { mock.module('~/lib/undo/exec', () => realExec) })

let teardown: Array<() => void> = []

afterEach(() => {
  for (const undo of teardown) undo()
  teardown = []
  outcome = { applied: true, skipped: [] }
  replays = 0
})

const setup = () => {
  const projectId = `project-${crypto.randomUUID()}`
  const notices: string[] = []
  const dialogs: Array<[string, string]> = []

  const history = createRoot((dispose) => {
    teardown.push(dispose)

    return useTimelineHistory({
      projectId: () => projectId,
      userId: () => 'user-1',
      bpm: () => 120,
      getTracks: () => tracks,
      convexClient,
      convexApi,
      grantTrackWrite: noop,
      grantClipWrite: noop,
      persistLocalMix: noop,
      notify: (title, message) => { dialogs.push([title, message]) },
      notice: (message) => { notices.push(message) },
      getActions: () => unusedHistoryActions,
    })
  })

  flush()
  history.pushHistory(deletion(projectId))
  flush()

  return { history, notices, dialogs }
}

test('an undo that applied nothing drops the step from both stacks and says so', async () => {
  const { history, notices, dialogs } = setup()
  outcome = { applied: false, skipped: ['clip position'] }
  await history.handleUndo()
  flush()

  expect(replays).toBe(1)
  expect(notices).toEqual(['Nothing of yours left to undo: someone else changed everything in this step.'])
  expect(dialogs).toEqual([])
  expect(history.canUndo()).toBe(false)
  expect(history.canRedo()).toBe(false)
})

test('a redo that applied nothing drops the step from both stacks and says so', async () => {
  const { history, notices, dialogs } = setup()
  await history.handleUndo()
  flush()
  expect(history.canRedo()).toBe(true)

  outcome = { applied: false, skipped: ['clip position'] }
  await history.handleRedo()
  flush()

  expect(notices).toEqual(['Nothing of yours left to redo: someone else changed everything in this step.'])
  expect(dialogs).toEqual([])
  expect(history.canUndo()).toBe(false)
  expect(history.canRedo()).toBe(false)
})

test('an undo that skipped some properties moves the step to redo and lists them', async () => {
  const { history, notices, dialogs } = setup()
  outcome = { applied: true, skipped: ['clip position', 'fade in'] }
  await history.handleUndo()
  flush()

  expect(notices).toEqual(['Undone. Left as is because someone else changed it: clip position, fade in.'])
  expect(dialogs).toEqual([])
  expect(history.canUndo()).toBe(false)
  expect(history.canRedo()).toBe(true)
})

test('a redo that skipped some properties moves the step back to undo and lists them', async () => {
  const { history, notices } = setup()
  await history.handleUndo()
  flush()

  outcome = { applied: true, skipped: ['clip position'] }
  await history.handleRedo()
  flush()

  expect(notices).toEqual(['Redone. Left as is because someone else changed it: clip position.'])
  expect(history.canUndo()).toBe(true)
  expect(history.canRedo()).toBe(false)
})

test('a fully applied replay says nothing', async () => {
  const { history, notices, dialogs } = setup()
  await history.handleUndo()
  flush()
  await history.handleRedo()
  flush()

  expect(notices).toEqual([])
  expect(dialogs).toEqual([])
  expect(history.canUndo()).toBe(true)
  expect(history.canRedo()).toBe(false)
})
