import type { TrackFreeze, TrackFreezeRenderedWith } from '@daw-browser/timeline-core/track-freeze'
import type { ExternalSidechainRoute } from '@daw-browser/timeline-core/types'
import type { TimelineExportService } from '~/lib/export/timeline-export-service'
import { LocalAssetWriteError } from '~/lib/local-assets'
import { userFacingError } from '~/lib/user-facing-error'
import { flushLocalProjectPendingWrites } from '~/lib/local-project-pending-writes'
import type { RuntimeTrack } from '~/lib/timeline-runtime-types'
import { buildTrackFreezeHistoryEntry } from '~/lib/undo/builders'
import { getTrackHistoryRef } from '~/lib/undo/refs'
import type { HistoryEntry } from '~/lib/undo/types'
import { FREEZE_RENDER_SETTINGS } from './build-freeze-render-tracks'
import { FreezeUploadError, uploadFreezeSegments, type UploadedFreezeSegment } from './freeze-cloud-upload'
import { discardLocalFreezeAssets, storeLocalFreezeSegments, type FreezeSpool, type RenderedFreezeFile } from './freeze-output-targets'
import type { FreezeProject } from './freeze-project'
import { sameVst3Records } from './freeze-vst3-records'
import { readLocalTrackFreezeFingerprints, readLocalTrackVst3 } from './local-track-freeze-fingerprints'
import { setLocalTrackFreeze } from './local-track-freeze-store'
import { buildFreezeRecordParts, FreezeRenderError, renderFreezeGroups, type RenderedFreezeGroup } from './run-freeze-render'
import { getTrackFreezeEligibility, type TrackFreezeRefusal } from './track-freeze-eligibility'
import { unfreezeTrack, type UnfreezeOutcome } from './unfreeze-track'
import { bounceCloudTrack, bounceLocalTrack, bounceTrackName } from './bounce-track'
import { flattenRefusalMessage, flattenTrack, type FlattenRefusal } from './flatten-track'

export type FreezeRefusalReason = TrackFreezeRefusal | FlattenRefusal | 'vst3-requires-desktop' | 'vst3-unavailable' | 'track-missing' | 'busy' | 'unavailable-sample-assets'

export type FreezeFailureReason = 'edited-during-render' | 'quota-exceeded' | 'render-failed' | 'freeze-failed'

// A Bounce Track in Place is a freeze that ends in `bounced`, with the same refusals, failures and cancel.
export type FreezeOutcome =
  | { type: 'frozen' }
  | { type: 'bounced' }
  | { type: 'canceled' }
  | { type: 'refused'; reason: FreezeRefusalReason; message: string }
  | { type: 'error'; reason: FreezeFailureReason; message: string }

// An edit during the render supersedes the freeze: it is simply not applied, so there is nothing to tell the user.
export const freezeOutcomeNotice = (outcome: FreezeOutcome | UnfreezeOutcome) => outcome.type === 'refused' || (outcome.type === 'error' && outcome.reason !== 'edited-during-render') ? outcome.message : undefined

export type FreezeStatus = { state: 'queued' | 'rendering' | 'frozen' | 'unfrozen' }

const REFUSAL_MESSAGES: Record<FreezeRefusalReason, string> = {
  'not-a-track': 'Only tracks can be frozen, not groups or returns.',
  'no-clips': 'This track has no clips to freeze.',
  'already-frozen': 'This track is already frozen.',
  'sidechain-target': 'A track that receives a sidechain cannot be frozen.',
  'unavailable-sample-assets': 'The track uses sample files that are not available, so it cannot be frozen.',
  'manual-override': 'A track with a manual plug-in override cannot be frozen.',
  'warp-markers': 'A track with warp markers cannot be frozen yet.',
  'vst3-requires-desktop': 'Tracks with VST3 plug-ins can only be frozen in the desktop app.',
  // The desktop host's own reason replaces this in an outcome.
  'vst3-unavailable': 'A VST3 plug-in of this track is not available.',
  'track-missing': 'The track to freeze no longer exists.',
  'not-frozen': flattenRefusalMessage('not-frozen'),
  stale: flattenRefusalMessage('stale'),
  'asset-missing': flattenRefusalMessage('asset-missing'),
  busy: 'This track is already being frozen.',
}

export const freezeRefusalMessage = (reason: FreezeRefusalReason) => REFUSAL_MESSAGES[reason]

type ActiveFreeze = { abort: AbortController; jobId: string | undefined; state: 'queued' | 'rendering' }

type RenderMode = 'freeze' | 'bounce'

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- a caught value is unknown by construction; this is where it is parsed
const asError = (error: unknown) => error instanceof Error ? error : new Error('The track could not be frozen.', { cause: error })

type FreezeRecordInput = {
  freezeId: string
  track: RuntimeTrack
  renderedBpm: number
  renderedWith: TrackFreezeRenderedWith
  parts: ReturnType<typeof buildFreezeRecordParts>
  vst3?: TrackFreeze['vst3']
  lockedInputsFingerprint: string
  clipsFingerprintAtFreeze: string
  createdBy: string | undefined
}

const freezeRecord = ({ freezeId, track, parts, vst3 = [], ...rest }: FreezeRecordInput): TrackFreeze => ({ version: 1, id: freezeId, trackId: track.id, ...parts, ...rest, vst3, createdAt: Date.now() })

const refused = (reason: FreezeRefusalReason): FreezeOutcome => ({ type: 'refused', reason, message: REFUSAL_MESSAGES[reason] })

const failed = (error: Error, signal: AbortSignal): FreezeOutcome => {
  if (signal.aborted) return { type: 'canceled' }

  const cause = error instanceof FreezeUploadError && error.cause instanceof Error ? error.cause : error

  if (cause instanceof FreezeRenderError) {
    if (cause.reason === 'canceled') return { type: 'canceled' }

    if (cause.reason === 'unavailable-sample-assets') return refused('unavailable-sample-assets')

    if (cause.reason === 'vst3-unavailable') return { type: 'refused', reason: 'vst3-unavailable', message: cause.message }

    if (cause.reason === 'vst3-changed') return { type: 'error', reason: 'edited-during-render', message: 'A plug-in of the track changed while it was being frozen. Freeze it again.' }

    return { type: 'error', reason: cause.reason, message: cause.message }
  }

  if (cause instanceof LocalAssetWriteError && cause.kind === 'quota-exceeded') {
    return { type: 'error', reason: 'quota-exceeded', message: 'There is not enough disk space to freeze this track.' }
  }

  return { type: 'error', reason: 'freeze-failed', message: userFacingError(cause, 'The track could not be frozen.') }
}

/**
 * Freeze and Unfreeze of the tracks of one project, in the shape the track menu calls. Freezes run one after the other
 * (a second freeze waits for the first), each as one export-queue job per clip group.
 */
export const createFreezeController = (input: {
  projectId: string
  userId?: string
  project: FreezeProject
  exportService: TimelineExportService
  readTrack: (trackId: string) => Promise<RuntimeTrack | undefined>
  getSidechainRoutes: () => readonly ExternalSidechainRoute[]
  getBpm: () => number
  getTimeSignature?: () => { numerator: number; denominator: number }
  // A desktop session renders through the native offline renderer, which runs VST3 plug-ins; a browser session cannot.
  runtime: 'browser' | 'desktop'
  /** Reloads the open timeline from the stored project after a local Bounce or a Bounce of a frozen track wrote its rows. */
  refreshTimeline?: () => Promise<void>
  // Targets with an external (VST3) processor.
  listExternalProcessorTargetIds: () => Promise<ReadonlySet<string>>
  // True while the user holds a VST3 automation lane of the track by hand: the offline render would play the lane the live track does not.
  manualVstOverrideActive?: (trackId: string) => boolean
  spool: FreezeSpool
  pushHistory: (entry: HistoryEntry) => void
}) => {
  const { projectId, project } = input
  const active = new Map<string, ActiveFreeze>()
  let tail: Promise<unknown> = Promise.resolve()

  // Local edits are written behind the UI; settle them before a track is read for a comparison.
  const readSettledTrack = async (trackId: string) => {
    if (project.kind === 'local') await flushLocalProjectPendingWrites(projectId)

    return input.readTrack(trackId)
  }

  const refreshTimeline = input.refreshTimeline ?? (async () => {})

  const freezeCloud = async (track: RuntimeTrack, entry: ActiveFreeze, renderedWith: TrackFreezeRenderedWith, mode: RenderMode): Promise<FreezeOutcome> => {
    if (project.kind !== 'cloud') throw new Error('A cloud freeze needs a cloud project.')
    const { port } = project
    const freezeId = crypto.randomUUID()
    const renderedBpm = input.getBpm()

    let fingerprints: Awaited<ReturnType<typeof port.begin>>

    try {
      fingerprints = await port.begin({ trackId: track.id, freezeId, renderedBpm, renderedWith })
    } catch (error) {
      return { type: 'error', reason: 'freeze-failed', message: userFacingError(error, 'The server refused to start the freeze.') }
    }

    let stored: readonly UploadedFreezeSegment[] = []
    let rendered: RenderedFreezeGroup[] = []

    try {
      entry.state = 'rendering'
      rendered = await renderFreezeGroups({ exportService: input.exportService, spool: input.spool, track, mode, signal: entry.abort.signal, onJob: (jobId) => { entry.jobId = jobId } })
      stored = await uploadFreezeSegments({
        projectId,
        freezeId,
        segments: rendered.map(({ segmentId, spooled }) => ({ segmentId, file: spooled.file })),
        fetch: port.uploadFetch,
        upload: port.upload,
        signal: entry.abort.signal,
      })
      const parts = buildFreezeRecordParts(rendered, new Map(stored.map((segment) => [segment.segmentId, segment.assetKey])), renderedBpm)

      if (mode === 'bounce') {
        input.pushHistory(await bounceCloudTrack({ projectId, port, track, freeze: freezeRecord({ freezeId, track, renderedBpm, renderedWith, parts, lockedInputsFingerprint: '', clipsFingerprintAtFreeze: '', createdBy: undefined }) }))

        return { type: 'bounced' }
      }

      await port.commit({
        trackId: track.id,
        freezeId,
        segments: parts.segments,
        windows: parts.windows,
        clipWindows: Object.entries(parts.clipWindowIds).map(([clipKey, windowId]) => ({ clipKey, windowId })),
      })

      const freeze = freezeRecord({
        freezeId, track, renderedBpm, renderedWith, parts,
        lockedInputsFingerprint: fingerprints.lockedInputsFingerprint,
        clipsFingerprintAtFreeze: fingerprints.clipsFingerprint,
        createdBy: input.userId,
      })

      input.pushHistory(buildTrackFreezeHistoryEntry({ projectId, trackRef: getTrackHistoryRef(track), before: null, after: freeze }))

      return { type: 'frozen' }
    } catch (error) {
      const uploaded = error instanceof FreezeUploadError ? error.uploaded : stored

      // Best effort: a lease that is not cancelled here expires on its own.
      await port.cancel({ trackId: track.id, freezeId, assetKeys: uploaded.map((segment) => segment.assetKey) }).catch(() => undefined)

      return failed(asError(error), entry.abort.signal)
    } finally {
      await Promise.all(rendered.map((group) => group.spooled.discard()))
    }
  }

  const freezeLocal = async (track: RuntimeTrack, entry: ActiveFreeze, renderedWith: TrackFreezeRenderedWith, mode: RenderMode): Promise<FreezeOutcome> => {
    const renderedBpm = input.getBpm()
    const atStart = await readLocalTrackFreezeFingerprints(projectId, track)
    let rendered: RenderedFreezeGroup[] = []
    let assetKeys: string[] = []

    try {
      entry.state = 'rendering'
      rendered = await renderFreezeGroups({ exportService: input.exportService, spool: input.spool, track, mode, signal: entry.abort.signal, onJob: (jobId) => { entry.jobId = jobId } })
      const files: RenderedFreezeFile[] = rendered.map(({ segmentId, spooled, facts }) => ({ segmentId, file: spooled.file, facts }))
      const stored = await storeLocalFreezeSegments({ projectId, files, signal: entry.abort.signal })
      assetKeys = stored.map((segment) => segment.assetKey)
      entry.abort.signal.throwIfAborted()

      // Compare-and-set: the render baked what the track was when it started. Anything locked or any clip that changed since voids it.
      const current = await readSettledTrack(track.id)
      const atCommit = current ? await readLocalTrackFreezeFingerprints(projectId, current) : undefined

      const vst3 = rendered[0]?.vst3 ?? []

      // The plug-ins must still be the ones the render ran: the same bundles, and the state the render captured.
      if (!current || current.freeze || atCommit?.lockedInputsFingerprint !== atStart.lockedInputsFingerprint || atCommit.clipsFingerprint !== atStart.clipsFingerprint
        || !sameVst3Records(vst3, await readLocalTrackVst3(projectId, track.id))) {
        await discardLocalFreezeAssets(projectId, assetKeys)

        return { type: 'error', reason: 'edited-during-render', message: 'The track changed while it was being frozen. Freeze it again.' }
      }

      const parts = buildFreezeRecordParts(rendered, new Map(stored.map((segment) => [segment.segmentId, segment.assetKey])), renderedBpm)

      const freeze = freezeRecord({
        freezeId: crypto.randomUUID(), track, renderedBpm, renderedWith, parts, vst3,
        lockedInputsFingerprint: (await readLocalTrackFreezeFingerprints(projectId, current, vst3)).lockedInputsFingerprint,
        clipsFingerprintAtFreeze: atStart.clipsFingerprint,
        createdBy: input.userId,
      })

      try {
        // A bounce writes the freeze and its flatten as one change, so the track is never stored as frozen.
        if (mode === 'bounce') input.pushHistory(await bounceLocalTrack({ projectId, track, freeze, refreshTimeline }))
        else await setLocalTrackFreeze(projectId, freeze)
      } catch (error) {
        await discardLocalFreezeAssets(projectId, assetKeys)
        throw error
      }

      if (mode === 'freeze') input.pushHistory(buildTrackFreezeHistoryEntry({ projectId, trackRef: getTrackHistoryRef(track), before: null, after: freeze }))

      return { type: mode === 'bounce' ? 'bounced' : 'frozen' }
    } catch (error) {
      if (assetKeys.length > 0 && error instanceof DOMException) await discardLocalFreezeAssets(projectId, assetKeys)

      return failed(asError(error), entry.abort.signal)
    } finally {
      await Promise.all(rendered.map((group) => group.spooled.discard()))
    }
  }

  // A frozen track has its render already: a Bounce of it is a Flatten under the new name.
  const bounceFrozen = async (track: RuntimeTrack): Promise<FreezeOutcome> => {
    const outcome = await flattenTrack({
      projectId, project, trackId: track.id, bpm: input.getBpm(), name: bounceTrackName(track.name), readTrack: input.readTrack, refreshTimeline, pushHistory: input.pushHistory,
    })

    return outcome.type === 'flattened' ? { type: 'bounced' } : outcome.type === 'refused' ? refused(outcome.reason) : { type: 'error', reason: 'freeze-failed', message: outcome.message }
  }

  const run = async (trackId: string, entry: ActiveFreeze, mode: RenderMode): Promise<FreezeOutcome> => {
    const track = await input.readTrack(trackId)

    if (!track) return refused('track-missing')

    if (mode === 'bounce' && track.freeze) return bounceFrozen(track)

    if (input.runtime === 'browser' && (await input.listExternalProcessorTargetIds()).has(track.id)) return refused('vst3-requires-desktop')

    const eligibility = getTrackFreezeEligibility({
      track,
      existingFreeze: track.freeze,
      sidechainRoutes: input.getSidechainRoutes(),
      unavailableSampleAssetKeys: [],
      manualVstOverrideActive: input.manualVstOverrideActive?.(track.id) ?? false,
    })

    if (!eligibility.eligible) return refused(eligibility.reason)

    if (entry.abort.signal.aborted) return { type: 'canceled' }

    const { tail: tailPolicy } = FREEZE_RENDER_SETTINGS

    const renderedWith: TrackFreezeRenderedWith = {
      runtime: input.runtime,
      timeSignature: input.getTimeSignature?.() ?? { numerator: 4, denominator: 4 },
      sampleRate: FREEZE_RENDER_SETTINGS.sampleRate,
      tail: { thresholdDbfs: tailPolicy.thresholdDbfs, holdSec: tailPolicy.holdSec, maximumSec: tailPolicy.maximumSec },
    }

    return project.kind === 'cloud' ? freezeCloud(track, entry, renderedWith, mode) : freezeLocal(track, entry, renderedWith, mode)
  }

  const start = (trackId: string, mode: RenderMode): Promise<FreezeOutcome> => {
    if (active.has(trackId)) return Promise.resolve(refused('busy'))

    const entry: ActiveFreeze = { abort: new AbortController(), jobId: undefined, state: 'queued' }
    active.set(trackId, entry)

    const outcome = tail.then(() => run(trackId, entry, mode)).catch((error): FreezeOutcome => failed(asError(error), entry.abort.signal)).finally(() => active.delete(trackId))
    tail = outcome

    return outcome
  }

  return {
    freeze: (trackId: string) => start(trackId, 'freeze'),
    bounce: (trackId: string) => start(trackId, 'bounce'),
    unfreeze: async (trackId: string): Promise<UnfreezeOutcome> => {
      const track = await input.readTrack(trackId)

      return track
        ? unfreezeTrack({ projectId, project, track, pushHistory: input.pushHistory })
        : { type: 'error', reason: 'unfreeze-failed', message: REFUSAL_MESSAGES['track-missing'] }
    },
    status: async (trackId: string): Promise<FreezeStatus> => {
      const entry = active.get(trackId)

      if (entry) return { state: entry.state }

      return { state: (await input.readTrack(trackId))?.freeze ? 'frozen' : 'unfrozen' }
    },
    cancel: (trackId: string) => {
      const entry = active.get(trackId)

      if (!entry) return false
      entry.abort.abort()

      if (entry.jobId) input.exportService.cancel(entry.jobId)

      return true
    },
  }
}
