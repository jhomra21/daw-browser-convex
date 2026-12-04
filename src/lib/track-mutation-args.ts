import type { FunctionArgs } from 'convex/server'

import { toCloudTrackId } from '~/lib/cloud-id-args'
import type { convexApi } from '~/lib/convex'
import type { TrackChannelRole, TrackId, TrackKind } from '@daw-browser/timeline-core/types'

export function buildTrackCreateMutationInput(input: {
  projectId: string
  name?: string
  index?: number
  kind?: TrackKind
  channelRole?: TrackChannelRole
  collapsed?: boolean
}): FunctionArgs<typeof convexApi.tracks.serverCreate> {
  return {
    projectId: input.projectId,
    name: input.name,
    index: input.index,
    kind: input.kind,
    channelRole: input.channelRole,
    collapsed: input.collapsed,
  }
}

export function buildTrackDeleteMutationInput(input: {
  trackId: TrackId
}): FunctionArgs<typeof convexApi.tracks.remove> {
  return {
    trackId: toCloudTrackId(input.trackId),
  }
}

export function buildTrackVolumeMutationInput(input: {
  trackId: TrackId
  volume: number
}): FunctionArgs<typeof convexApi.tracks.setVolume> {
  return {
    trackId: toCloudTrackId(input.trackId),
    volume: input.volume,
  }
}

export function buildTrackPanMutationInput(input: {
  trackId: TrackId
  pan: number
}): FunctionArgs<typeof convexApi.tracks.serverSetPan> {
  return {
    trackId: toCloudTrackId(input.trackId),
    pan: input.pan,
  }
}

export function buildTrackMixMutationInput(input: {
  trackId: TrackId
  muted?: boolean
  soloed?: boolean
}): FunctionArgs<typeof convexApi.tracks.setMix> {
  return {
    trackId: toCloudTrackId(input.trackId),
    muted: input.muted,
    soloed: input.soloed,
  }
}
