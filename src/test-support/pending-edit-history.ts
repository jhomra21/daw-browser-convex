import 'fake-indexeddb/auto'
import type { Track } from '@daw-browser/timeline-core/types'
import { createRoot, flush } from 'solid-js'
import { useTimelineHistory } from '~/hooks/useTimelineHistory'
import { convexApi, convexClient } from '~/lib/convex'
import { createLocalProject } from '~/lib/local-project-db'
import { createProjectControlClient, type ProjectControlClient } from '~/lib/project-control-client'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'
import { unusedHistoryActions } from '~/test-support/unused-history-actions'

// A local project with the real history hook, whose control client holds every commit until `release`: the edit is still
// saving when the test presses Undo.
export const setupPendingEditHistory = async () => {
  const project = await createLocalProject(`Pending edit ${crypto.randomUUID()}`)
  const track = await createLocalTimelineRepository(project.id).createTrack({ name: 'Keys', kind: 'instrument' })
  const real = createProjectControlClient({ projectId: project.id, convexClient, convexApi })
  let release = () => {}
  const gate = new Promise<void>((resolve) => { release = resolve })

  const control: ProjectControlClient = {
    ...real,
    commitV1: async (...args) => {
      await gate

      return real.commitV1(...args)
    },
  }

  const tracks: Track[] = [{ id: track.id, name: 'Keys', volume: 1, kind: 'instrument', clips: [] }]

  const history = createRoot(() => useTimelineHistory({
    projectId: () => project.id,
    userId: () => 'local',
    getTracks: () => tracks,
    convexClient,
    convexApi,
    grantTrackWrite: () => undefined,
    grantClipWrite: () => undefined,
    persistLocalMix: () => undefined,
    getActions: () => ({ ...unusedHistoryActions, refreshLocalTimeline: async () => undefined }),
  }))

  flush()

  return { project, track, tracks, real, control, history, release }
}
