import type { Track, TrackChannelRole, TrackKind, TrackSend } from '@daw-browser/timeline-core/types'

export type MixerChannelRole = TrackChannelRole | 'master'

export type MixerChannel = {
  id: Track['id']
  sourceTrackId?: Track['id']
  name: string
  role: MixerChannelRole
  volume: number
  pan: number
  muted: boolean
  soloed: boolean
  sends: TrackSend[]
  outputTargetId?: Track['id']
  groupId?: Track['id']
  kind?: TrackKind
}

export function getMixerChannelRole(channel: Pick<MixerChannel, 'role'> | null | undefined): MixerChannelRole {
  if (channel?.role === 'return' || channel?.role === 'group' || channel?.role === 'master') return channel.role

  return 'track'
}

function createMixerChannel(track: Track): MixerChannel {
  const role: MixerChannelRole = track.channelRole === 'return' || track.channelRole === 'group' ? track.channelRole : 'track'

  return {
    id: track.id,
    sourceTrackId: track.id,
    name: track.name,
    role,
    volume: Number.isFinite(track.volume) ? track.volume : 0.8,
    pan: Number.isFinite(track.pan) ? Math.min(1, Math.max(-1, track.pan ?? 0)) : 0,
    muted: !!track.muted,
    soloed: !!track.soloed,
    sends: Array.isArray(track.sends) ? track.sends : [],
    outputTargetId: track.outputTargetId,
    groupId: track.groupId,
    kind: track.kind,
  }
}

export function createMixerChannels(tracks: readonly Track[]): MixerChannel[] {
  return tracks.map(createMixerChannel)
}
