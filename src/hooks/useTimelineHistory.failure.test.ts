// A cloud undo or redo whose replay is rejected by the server must tell the user once and leave the entry where it was,
// so the same Undo or Redo can be pressed again.
import 'fake-indexeddb/auto'
import { afterEach, expect, test } from 'bun:test'
import { getFunctionName } from 'convex/server'
import { ConvexError } from 'convex/values'
import { createRoot, flush } from 'solid-js'
import { LOCKED_INPUTS_CHANGED_MESSAGE } from '@daw-browser/control-core'
import type { Track } from '@daw-browser/timeline-core/types'
import { useTimelineHistory, type TimelineHistoryActions } from '~/hooks/useTimelineHistory'
import { convexApi, convexClient } from '~/lib/convex'
import type { HistoryEntry } from '~/lib/undo/types'
import { unusedHistoryActions } from '~/test-support/unused-history-actions'

const projectId = 'project-cloud-failure'
const noop = () => undefined

const tracks: Track[] = [{
  id: 'track-1', historyRef: 'track-1', name: 'Keys', volume: 1, kind: 'instrument', channelRole: 'track', sends: [], clips: [],
}]

const deletion: HistoryEntry = {
  type: 'clip-delete',
  projectId,
  basisTempoBpm: 120,
  data: { items: [{ trackRef: 'track-1', clip: { clipRef: 'clip-ref-del', startSec: 4, duration: 2, recoveryId: 'rec-1', midi: { wave: 'sine', notes: [] } } }] },
}

let teardown: Array<() => void> = []

afterEach(() => {
  for (const undo of teardown.reverse()) undo()
  teardown = []
})

type Setup = { getActions?: () => TimelineHistoryActions }

// `reject` makes the server refuse every restore and removal; flipping it off lets the same replay succeed.
const cloud = (setup: Setup = {}) => {
  const calls: string[] = []
  const server = { reject: true, calls }
  const originalMutation = convexClient.mutation

  Reflect.set(convexClient, 'mutation', async (reference: Parameters<typeof getFunctionName>[0]) => {
    const name = getFunctionName(reference)
    server.calls.push(name)

    if (name === 'clips:restoreDeleted') return server.reject ? { status: 'rejected' } : { status: 'applied', clipId: 'restored-1' }

    if (name === 'clips:removeMany') {
      if (server.reject) throw new Error('Server refused the removal.')

      return { removedClipIds: ['restored-1'], recoveries: [{ sourceClipId: 'restored-1', recoveryId: 'rec-2' }] }
    }

    return { status: 'applied' }
  })

  teardown.push(() => { Reflect.set(convexClient, 'mutation', originalMutation) })

  const notices: Array<[string, string]> = []

  const history = createRoot(() => useTimelineHistory({
    projectId: () => projectId,
    userId: () => 'user-1',
    bpm: () => 120,
    getTracks: () => tracks,
    convexClient,
    convexApi,
    grantTrackWrite: noop,
    grantClipWrite: noop,
    persistLocalMix: noop,
    notify: (title, message) => { notices.push([title, message]) },
    getActions: setup.getActions ?? (() => ({ ...unusedHistoryActions, insertLocalClip: noop, removeLocalClips: noop, rescheduleChangedClips: noop })),
  }))

  flush()
  history.pushHistory(deletion)
  flush()

  return { server, notices, history }
}

test('a rejected cloud undo tells the user once and keeps the entry on the undo stack', async () => {
  const { server, notices, history } = cloud()
  await history.handleUndo()
  flush()

  expect(notices).toHaveLength(1)
  expect(notices[0]).toEqual(['Undo failed', 'Undo could not be completed.'])
  expect(history.canUndo()).toBe(true)
  expect(history.canRedo()).toBe(false)

  server.reject = false
  await history.handleUndo()
  flush()

  expect(notices).toHaveLength(1)
  expect(server.calls.filter((name) => name === 'clips:restoreDeleted')).toHaveLength(2)
  expect(history.canUndo()).toBe(false)
  expect(history.canRedo()).toBe(true)
})

test('a rejected cloud redo tells the user once and keeps the entry on the redo stack', async () => {
  const { server, notices, history } = cloud()
  server.reject = false
  await history.handleUndo()
  flush()
  server.reject = true
  await history.handleRedo()
  flush()

  expect(notices).toHaveLength(1)
  expect(notices[0]).toEqual(['Redo failed', 'Redo could not be completed.'])
  expect(history.canUndo()).toBe(false)
  expect(history.canRedo()).toBe(true)

  server.reject = false
  await history.handleRedo()
  flush()

  expect(notices).toHaveLength(1)
  expect(history.canUndo()).toBe(true)
  expect(history.canRedo()).toBe(false)
})

test('an undo that fails before the replay starts tells the user once and keeps the entry undoable', async () => {
  let ready = false

  const { server, notices, history } = cloud({
    getActions: () => {
      if (!ready) throw new Error('Timeline history actions are not initialized.')

      return { ...unusedHistoryActions, insertLocalClip: noop, removeLocalClips: noop, rescheduleChangedClips: noop }
    },
  })

  await history.handleUndo()
  flush()

  expect(notices).toEqual([['Undo failed', 'Undo could not be completed.']])
  expect(history.canUndo()).toBe(true)
  expect(history.canRedo()).toBe(false)

  ready = true
  server.reject = false
  await history.handleUndo()
  flush()

  expect(notices).toHaveLength(1)
  expect(history.canUndo()).toBe(false)
  expect(history.canRedo()).toBe(true)
})

const controlError = (code: string, message: string) => new ConvexError({ version: 'v1', code, message })

const reasons: Array<[string, unknown, string, string]> = [
  ['revision conflict', controlError('revision-conflict', 'Project revision does not match the expected revision.'), "The project changed after this step, so it can't be undone.", "The project changed after this step, so it can't be redone."],
  ['validation (drifted recovery)', controlError('validation', 'Recovery state has drifted.'), "The project changed after this step, so it can't be undone.", "The project changed after this step, so it can't be redone."],
  ['approval required', controlError('approval-required', 'Approval is required.'), "The project changed after this step, so it can't be undone.", "The project changed after this step, so it can't be redone."],
  ['locked inputs changed', new Error(LOCKED_INPUTS_CHANGED_MESSAGE), "The project changed after this step, so it can't be undone.", "The project changed after this step, so it can't be redone."],
  ['redo that changes nothing', new Error('Range deletion redo did not change the project.'), "The project changed after this step, so it can't be undone.", "The project changed after this step, so it can't be redone."],
  ['control not-found', controlError('not-found', 'Recovery is unavailable.'), 'Something this step needs was deleted.', 'Something this step needs was deleted.'],
  ['missing track', new Error('Track not found for range deletion history'), 'Something this step needs was deleted.', 'Something this step needs was deleted.'],
  ['forbidden', controlError('forbidden', 'Viewers cannot execute control actions.'), 'You no longer have permission to edit this project.', 'You no longer have permission to edit this project.'],
  ['authorization', controlError('authorization', 'Authentication is required.'), 'You no longer have permission to edit this project.', 'You no longer have permission to edit this project.'],
  ['network failure', new TypeError('Failed to fetch'), "Couldn't reach the server. Check your connection and try again.", "Couldn't reach the server. Check your connection and try again."],
  ['conflict inside a compensation aggregate', new AggregateError([controlError('revision-conflict', 'x'), new Error('private compensation text')], 'Section history replay failed and compensation was incomplete.'), "The project changed after this step, so it can't be undone.", "The project changed after this step, so it can't be redone."],
]

for (const [label, error, undoText, redoText] of reasons) {
  test(`a ${label} gives a plain reason for undo and redo`, async () => {
    const failing: { error?: unknown } = {}
    const actions = () => {
      if (failing.error !== undefined) throw failing.error

      return { ...unusedHistoryActions, insertLocalClip: noop, removeLocalClips: noop, rescheduleChangedClips: noop }
    }
    const { server, notices, history } = cloud({ getActions: actions })
    server.reject = false

    failing.error = error
    await history.handleUndo()
    flush()
    expect(notices).toEqual([['Undo failed', undoText]])

    failing.error = undefined
    await history.handleUndo()
    flush()
    failing.error = error
    await history.handleRedo()
    flush()
    expect(notices[1]).toEqual(['Redo failed', redoText])
  })
}

test('an unknown error with private text and a stack still gives only the generic sentence', async () => {
  const error = new Error('private adapter details at /Users/secret/adapter.ts')
  error.stack = 'Error: private adapter details\n    at secretFrame (/Users/secret/adapter.ts:1:1)'

  const { notices, history } = cloud({
    getActions: () => { throw error },
  })

  await history.handleUndo()
  flush()

  expect(notices).toEqual([['Undo failed', 'Undo could not be completed.']])
})
