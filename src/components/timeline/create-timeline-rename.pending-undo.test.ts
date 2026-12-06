import { expect, test } from 'bun:test'
import { createRoot, flush } from 'solid-js'
import { setupPendingEditHistory } from '~/test-support/pending-edit-history'
import { createTimelineRename } from './create-timeline-rename'

test('Undo pressed while a rename is still saving waits for it, then undoes it; Redo restores it', async () => {
  const { project, track, tracks, real, control, history, release } = await setupPendingEditHistory()

  const rename = createRoot(() => createTimelineRename({
    projectId: () => project.id,
    control: () => control,
    userId: () => 'user',
    tracks: () => tracks,
    canEdit: () => true,
    selectedClipIds: () => new Set(),
    selectedTrackId: () => track.id,
    locators: { setRenamingId: () => undefined },
    pushHistory: history.pushHistory,
    trackEdit: history.trackEdit,
    notify: () => undefined,
    refreshLocalTimeline: async () => undefined,
  }))

  const nameOf = async () => (await real.snapshotV2()).tracks.find((candidate) => candidate.id === track.id)?.name
  const saving = rename.finish({ kind: 'track', id: track.id }, 'Fast')
  const undone = history.handleUndo()
  release()

  expect(await saving).toBe(true)
  await undone
  expect(await nameOf()).toBe('Keys')

  await history.handleRedo()
  expect(await nameOf()).toBe('Fast')
})

test('canUndo is available while an edit is saving', async () => {
  const { history } = await setupPendingEditHistory()
  let finish = () => {}
  const edit = history.trackEdit(new Promise<void>((resolve) => { finish = resolve }))

  flush()
  expect(history.canUndo()).toBe(true)
  finish()
  await edit
  flush()
  expect(history.canUndo()).toBe(false)
})

test('a rename that fails to save does not block Undo of the edit before it', async () => {
  const { project, track, tracks, real, history, release } = await setupPendingEditHistory()
  release()
  const failing = { ...real, commitV1: async () => { throw new Error('refused') } }

  const rename = createRoot(() => createTimelineRename({
    projectId: () => project.id,
    control: () => failing,
    userId: () => 'user',
    tracks: () => tracks,
    canEdit: () => true,
    selectedClipIds: () => new Set(),
    selectedTrackId: () => track.id,
    locators: { setRenamingId: () => undefined },
    pushHistory: history.pushHistory,
    trackEdit: history.trackEdit,
    notify: () => undefined,
    refreshLocalTimeline: async () => undefined,
  }))

  const saving = rename.finish({ kind: 'track', id: track.id }, 'Fast')
  const undone = history.handleUndo()

  expect(await saving).toBe(false)
  await undone
  expect(history.canUndo()).toBe(false)
})
