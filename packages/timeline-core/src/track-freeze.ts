import type { TrackId } from './types'

export type TrackFreezeSegment = {
  id: string
  assetKey: string
  // Timeline time of file frame 0 at freeze time, with plug-in latency already trimmed.
  startSec: number
  durationSec: number
  sampleRate: number
  channelCount: 1 | 2
}

// One window per source clip at freeze time. Clips edited later point at a window; they never own audio.
export type FrozenWindow = {
  id: string
  segmentId: string
  // File time of the clip's content zero: source time 0 for audio, beat 0 for MIDI.
  contentOriginFileSec: number
  bodyEndFileSec: number
  tailEndFileSec: number
}

export type TrackFreezeVst3 = {
  instanceId: string
  pluginId: string
  bundleFingerprint: string
  stateSha256?: string
}

export type TrackFreezeRenderedWith = {
  runtime: 'desktop' | 'browser'
  timeSignature: { numerator: number; denominator: number }
  sampleRate: number
  tail: { thresholdDbfs: number; holdSec: number; maximumSec: number }
}

export type TrackFreeze = {
  version: 1
  id: string
  trackId: TrackId
  renderedBpm: number
  renderedWith: TrackFreezeRenderedWith
  segments: TrackFreezeSegment[]
  windows: FrozenWindow[]
  // Key: `clip.historyRef ?? clip.id`. Value: window id.
  clipWindowIds: Record<string, string>
  lockedInputsFingerprint: string
  clipsFingerprintAtFreeze: string
  vst3: readonly TrackFreezeVst3[]
  createdAt: number
  createdBy?: string
}

export const trackFreezeClipKey = (clip: { id: string; historyRef?: string }) => clip.historyRef ?? clip.id
