import type { ExportRequestSnapshot, PreparedTimelineExport, TimelineExportInput, TimelineExportService } from '~/lib/export/timeline-export-service'
import type { RuntimeClip, RuntimeTrack } from '~/lib/timeline-runtime-types'
import { buildFreezeRenderTracks, FREEZE_RENDER_SETTINGS } from './build-freeze-render-tracks'
import { buildFreezeWindows } from './build-freeze-windows'
import { createFreezeFileTarget, readFreezeWavFacts, type FreezeSpool, type FreezeWavFacts, type SpooledFreezeFile } from './freeze-output-targets'
import { groupFreezeClips, type FreezeClipGroup } from './group-freeze-clips'

export type FreezeRenderFailure = 'canceled' | 'quota-exceeded' | 'render-failed' | 'unavailable-sample-assets'

export class FreezeRenderError extends Error {
  readonly reason: FreezeRenderFailure

  constructor(reason: FreezeRenderFailure, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'FreezeRenderError'
    this.reason = reason
  }
}

export type RenderedFreezeGroup = {
  segmentId: string
  group: FreezeClipGroup
  clips: RuntimeClip[]
  spooled: SpooledFreezeFile
  facts: FreezeWavFacts
}

const isQuotaFailure = (error: Error | undefined) => (
  (error instanceof DOMException && error.name === 'QuotaExceededError')
  || (error instanceof Error && /quota|disk is full|no space/i.test(error.message))
)

const exportInput = (group: FreezeClipGroup, name: string): TimelineExportInput => ({
  name,
  range: { mode: 'custom', startSec: group.startSec, endSec: group.endSec },
  formats: ['wav'],
  render: {
    sampleRate: FREEZE_RENDER_SETTINGS.sampleRate,
    numberOfChannels: FREEZE_RENDER_SETTINGS.channelCount,
    normalization: FREEZE_RENDER_SETTINGS.normalization,
    tail: FREEZE_RENDER_SETTINGS.tail,
  },
  encoding: { bitrateByFormat: {}, wav: FREEZE_RENDER_SETTINGS.encoding },
})

// The snapshot of a one-track mixdown of one group: the track before its mixer, with only the clips of the group.
const narrowToGroup = (trackId: string, group: FreezeClipGroup) => (snapshot: ExportRequestSnapshot): ExportRequestSnapshot => {
  const source = snapshot.tracks.find((track) => track.id === trackId)

  if (!source) throw new FreezeRenderError('render-failed', 'The track to freeze is gone.')
  const targetFx = snapshot.renderStateSnapshot.fx.trackFx?.[trackId]

  if (targetFx?.unavailableSampleAssetKeys?.length) {
    throw new FreezeRenderError('unavailable-sample-assets', 'The track uses sample files that are not available, so it cannot be frozen.')
  }

  const rendered = buildFreezeRenderTracks({
    track: source,
    fx: snapshot.renderStateSnapshot.fx,
    automationEnvelopes: snapshot.renderStateSnapshot.automationEnvelopes,
    sidechainRoutes: snapshot.sidechainRoutes,
  })

  const inGroup = new Set(group.clipIds)
  const tracks = rendered.tracks.map((track) => ({ ...track, clips: track.clips.filter((clip) => inGroup.has(clip.id)) }))
  const snapshotClips = new Map(tracks.flatMap((track) => track.clips.map((clip) => [clip.id, clip] as const)))

  return {
    ...snapshot,
    tracks,
    snapshotClips,
    sidechainRoutes: rendered.sidechainRoutes,
    renderStateSnapshot: { ...snapshot.renderStateSnapshot, fx: rendered.fx, automationEnvelopes: rendered.automationEnvelopes },
  }
}

/**
 * Renders each clip group of the track as its own one-track mixdown into a spool file, one group after the other.
 * A failure or a cancel discards every file already spooled.
 */
export const renderFreezeGroups = async (input: {
  exportService: TimelineExportService
  spool: FreezeSpool
  track: RuntimeTrack
  signal: AbortSignal
  onJob: (jobId: string | undefined) => void
}): Promise<RenderedFreezeGroup[]> => {
  const { exportService, track, signal } = input
  const rendered: RenderedFreezeGroup[] = []
  const clipsById = new Map(track.clips.map((clip) => [clip.id, clip]))

  try {
    for (const group of groupFreezeClips(track.clips)) {
      if (signal.aborted) throw new FreezeRenderError('canceled', 'The freeze was canceled.')
      let prepared: PreparedTimelineExport

      try {
        prepared = await exportService.prepareTimelineExport(exportInput(group, `Freeze ${track.name}`), { trackId: track.id, narrow: narrowToGroup(track.id, group) })
      } catch (error) {
        throw error instanceof FreezeRenderError ? error : new FreezeRenderError('render-failed', error instanceof Error ? error.message : 'The freeze could not be prepared.', { cause: error })
      }

      if (signal.aborted) {
        exportService.releasePreparedExport?.(prepared)
        throw new FreezeRenderError('canceled', 'The freeze was canceled.')
      }

      const target = createFreezeFileTarget(input.spool)
      const job = exportService.submitPreparedTimelineExport(prepared, target.outputTargets)
      input.onJob(job.id)
      const outcome = await job.completion
      input.onJob(undefined)
      const spooled = target.take()

      if (outcome.type === 'canceled' || signal.aborted) {
        await spooled?.discard()
        throw new FreezeRenderError('canceled', 'The freeze was canceled.')
      }

      if (outcome.type === 'error' || !spooled) {
        await spooled?.discard()
        const message = outcome.type === 'error' ? outcome.message : 'The freeze render wrote no file.'

        throw isQuotaFailure(target.failure()) || isQuotaFailure(new Error(message))
          ? new FreezeRenderError('quota-exceeded', 'There is not enough disk space to freeze this track.')
          : new FreezeRenderError('render-failed', message)
      }

      rendered.push({
        segmentId: crypto.randomUUID(),
        group,
        clips: group.clipIds.flatMap((clipId) => clipsById.get(clipId) ?? []),
        spooled,
        facts: await readFreezeWavFacts(spooled.file),
      })
    }
  } catch (error) {
    await Promise.all(rendered.map((entry) => entry.spooled.discard()))
    throw error
  }

  return rendered
}

/** Segment and window records of the rendered groups, keyed the way the freeze record keeps them. */
export const buildFreezeRecordParts = (rendered: readonly RenderedFreezeGroup[], assetKeys: ReadonlyMap<string, string>, renderedBpm: number) => {
  const parts = rendered.map((entry) => {
    const assetKey = assetKeys.get(entry.segmentId)

    if (!assetKey) throw new Error('A rendered freeze segment has no stored file.')

    const segment = {
      id: entry.segmentId,
      assetKey,
      startSec: entry.group.startSec,
      durationSec: entry.facts.durationSec,
      sampleRate: entry.facts.sampleRate,
      channelCount: entry.facts.channelCount,
    }

    return { segment, ...buildFreezeWindows({ segment, clips: entry.clips, renderedBpm, windowId: () => crypto.randomUUID() }) }
  })

  return {
    segments: parts.map((part) => part.segment),
    windows: parts.flatMap((part) => part.windows),
    clipWindowIds: Object.fromEntries(parts.flatMap((part) => Object.entries(part.clipWindowIds))),
  }
}
