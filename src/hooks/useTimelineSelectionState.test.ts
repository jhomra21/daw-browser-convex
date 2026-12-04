import { describe, expect, test } from 'bun:test'
import { createRoot, createSignal, flush } from 'solid-js'
import { isServer } from '@solidjs/web'
import type { Track } from '@daw-browser/timeline-core/types'
import { useTimelineSelectionState } from './useTimelineSelectionState'

const audioTrack = (id: string): Track => ({ id, name: id, volume: 1, clips: [] })

describe('insert marker state', () => {
  test.skipIf(isServer)('starts at the beginning of the arrangement on no track', () => {
    createRoot((dispose) => {
      const selection = useTimelineSelectionState({ projectId: () => 'project-a', tracks: () => [audioTrack('a')] })
      flush()
      expect(selection.insertMarker()).toEqual({ sec: 0, trackIds: [] })
      dispose()
    })
  })

  test.skipIf(isServer)('holds the marker a click sets', () => {
    createRoot((dispose) => {
      const selection = useTimelineSelectionState({ projectId: () => 'project-a', tracks: () => [audioTrack('a')] })
      flush()
      selection.setInsertMarker({ sec: 4, trackIds: ['a'] })
      flush()
      expect(selection.insertMarker()).toEqual({ sec: 4, trackIds: ['a'] })
      dispose()
    })
  })

  test.skipIf(isServer)('resets the marker when the project switches', () => {
    createRoot((dispose) => {
      const [projectId, setProjectId] = createSignal('project-a')
      const selection = useTimelineSelectionState({ projectId, tracks: () => [audioTrack('a')] })
      flush()
      selection.setInsertMarker({ sec: 4, trackIds: ['a'] })
      flush()
      setProjectId('project-b')
      flush()
      expect(selection.insertMarker()).toEqual({ sec: 0, trackIds: [] })
      dispose()
    })
  })
})
