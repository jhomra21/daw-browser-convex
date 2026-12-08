import { createSignal, type Accessor } from 'solid-js'
import { isLocalId } from '@daw-browser/shared'
import type { ExternalSidechainRoute } from '@daw-browser/timeline-core/types'
import type { TimelineExportService } from '~/lib/export/timeline-export-service'
import { listLocalExternalProcessors } from '~/lib/external-plugins'
import { flattenRefusalMessage, flattenTrack } from '~/lib/freeze/flatten-track'
import { createFreezeController, freezeOutcomeNotice, freezeRefusalMessage } from '~/lib/freeze/freeze-controller'
import type { CloudFreezePort, FreezeProject } from '~/lib/freeze/freeze-project'
import { createOpfsFreezeSpool } from '~/lib/freeze/freeze-output-targets'
import { readLocalFrozenTrack } from '~/lib/freeze/read-local-frozen-tracks'
import { getTrackFreezeEligibility } from '~/lib/freeze/track-freeze-eligibility'
import { convexApi, convexClient } from '~/lib/convex'
import type { RuntimeTrack } from '~/lib/timeline-runtime-types'
import type { HistoryEntry } from '~/lib/undo/types'
import type { TrackEdit } from './useTimelineHistory'

/** What the Freeze Track entry of a menu shows for one track. A `reason` means the entry is disabled and says why. */
export type TrackFreezeCommand = {
  label: 'Freeze Track' | 'Unfreeze Track'
  reason: string | undefined
  /** Runs the command. A command that cannot run reports its reason instead, so the shortcut is never silent. */
  run: () => void
  /** Unfreeze, then Freeze again: only on a frozen track. It renders the track as it is now, so a stale or edited freeze is current again. */
  refreeze?: { reason: string | undefined; run: () => void }
  /** Flatten Track, the entry after Freeze and Unfreeze. Running it asks for confirmation first. */
  flatten: { label: 'Flatten Track'; reason: string | undefined; run: () => void }
  /** Bounce Track in Place (Live 12), the entry after Flatten: renders the track post-FX and replaces its clips and devices in one undoable step. */
  bounce: { label: 'Bounce Track in Place'; reason: string | undefined; run: () => void }
}

export type TimelineFreezeCommands = {
  forTrack: (trackId: string | undefined) => TrackFreezeCommand
}

const cloudPort = (projectId: string): CloudFreezePort => ({
  begin: (input) => convexClient.mutation(convexApi.trackFreezes.begin, { projectId, ...input }),
  commit: async (input) => { await convexClient.mutation(convexApi.trackFreezes.commit, { projectId, ...input }) },
  cancel: async (input) => { await convexClient.mutation(convexApi.trackFreezes.cancel, { projectId, ...input }) },
  unfreeze: async (input) => { await convexClient.mutation(convexApi.trackFreezes.unfreeze, { projectId, ...input }) },
  flatten: (input) => convexClient.mutation(convexApi.trackFreezes.flatten, { projectId, ...input }),
  bounce: (input) => convexClient.mutation(convexApi.trackFreezes.bounce, { projectId, ...input }),
  unflatten: async (input) => { await convexClient.mutation(convexApi.trackFreezes.unflatten, { projectId, ...input }) },
})

const freezeProjectOf = (projectId: string): FreezeProject => isLocalId('project', projectId) ? { kind: 'local' } : { kind: 'cloud', port: cloudPort(projectId) }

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
  trackEdit: TrackEdit
  notify: (title: string, message: string) => void
  /** Shows a dialog with an action button, or closes the open one with `null`. */
  showDialog: (dialog: { title: string; message: string; action: { label: string; busyLabel: string; onAction: () => Promise<void> } } | null) => void
  refreshLocalTimeline: () => Promise<void>
}): TimelineFreezeCommands => {
  const [running, setRunning] = createSignal<ReadonlySet<string>>(new Set<string>())
  const refreezing = new Set<string>()
  const spool = createOpfsFreezeSpool()
  let current: { projectId: string; controller: ReturnType<typeof createFreezeController> } | undefined

  const controllerFor = (projectId: string) => {
    if (current?.projectId === projectId) return current.controller
    const local = isLocalId('project', projectId)

    const controller = createFreezeController({
      projectId,
      userId: input.userId(),
      project: freezeProjectOf(projectId),
      exportService: input.exportService,
      runtime: input.runtime,
      manualVstOverrideActive: input.manualVstOverrideActive,
      readTrack: async (trackId) => {
        const track = local ? await readLocalFrozenTrack(projectId, trackId) : input.tracks().find((candidate) => candidate.id === trackId)

        // A refreeze unfroze the track a moment ago; the cloud's tracks have not caught up with that yet.
        return track && refreezing.has(trackId) ? { ...track, freeze: undefined } : track
      },
      getSidechainRoutes: input.sidechainRoutes,
      getBpm: input.bpm,
      getTimeSignature: input.timeSignature,
      refreshTimeline: input.refreshLocalTimeline,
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

  const execute = (trackId: string, command: 'Freeze Track' | 'Unfreeze Track' | 'Bounce Track in Place') => input.trackEdit((async () => {
    const controller = controllerFor(input.projectId())
    setTrackRunning(trackId, true)

    try {
      const outcome = command === 'Unfreeze Track' ? await controller.unfreeze(trackId) : command === 'Bounce Track in Place' ? await controller.bounce(trackId) : await controller.freeze(trackId)

      const message = freezeOutcomeNotice(outcome)

      if (message) input.notify(command, message)
    } finally {
      setTrackRunning(trackId, false)
    }
  })())

  // Unfreezing is not undone when the new freeze is refused or fails, so everything that can refuse it is checked first.
  const refreeze = (trackId: string, refusal: string | undefined) => input.trackEdit((async () => {
    const projectId = input.projectId()
    const title = 'Refreeze Track'

    const external = !refusal && isLocalId('project', projectId) && (await listLocalExternalProcessors(projectId)).some((processor) => processor.targetId === trackId)

    if (refusal || external) {
      input.notify(title, refusal ?? freezeRefusalMessage('vst3-requires-desktop'))

      return
    }

    const controller = controllerFor(projectId)
    setTrackRunning(trackId, true)
    refreezing.add(trackId)

    try {
      const unfrozen = await controller.unfreeze(trackId)

      if (unfrozen.type === 'error') {
        input.notify(title, unfrozen.message)

        return
      }

      const outcome = await controller.freeze(trackId)

      const message = freezeOutcomeNotice(outcome)

      if (message) input.notify(title, `${message} The track is unfrozen.`)
    } finally {
      refreezing.delete(trackId)
      setTrackRunning(trackId, false)
    }
  })())

  const confirmFlatten = (trackId: string) => {
    const projectId = input.projectId()

    input.showDialog({
      title: 'Flatten Track',
      message: 'The track keeps its frozen audio as ordinary audio clips. Its devices, instrument, arpeggiator, device automation and plug-ins are removed. You can undo this with Edit > Undo.',
      action: {
        label: 'Flatten',
        busyLabel: 'Flattening…',
        onAction: () => input.trackEdit((async () => {
          const outcome = await flattenTrack({
            projectId,
            project: freezeProjectOf(projectId),
            trackId,
            bpm: input.bpm(),
            readTrack: async (id) => isLocalId('project', projectId) ? readLocalFrozenTrack(projectId, id) : input.tracks().find((track) => track.id === id),
            refreshTimeline: input.refreshLocalTimeline,
            pushHistory: input.pushHistory,
          })

          if (outcome.type === 'flattened') input.showDialog(null)
          else input.notify('Flatten Track', outcome.message)
        })()),
      },
    })
  }

  return {
    forTrack: (trackId) => {
      const track = trackId === undefined ? undefined : input.tracks().find((candidate) => candidate.id === trackId)
      const label = track?.freeze ? 'Unfreeze Track' : 'Freeze Track'

      const eligibilityReason = (candidate: RuntimeTrack) => {
        const eligibility = getTrackFreezeEligibility({ track: candidate, existingFreeze: undefined, sidechainRoutes: input.sidechainRoutes(), unavailableSampleAssetKeys: [], manualVstOverrideActive: input.manualVstOverrideActive(candidate.id) })

        return eligibility.eligible ? undefined : freezeRefusalMessage(eligibility.reason)
      }

      // Freeze and Bounce render the same way, so one track is refused for the same reasons; a frozen track has its render already.
      const renderReason = (busy: string) => !track
        ? 'Select a track first.'
        : !input.canWriteTrack(track.id)
          ? 'You cannot edit this track.'
          : running().has(track.id)
            ? busy
            : track.freeze
              ? undefined
              : input.browserVst3Tracks().disabled.has(track.id)
                ? freezeRefusalMessage('vst3-requires-desktop')
                : eligibilityReason(track)

      const reasonNow = () => renderReason('This track is already being frozen.')
      const bounceReason = () => renderReason('This track is busy.')
      const refreezeReason = () => reasonNow() ?? (track ? eligibilityReason(track) : undefined)

      const flattenReason = () => !track
        ? 'Select a track first.'
        : !input.canWriteTrack(track.id)
          ? 'You cannot edit this track.'
          : running().has(track.id)
            ? 'This track is busy.'
            : track.freeze
              ? undefined
              : flattenRefusalMessage('not-frozen')

      return {
        label,
        get reason() {
          return reasonNow()
        },
        flatten: {
          label: 'Flatten Track' as const,
          get reason() {
            return flattenReason()
          },
          run: () => {
            const reason = flattenReason()

            if (!track || reason) input.notify('Flatten Track', reason ?? 'Select a track first.')
            else confirmFlatten(track.id)
          },
        },
        bounce: {
          label: 'Bounce Track in Place' as const,
          get reason() {
            return bounceReason()
          },
          run: () => {
            const reason = bounceReason()

            if (!track || reason) input.notify('Bounce Track in Place', reason ?? 'Select a track first.')
            else void execute(track.id, 'Bounce Track in Place')
          },
        },
        run: () => {
          const reason = reasonNow()

          if (!track || reason) {
            input.notify(label, reason ?? 'Select a track first.')

            return
          }

          void execute(track.id, label)
        },
        refreeze: track?.freeze
          ? {
            get reason() {
              return refreezeReason()
            },
            run: () => void refreeze(track.id, refreezeReason()),
          }
          : undefined,
      }
    },
  }
}
