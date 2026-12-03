import { canonicalJson } from '@daw-browser/control'
import { normalizeClipFades, type ClipFades } from '@daw-browser/timeline-core/clip-fades'
import type { TrackFreeze } from '@daw-browser/timeline-core/track-freeze'
import type { AudioWarp, Clip } from '@daw-browser/timeline-core/types'

export type FrozenClipTimingPatch = {
  startSec?: number
  duration?: number
  leftPadSec?: number
  bufferOffsetSec?: number
  midiOffsetBeats?: number
  fades?: ClipFades
  audioWarp?: AudioWarp
}

export type FrozenEdit =
  | { kind: 'clip-move' }
  | { kind: 'clip-move-out' }
  | { kind: 'clip-move-in' }
  | { kind: 'clip-timing'; patch: FrozenClipTimingPatch; current: Pick<Clip, 'duration' | 'fades' | 'audioWarp'> }
  // Split, duplicate, paste, record and import all create a clip. Only a copy of a clip with a window can play.
  | { kind: 'clip-create'; freezeSourceClipKey?: string }
  | { kind: 'clip-delete' }
  | { kind: 'clip-cosmetic' }
  | { kind: 'clip-setting'; setting: 'gain' | 'fades' | 'warp' | 'midi-notes' | 'source' }
  | { kind: 'device' }
  | { kind: 'mixer' }

export type FrozenEditVerdict =
  | { outcome: 'allowed' }
  | { outcome: 'needs-window'; sourceKey: string }
  | { outcome: 'refused'; reason: 'locked-device' | 'locked-clip-setting' | 'windowless-clip' }

// The one wording of every refusal: the UI, the local store and the server all say it this way.
export const frozenEditRefusalMessages = {
  'locked-device': 'This track is frozen. Unfreeze it to change its devices.',
  'locked-clip-setting': 'This track is frozen. Unfreeze it to change clip gain, fades, warp, MIDI notes or source.',
  'windowless-clip': 'This track is frozen. Only copies of its own clips can be added to it.',
  'asset-referenced': 'This audio holds a frozen track. Unfreeze the track first.',
  rendering: 'This track is being frozen. Wait for the freeze to finish.',
} as const satisfies Record<string, string>

const allowed = { outcome: 'allowed' } satisfies FrozenEditVerdict
const lockedClipSetting = { outcome: 'refused', reason: 'locked-clip-setting' } satisfies FrozenEditVerdict
const windowless = { outcome: 'refused', reason: 'windowless-clip' } satisfies FrozenEditVerdict

// A trim re-normalises the fades it carries, so only a real difference counts as a fade edit.
const timingPatchChangesLockedSettings = (patch: FrozenClipTimingPatch, current: Pick<Clip, 'duration' | 'fades' | 'audioWarp'>) => {
  const duration = patch.duration ?? current.duration

  const fadesChanged = patch.fades !== undefined
    && canonicalJson(normalizeClipFades(patch.fades, duration)) !== canonicalJson(normalizeClipFades(current.fades, duration))

  const warpChanged = patch.audioWarp !== undefined
    && canonicalJson(patch.audioWarp) !== canonicalJson(current.audioWarp ?? null)

  return fadesChanged || warpChanged
}

export const classifyFrozenEdit = (
  freeze: Pick<TrackFreeze, 'clipWindowIds'>,
  edit: FrozenEdit,
): FrozenEditVerdict => {
  switch (edit.kind) {
    case 'clip-move':
    case 'clip-move-out':
    case 'clip-delete':
    case 'clip-cosmetic':
    case 'mixer':
      return allowed
    case 'clip-timing':
      return timingPatchChangesLockedSettings(edit.patch, edit.current) ? lockedClipSetting : allowed
    case 'clip-create': {
      const sourceKey = edit.freezeSourceClipKey

      return sourceKey !== undefined && Object.hasOwn(freeze.clipWindowIds, sourceKey)
        ? { outcome: 'needs-window', sourceKey }
        : windowless
    }

    case 'clip-move-in':
      return windowless
    case 'clip-setting':
      return lockedClipSetting
    case 'device':
      return { outcome: 'refused', reason: 'locked-device' }
  }
}
