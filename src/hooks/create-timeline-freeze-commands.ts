import { createSignal, type Accessor } from 'solid-js'
import { isLocalId } from '@daw-browser/shared'
import type { ExternalSidechainRoute } from '@daw-browser/timeline-core/types'
import type { TimelineExportService } from '~/lib/export/timeline-export-service'
import { listLocalExternalProcessors } from '~/lib/external-plugins'
import { createFreezeController, freezeRefusalMessage } from '~/lib/freeze/freeze-controller'
import type { CloudFreezePort } from '~/lib/freeze/freeze-project'
import { createOpfsFreezeSpool } from '~/lib/freeze/freeze-output-targets'
import { projectTrackFreezes } from '~/lib/freeze/project-track-freezes'
import { getTrackFreezeEligibility } from '~/lib/freeze/track-freeze-eligibility'
import { convexApi, convexClient } from '~/lib/convex'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'
import type { RuntimeTrack } from '~/lib/timeline-runtime-types'
import type { HistoryEntry } from '~/lib/undo/types'

/** What the Freeze Track entry of a menu shows for one track. A `reason` means the entry is disabled and says why. */
export type TrackFreezeCommand = {
  label: 'Freeze Track' | 'Unfreeze Track'
  reason: string | undefined
  /** Runs the command. A command that cannot run reports its reason instead, so the shortcut is never silent. */
  run: () => void
}

export type TimelineFreezeCommands = {
  forTrack: (trackId: string | undefined) => TrackFreezeCommand
}

const cloudPort = (projectId: string): CloudFreezePort => ({
  begin: (input) => convexClient.mutation(convexApi.trackFreezes.begin, { projectId, ...input }),
  commit: async (input) => { await convexClient.mutation(convexApi.trackFreezes.commit, { projectId, ...input }) },
  cancel: async (input) => { await convexClient.mutation(convexApi.trackFreezes.cancel, { projectId, ...input }) },
  unfreeze: async (input) => { await convexClient.mutation(convexApi.trackFreezes.unfreeze, { projectId, ...input }) },
})

// A local project's tracks as stored, so a freeze compares against what the user has done and not against a render
// store that is still catching up with the last edit.
const readLocalTrack = async (projectId: string, trackId: string): Promise<RuntimeTrack | undefined> => {
  const snapshot = await createLocalTimelineRepository(projectId).loadSnapshot()

  const tracks = snapshot.tracks.map((row): RuntimeTrack => ({
    ...row,
    clips: snapshot.clips.filter((clip) => clip.trackId === row.id).map((clip) => ({ ...clip, buffer: null })),
  }))

  return projectTrackFreezes(tracks, snapshot.freezes ?? []).find((track) => track.id === trackId)
}

/**
 * Freeze Track and Unfreeze Track of the open project, in the shape the track menu, the Edit menu and the shortcut call.
 * A render shows its progress in the export queue's overlay; a refusal or failure is reported through `notify`.
 */
export const createTimelineFreezeCommands = (input: {
  projectId: Accessor<string>
  userId: Accessor<string | undefined>
  exportService: TimelineExportService
  runtime: 'browser' | 'desktop'
  manualVstOverrideActive: (trackId: string) => boolean
  tracks: Accessor<RuntimeTrack[]>
  browserVst3Tracks: Accessor<{ disabled: ReadonlySet<string> }>
  canWriteTrack: (trackId: string) => boolean
  sidechainRoutes: () => readonly ExternalSidechainRoute[]
  bpm: Accessor<number>
  timeSignature: () => { numerator: number; denominator: number }
  pushHistory: (entry: HistoryEntry) => void
  notify: (title: string, message: string) => void
}): TimelineFreezeCommands => {
  const [running, setRunning] = createSignal<ReadonlySet<string>>(new Set<string>())
  const spool = createOpfsFreezeSpool()
  let current: { projectId: string; controller: ReturnType<typeof createFreezeController> } | undefined

  const controllerFor = (projectId: string) => {
    if (current?.projectId === projectId) return current.controller
    const local = isLocalId('project', projectId)

    const controller = createFreezeController({
      projectId,
      userId: input.userId(),
      project: local ? { kind: 'local' } : { kind: 'cloud', port: cloudPort(projectId) },
      exportService: input.exportService,
      runtime: input.runtime,
      manualVstOverrideActive: input.manualVstOverrideActive,
      readTrack: async (trackId) => local ? readLocalTrack(projectId, trackId) : input.tracks().find((track) => track.id === trackId),
      getSidechainRoutes: input.sidechainRoutes,
      getBpm: input.bpm,
      getTimeSignature: input.timeSignature,
      listExternalProcessorTargetIds: async () => local ? new Set((await listLocalExternalProcessors(projectId)).map((processor) => processor.targetId)) : new Set<string>(),
      spool,
      pushHistory: input.pushHistory,
    })

    current = { projectId, controller }

    return controller
  }

  const setTrackRunning = (trackId: string, isRunning: boolean) => setRunning((previous) => {
    const next = new Set(previous)

    if (isRunning) next.add(trackId)
    else next.delete(trackId)

    return next
  })

  const execute = async (trackId: string, frozen: boolean) => {
    const controller = controllerFor(input.projectId())
    setTrackRunning(trackId, true)

    try {
      const outcome = frozen ? await controller.unfreeze(trackId) : await controller.freeze(trackId)

      if (outcome.type === 'refused' || outcome.type === 'error') input.notify(frozen ? 'Unfreeze Track' : 'Freeze Track', outcome.message)
    } finally {
      setTrackRunning(trackId, false)
    }
  }

  return {
    forTrack: (trackId) => {
      const track = trackId === undefined ? undefined : input.tracks().find((candidate) => candidate.id === trackId)
      const label = track?.freeze ? 'Unfreeze Track' : 'Freeze Track'

      const reasonNow = () => !track
        ? 'Select a track first.'
        : !input.canWriteTrack(track.id)
          ? 'You cannot edit this track.'
          : running().has(track.id)
            ? 'This track is already being frozen.'
            : track.freeze
              ? undefined
              : input.browserVst3Tracks().disabled.has(track.id)
                ? freezeRefusalMessage('vst3-requires-desktop')
                : (() => {
                  const eligibility = getTrackFreezeEligibility({ track, existingFreeze: undefined, sidechainRoutes: input.sidechainRoutes(), unavailableSampleAssetKeys: [], manualVstOverrideActive: input.manualVstOverrideActive(track.id) })

                  return eligibility.eligible ? undefined : freezeRefusalMessage(eligibility.reason)
                })()

      return {
        label,
        get reason() {
          return reasonNow()
        },
        run: () => {
          const reason = reasonNow()

          if (!track || reason) {
            input.notify(label, reason ?? 'Select a track first.')

            return
          }

          void execute(track.id, track.freeze !== undefined)
        },
      }
    },
  }
}
