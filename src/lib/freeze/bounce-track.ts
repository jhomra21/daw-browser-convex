import type { TrackFreeze } from '@daw-browser/timeline-core/track-freeze'
import type { RuntimeTrack } from '~/lib/timeline-runtime-types'
import { buildTrackBounceCloudHistoryEntry, buildTrackBounceHistoryEntry } from '~/lib/undo/builders'
import { getTrackHistoryRef } from '~/lib/undo/refs'
import type { HistoryEntry } from '~/lib/undo/types'
import { flattenTrackClips, toFlattenWireClip } from './flatten-track'
import type { CloudFreezePort } from './freeze-project'
import { flattenLocalTrack } from './local-flatten-rows'

const BOUNCE_SUFFIX = ' (Bounce)'

/** Live 12 names the bounced track after the source. Bouncing it again keeps the one suffix. */
export const bounceTrackName = (name: string) => name.endsWith(BOUNCE_SUFFIX) ? name : `${name}${BOUNCE_SUFFIX}`

/** Writes a local Bounce in one IndexedDB transaction: the track is never frozen. Returns its history entry. */
export const bounceLocalTrack = async (input: { projectId: string; track: RuntimeTrack; freeze: TrackFreeze; refreshTimeline: () => Promise<void> }): Promise<HistoryEntry> => {
  const { projectId, track, freeze } = input
  const name = bounceTrackName(track.name)
  const clips = flattenTrackClips(track, freeze, freeze.renderedBpm, name)
  const change = await flattenLocalTrack(projectId, track.id, clips, input.refreshTimeline, { freeze, name })

  return buildTrackBounceHistoryEntry({ projectId, trackRef: getTrackHistoryRef(track), ...change })
}

/** Publishes a cloud Bounce: one server edit applies the render and flattens it. Returns its history entry. */
export const bounceCloudTrack = async (input: { projectId: string; port: CloudFreezePort; track: RuntimeTrack; freeze: TrackFreeze }): Promise<HistoryEntry> => {
  const { projectId, track, freeze } = input
  const name = bounceTrackName(track.name)
  const clips = flattenTrackClips(track, freeze, freeze.renderedBpm, name).map(toFlattenWireClip)
  const assetKeys = freeze.segments.map((segment) => segment.assetKey)
  const { before } = await input.port.bounce({ trackId: track.id, freezeId: freeze.id, assetKeys, clips, name })

  return buildTrackBounceCloudHistoryEntry({ projectId, trackRef: getTrackHistoryRef(track), assetKeys, name, clips, before })
}
