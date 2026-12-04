import { expect, test } from 'bun:test'
import { createComponent, createSignal, flush } from 'solid-js'
import { QueryClient, QueryClientProvider } from '@tanstack/solid-query'
import { createFlushedRoot, mountElement } from '~/test-support/create-flushed-root'
import type { TimelineClipRow, TimelineTrackRow } from '~/lib/timeline-repository/types'
import { useProjectedTimelineModel } from './useProjectedTimelineModel'

const trackRow: TimelineTrackRow = {
  id: 'track:1', historyRef: 'track:1', name: 'Track', index: 0, volume: 1, muted: false, soloed: false,
  kind: 'audio', channelRole: 'track', sends: [], createdAt: 1, updatedAt: 1,
}

const clipRow: TimelineClipRow = {
  id: 'clip:1', trackId: 'track:1', historyRef: 'clip:1', name: 'Clip', startSec: 0, duration: 1, color: 'clip-1', createdAt: 1, updatedAt: 1,
}

// A local project never asks the cloud who owns its rows; the hook only needs a query client in scope.
const setup = () => {
  const [readOnly, setReadOnly] = createSignal(false)
  let model: ReturnType<typeof useProjectedTimelineModel> | undefined

  createFlushedRoot(() => mountElement(() => createComponent(QueryClientProvider, {
    client: new QueryClient(),
    get children() {
      model = useProjectedTimelineModel({
        projectId: () => 'project:local-1',
        userId: () => 'user',
        fullViewData: () => undefined,
        localSnapshot: () => ({ projectId: 'project:local-1', tracks: [trackRow], clips: [clipRow] }),
        pendingTrackEntriesById: () => new Map(),
        pendingClipCreatesById: () => new Map(),
        removedTrackIds: () => new Set(),
        removedClipIds: () => new Set(),
        readOnly,
      })

      return undefined
    },
  })))

  if (!model) throw new Error('The projected timeline model was not created.')

  return { model, setReadOnly }
}

test('a local project is writable by default and refuses every track and clip write while read-only', () => {
  const { model, setReadOnly } = setup()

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
