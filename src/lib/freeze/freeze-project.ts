import type { FrozenWindow, TrackFreezeRenderedWith, TrackFreezeSegment } from '@daw-browser/timeline-core/track-freeze'
import type { FlattenSnapshot } from '../../../convex/trackFlatten'
import type { FlattenWireClip } from './flatten-track'
import type { FreezeUpload, FreezeUploadFetch } from './freeze-output-targets'

// The Convex side of a freeze, as the controller of one project sees it. The app binds these to the trackFreezes mutations.
export type CloudFreezePort = {
  begin: (input: { trackId: string; freezeId: string; renderedBpm: number; renderedWith: TrackFreezeRenderedWith }) => Promise<{ lockedInputsFingerprint: string; clipsFingerprint: string }>
  commit: (input: {
    trackId: string
    freezeId: string
    segments: TrackFreezeSegment[]
    windows: FrozenWindow[]
    clipWindows: { clipKey: string; windowId: string }[]
  }) => Promise<void>
  cancel: (input: { trackId: string; freezeId: string; assetKeys: string[] }) => Promise<void>
  unfreeze: (input: { trackId: string }) => Promise<void>
  flatten: (input: { trackId: string; freezeId: string; clips: FlattenWireClip[]; name?: string }) => Promise<{ before: FlattenSnapshot }>
  // Bounce Track in Place: publishes the render and flattens it in one server edit, so no frozen state is ever visible.
  bounce: (input: { trackId: string; freezeId: string; assetKeys: string[]; clips: FlattenWireClip[]; name: string }) => Promise<{ before: FlattenSnapshot }>
  unflatten: (input: { trackId: string; before: FlattenSnapshot }) => Promise<void>
  uploadFetch?: FreezeUploadFetch
  // Replaces the resumable uploader; the integration tests store the rendered files without a storage server.
  upload?: FreezeUpload
}

export type FreezeProject = { kind: 'local' } | { kind: 'cloud'; port: CloudFreezePort }
