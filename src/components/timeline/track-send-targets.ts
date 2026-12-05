import { getTrackChannelRole } from '@daw-browser/timeline-core/track-routing'
import type { Track } from '@daw-browser/timeline-core/types'

export const getReturnSendTargets = (tracks: readonly Track[]) =>
  tracks.filter((track) => getTrackChannelRole(track) === 'return')
