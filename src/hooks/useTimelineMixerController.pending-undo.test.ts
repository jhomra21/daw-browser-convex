import 'fake-indexeddb/auto'
import { expect, test } from 'bun:test'
import { createRoot, flush } from 'solid-js'
import { setupPendingEditHistory } from '~/test-support/pending-edit-history'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'
import { installHermeticWindow } from '~/lib/test/hermetic-browser-environment'
import { useTimelineMixerController } from './useTimelineMixerController'

test('Undo pressed while a track pan save is pending waits for the write, then restores the old value', async () => {
  const { project, track, tracks, history } = await setupPendingEditHistory()
  const restoreWindow = installHermeticWindow({ clearTimeout, setTimeout })
  let dispose = () => {}

  try {
    const controller = createRoot((cleanup) => {
      dispose = cleanup

      return useTimelineMixerController({
        projectId: () => project.id,
        userId: () => 'local',
        syncMix: () => false,
        tracks: () => tracks,
        localMix: { byTrackId: () => ({}), apply: () => {}, persist: () => {} },
        optimisticTrackIds: () => new Set(),
        canWriteTrack: () => true,
        pushHistory: history.pushHistory,
        trackEdit: history.trackEdit,
        serverTrackState: () => null,
      })
    })

    flush()
    controller.setTrackPan(track.id, -0.4)
    const undo = history.handleUndo()

    await undo

    const stored = (await createLocalTimelineRepository(project.id).loadSnapshot()).tracks.find((candidate) => candidate.id === track.id)

    expect(stored?.pan ?? 0).toBe(0)
  } finally {
    dispose()
    restoreWindow()
  }
})
