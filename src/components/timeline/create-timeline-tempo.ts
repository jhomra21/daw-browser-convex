import { retempoSeconds } from '@daw-browser/timeline-core/retempo'
import { isLocalId } from '@daw-browser/shared'
import { RECORDING_TARGET_TEMPO_LOCKED_REASON } from '~/lib/track-recording-target'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'
import type { ProjectTempoChange } from '~/lib/timeline-repository/types'
import type { TrackEdit } from '~/hooks/useTimelineHistory'
import { buildTempoHistoryEntry } from '~/lib/undo/builders'
import type { HistoryEntry } from '~/lib/undo/types'

type Options = {
  projectId: () => string
  clampBpm: (bpm: number) => number
  // A cloud project keeps its tempo setting alone; its clips do not follow yet.
  setCloudBpm: (bpm: number) => void
  cloudMoveActive: () => boolean
  // A take captured the tempo when it started, so a local project's tempo waits for it.
  isRecording: () => boolean
  isPlaying: () => boolean
  playheadSec: () => number
  seekPlayhead: (sec: number) => void
  refreshLocalTimeline: () => Promise<void>
  reloadAutomation: () => Promise<void>
  pushHistory: (entry: HistoryEntry) => void
  trackEdit: TrackEdit
  notify: (title: string, message: string) => void
}

// The project tempo: a local project keeps every beat position of its clips, automation, locators and loop when it changes,
// and records one history entry; a cloud project only stores the setting.
export const createTimelineTempo = (options: Options) => {
  // The views, the playhead and the automation engine take the new seconds once the repository has stored them.
  // A playing transport restates the tempo itself, so only a stopped playhead moves with its beat.
  const applyChange = async ({ fromBpm, toBpm }: ProjectTempoChange) => {
    if (!options.isPlaying()) options.seekPlayhead(retempoSeconds(options.playheadSec(), fromBpm, toBpm))
    await options.refreshLocalTimeline()
    await options.reloadAutomation()
  }

  const write = async (projectId: string, bpm: number) => {
    const change = await createLocalTimelineRepository(projectId).setProjectTempo(bpm)

    if (!change) return
    options.pushHistory(buildTempoHistoryEntry({ projectId, ...change }))

    if (options.projectId() === projectId) await applyChange(change)
  }

  const changeBpm = (next: number) => {
    if (options.cloudMoveActive()) return
    const projectId = options.projectId()
    const bpm = options.clampBpm(next)

    if (!isLocalId('project', projectId)) {
      options.setCloudBpm(bpm)

      return
    }

    if (options.isRecording()) {
      options.notify('Tempo', RECORDING_TARGET_TEMPO_LOCKED_REASON)

      return
    }

    void options.trackEdit(write(projectId, bpm)).catch(() => options.notify('Tempo', 'The tempo could not be saved.'))
  }

  return { changeBpm, applyChange }
}
