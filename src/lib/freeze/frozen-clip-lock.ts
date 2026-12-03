import { frozenEditRefusalMessages } from '@daw-browser/control-core'
import type { Track } from '@daw-browser/timeline-core/types'

// The clip and MIDI panels edit gain, fades, warp and notes, which a frozen track locks. Says why, or undefined when the clip is free.
export const frozenClipLockReason = (tracks: readonly Pick<Track, 'clips' | 'freeze'>[], clipId: string) => (
  tracks.some((track) => track.freeze && track.clips.some((clip) => clip.id === clipId))
    ? frozenEditRefusalMessages['locked-clip-setting']
    : undefined
)
