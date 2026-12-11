import 'fake-indexeddb/auto'
import { expect, test } from 'bun:test'
import { createSignal } from 'solid-js'
import { TRACK_COLOR_PALETTE } from '@daw-browser/shared'
import { createTimelineTrackIndex } from '@daw-browser/timeline-core/track-index'

import { createLocalProject } from '~/lib/local-project-db'
import type { RuntimeTrack } from '~/lib/timeline-runtime-types'
import { createFlushedRoot as createRoot } from '~/test-support/create-flushed-root'
import { useTimelineActions } from './useTimelineActions'
import { useTimelineSelectionState } from './useTimelineSelectionState'

const createdTracks = (projectId: string, defaultTrackColor?: string) => createRoot(async (dispose) => {
  const tracks: RuntimeTrack[] = []
  const [id] = createSignal(projectId)
  const selection = useTimelineSelectionState({ projectId: id, tracks: () => tracks })

  const actions = useTimelineActions({
    tracks: () => tracks,
    room: { projectId: id, setProjectId: () => undefined, userId: () => 'user' },
    creation: {
      selection,
      insertLocalTrack: (track, index) => { tracks.splice(index, 0, { ...track, clips: [] }) },
      removeLocalTrack: () => undefined,
      replaceLocalClip: () => undefined,
      updateLocalTrack: () => undefined,
      removeCloudTrack: async () => undefined,
      grantTrackWrite: () => undefined,
      pushHistory: () => undefined,
    },
    defaultColors: { track: () => defaultTrackColor, group: () => undefined },
    automationEnvelopes: () => [],
    sidechainRoutes: () => [],
    applyAutomationEnvelope: () => undefined,
    navigation: {
      trackLookup: () => createTimelineTrackIndex(tracks),
      selection,
      isPlaying: () => false,
      setPlayhead: () => undefined,
      openClipDetailFor: () => undefined,
      ensureClipBuffer: async () => undefined,
      getScrollElement: () => undefined,
      visibleStartSec: () => 0,
      setVisibleStartSec: () => undefined,
      pixelsPerSecond: () => 100,
    },
  })

  await actions.createTimelineTrack({ kind: 'audio' })
  await actions.createTimelineTrack({ kind: 'instrument' })
  await actions.createTimelineTrack({ kind: 'audio', channelRole: 'return' })
  await actions.createTimelineTrack({ kind: 'audio', color: '#123456' })
  dispose()

  return tracks.map((track) => track.color)
})

test('the add-track action colors each new local track with the next palette color', async () => {
  const project = await createLocalProject(`Add track colors ${crypto.randomUUID()}`)

  // The project's first track took palette[0], but the harness list starts empty, so it is not counted here.
  expect(await createdTracks(project.id)).toEqual([
    TRACK_COLOR_PALETTE[0],
    TRACK_COLOR_PALETTE[1],
    '#123456',
    TRACK_COLOR_PALETTE[2],
  ])
})

test('a custom default track color preference wins over the automatic color', async () => {
  const project = await createLocalProject(`Custom default ${crypto.randomUUID()}`)

  expect((await createdTracks(project.id, '#abcdef')).slice(0, 2)).toEqual(['#abcdef', '#abcdef'])
})
