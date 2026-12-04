import { expect, test } from 'bun:test'
import { createSignal, flush } from 'solid-js'
import { createFlushedRoot } from '~/test-support/create-flushed-root'
import { useProjectedTimelineModel } from './useProjectedTimelineModel'

const setup = (readOnly: () => boolean) => createFlushedRoot(() => useProjectedTimelineModel({
  projectId: () => 'project:local-1',
  userId: () => 'user',
  fullViewData: () => undefined,
  localSnapshot: () => ({ tracks: [{ id: 'track:1' }], clips: [{ id: 'clip:1' }] }),
  pendingTrackEntriesById: () => new Map(),
  pendingClipCreatesById: () => new Map(),
  removedTrackIds: () => new Set(),
  removedClipIds: () => new Set(),
  readOnly,
}))

test('a local project is writable by default and refuses every track and clip write while read-only', () => {
  const [readOnly, setReadOnly] = createSignal(false)
  const model = setup(readOnly)

  expect(model.canWriteTrack('track:1')).toBe(true)
  expect(model.canWriteClip('clip:1')).toBe(true)

  setReadOnly(true)
  flush()

  expect(model.canWriteTrack('track:1')).toBe(false)
  expect(model.canWriteClip('clip:1')).toBe(false)
  expect(model.writableTrackIds().size).toBe(0)

  setReadOnly(false)
  flush()

  expect(model.canWriteTrack('track:1')).toBe(true)
})
