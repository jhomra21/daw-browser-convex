import { automationTargetKey, createDefaultUtilityParams, type AutomationEnvelope } from '@daw-browser/shared'
import type { AudioEffectRuntimeInstance } from '@daw-browser/audio-engine/effects/runtime-instance'
import type { TrackFreeze } from '@daw-browser/timeline-core/track-freeze'
import type { Clip, Track } from '@daw-browser/timeline-core/types'

export const RENDERED_BPM = 120

export const makeClip = (id: string, overrides: Partial<Clip> = {}): Clip => ({
  id,
  name: id,
  startSec: 0,
  duration: 4,
  color: '#888888',
  ...overrides,
})

export const makeMidiClip = (id: string, startSec: number, duration: number, overrides: Partial<Clip> = {}): Clip => (
  makeClip(id, { startSec, duration, midi: { wave: 'sine', notes: [] }, ...overrides })
)

export const makeTrack = (id: string, clips: Clip[], overrides: Partial<Track> = {}): Track => ({
  id,
  name: id,
  volume: 0.8,
  clips,
  kind: 'instrument',
  ...overrides,
})

export const makeUtilityInstance = (id: string): AudioEffectRuntimeInstance => ({
  id,
  kind: 'utility',
  params: { version: 1, state: createDefaultUtilityParams() },
})

export const makeEnvelope = (trackId: string | undefined, parameterId: string, value = 0.5): AutomationEnvelope => {
  const target = trackId ? { kind: 'track' as const, trackId } : { kind: 'master' as const }

  return {
    id: `env-${trackId ?? 'master'}-${parameterId}`,
    projectId: 'project-1',
    target,
    targetKey: automationTargetKey(target, parameterId),
    parameterId,
    enabled: true,
    points: [{ id: 'p1', timeSec: 1, value, interpolation: 'linear' }],
    updatedAt: 1,
  }
}

// One segment covering the group. Clip 'c1' (MIDI, start 2s, 4s long) has its content zero at file time 2s,
// its body ends at file time 6s and its tail ends at 9s.
export const makeFreeze = (overrides: Partial<TrackFreeze> = {}): TrackFreeze => ({
  version: 1,
  id: 'freeze-1',
  trackId: 't1',
  renderedBpm: RENDERED_BPM,
  renderedWith: {
    runtime: 'browser',
    timeSignature: { numerator: 4, denominator: 4 },
    sampleRate: 48_000,
    tail: { thresholdDbfs: -60, holdSec: 1, maximumSec: 10 },
  },
  segments: [{ id: 'seg-1', assetKey: 'freeze-asset-1', startSec: 0, durationSec: 20, sampleRate: 48_000, channelCount: 2 }],
  windows: [{ id: 'w1', segmentId: 'seg-1', contentOriginFileSec: 2, bodyEndFileSec: 6, tailEndFileSec: 9 }],
  clipWindowIds: { c1: 'w1' },
  lockedInputsFingerprint: 'locked',
  clipsFingerprintAtFreeze: 'clips',
  vst3: [],
  createdAt: 1,
  ...overrides,
})
