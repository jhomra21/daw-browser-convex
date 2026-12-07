import { createEffect } from 'solid-js'
import { retempoSeconds } from '@daw-browser/timeline-core/retempo'
import { isLocalId } from '@daw-browser/shared'
import { readControlErrorV1 } from '@daw-browser/control'
import { RECORDING_TARGET_TEMPO_LOCKED_REASON } from '~/lib/track-recording-target'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'
import type { ProjectTempoChange } from '~/lib/timeline-repository/types'
import type { ProjectControlClient } from '~/lib/project-control-client'
import { commitKeyedProjectAction } from '~/lib/project-control-commit'
import type { TrackEdit } from '~/hooks/useTimelineHistory'
import { buildTempoHistoryEntry } from '~/lib/undo/builders'
import type { HistoryEntry } from '~/lib/undo/types'

type Options = {
  projectId: () => string
  clampBpm: (bpm: number) => number
  control: () => ProjectControlClient
  canChangeCloudTempo: () => boolean
  cloudMoveActive: () => boolean
  // A take captured the tempo when it started, so a local project's tempo waits for it.
  isRecording: () => boolean
  isPlaying: () => boolean
  playheadSec: () => number
  seekPlayhead: (sec: number) => void
  // The subscribed cloud project. Its tempo is the same snapshot as its clips, so a locate compiles the moved clips.
  cloudProject: () => { projectId: string; tempoBpm: number } | undefined
  // Resolves true once the project subscription shows the new tempo, so a locate compiles the moved clips.
  waitForCloudTempoSnapshot?: (fromBpm: number, toBpm: number) => Promise<boolean>
  refreshLocalTimeline: () => Promise<void>
  reloadAutomation: () => Promise<void>
  pushHistory: (entry: HistoryEntry) => void
  trackEdit: TrackEdit
  notify: (title: string, message: string) => void
}

// A tempo change keeps every beat position in place and records one history entry.
export const createTimelineTempo = (options: Options) => {
  let cloudWriteQueue: Promise<void> = Promise.resolve()
  // A cloud change this client reports through applyChange locates there; the subscription locates every other one.
  const reported = new Set<string>()
  let located: string | undefined
  let seen: { projectId: string; tempoBpm: number } | undefined
  const changeKey = (fromBpm: number, toBpm: number) => `${fromBpm}>${toBpm}`

  const locate = (playheadSec: number, { fromBpm, toBpm }: ProjectTempoChange) => options.seekPlayhead(retempoSeconds(playheadSec, fromBpm, toBpm))

  createEffect(options.cloudProject, (project) => {
    const previous = seen
    seen = project && project.projectId === options.projectId() ? project : undefined

    if (!seen || previous?.projectId !== seen.projectId || previous.tempoBpm === seen.tempoBpm) return

    const change = { fromBpm: previous.tempoBpm, toBpm: seen.tempoBpm }
    const key = changeKey(change.fromBpm, change.toBpm)

    if (reported.has(key)) return
    located = key

    if (!options.isRecording()) locate(options.playheadSec(), change)
  })

  // The new timeline data must be visible before a locate compiles its playback snapshot.
  const applyChange = async ({ fromBpm, toBpm }: ProjectTempoChange, playheadAtChange = options.playheadSec()) => {
    const projectId = options.projectId()

    if (isLocalId('project', projectId)) {
      await options.refreshLocalTimeline()
      await options.reloadAutomation()
    } else {
      const key = changeKey(fromBpm, toBpm)

      // The subscription showed this change before it was reported, and already located.
      if (located === key) {
        located = undefined

        return
      }

      reported.add(key)

      try {
        if (options.waitForCloudTempoSnapshot && !(await options.waitForCloudTempoSnapshot(fromBpm, toBpm))) return
      } finally {
        reported.delete(key)
      }
    }

    // Recording keeps its captured tempo and take position, even for a remote cloud tempo change.
    if (options.projectId() === projectId && !options.isRecording()) {
      locate(playheadAtChange, { fromBpm, toBpm })
    }
  }

  const applyLocalWrite = async (projectId: string, bpm: number) => {
    const playheadAtChange = options.playheadSec()
    const change = await createLocalTimelineRepository(projectId).setProjectTempo(bpm)

    if (!change) return
    options.pushHistory(buildTempoHistoryEntry({ projectId, ...change }))

    if (options.projectId() === projectId) await applyChange(change, playheadAtChange)
  }

  const applyCloudWrite = async (projectId: string, bpm: number) => {
    try {
      const playheadAtChange = options.playheadSec()

      const { before, committed } = await commitKeyedProjectAction(options.control(), projectId, (snapshot) => (
        snapshot.project.tempoBpm === bpm ? undefined : { kind: 'project.settings.set', tempoBpm: bpm }
      ))

      if (!committed) return

      const change = { fromBpm: before.project.tempoBpm, toBpm: bpm }
      options.pushHistory(buildTempoHistoryEntry({ projectId, ...change }))

      if (options.projectId() === projectId) await applyChange(change, playheadAtChange)
    } catch (cause) {
      options.notify('Tempo', readControlErrorV1(cause)?.message ?? (cause instanceof Error ? cause.message : 'The tempo could not be saved.'))
    }
  }

  const changeBpm = (next: number) => {
    if (options.cloudMoveActive()) return
    const projectId = options.projectId()
    const bpm = options.clampBpm(next)

    if (!isLocalId('project', projectId)) {
      if (!options.canChangeCloudTempo()) {
        options.notify('Tempo', 'Only the project owner can change its tempo.')

        return
      }

      cloudWriteQueue = cloudWriteQueue.then(() => applyCloudWrite(projectId, bpm))
      void options.trackEdit(cloudWriteQueue)

      return
    }

    if (options.isRecording()) {
      options.notify('Tempo', RECORDING_TARGET_TEMPO_LOCKED_REASON)

      return
    }

    void options.trackEdit(applyLocalWrite(projectId, bpm)).catch(() => options.notify('Tempo', 'The tempo could not be saved.'))
  }

  return { changeBpm, applyChange }
}
