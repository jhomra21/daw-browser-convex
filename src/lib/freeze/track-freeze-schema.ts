import { z } from 'zod'
import type { JsonValue } from '@daw-browser/shared'
import type { LocalProjectStoredValue } from '~/lib/local-project-db'
import type { TrackFreeze } from '@daw-browser/timeline-core/track-freeze'

const id = z.string().min(1)

// What a stored or persisted record must satisfy to play: every window names a segment and every clip key names a window.
export const trackFreezeSchema = z.object({
  version: z.literal(1),
  id,
  trackId: id,
  renderedBpm: z.number().positive(),
  renderedWith: z.object({
    runtime: z.enum(['desktop', 'browser']),
    timeSignature: z.object({ numerator: z.number().int().positive(), denominator: z.number().int().positive() }).strict(),
    sampleRate: z.number().positive(),
    tail: z.object({ thresholdDbfs: z.number(), holdSec: z.number().nonnegative(), maximumSec: z.number().nonnegative() }).strict(),
  }).strict(),
  segments: z.array(z.object({
    id,
    assetKey: id,
    startSec: z.number(),
    durationSec: z.number().positive(),
    sampleRate: z.number().positive(),
    channelCount: z.union([z.literal(1), z.literal(2)]),
  }).strict()),
  windows: z.array(z.object({
    id,
    segmentId: id,
    contentOriginFileSec: z.number(),
    bodyEndFileSec: z.number(),
    tailEndFileSec: z.number(),
  }).strict()),
  clipWindowIds: z.record(z.string(), id),
  lockedInputsFingerprint: z.string(),
  clipsFingerprintAtFreeze: z.string(),
  vst3: z.array(z.object({ instanceId: id, pluginId: id, bundleFingerprint: id, stateSha256: z.string().optional() }).strict()),
  createdAt: z.number(),
  createdBy: z.string().optional(),
}).strict().superRefine((freeze, context) => {
  const segmentIds = new Set(freeze.segments.map((segment) => segment.id))
  const windowIds = new Set(freeze.windows.map((window) => window.id))

  if (freeze.windows.some((window) => !segmentIds.has(window.segmentId))) {
    context.addIssue({ code: 'custom', message: 'A window names a segment that is not in the freeze.', path: ['windows'] })
  }

  if (Object.values(freeze.clipWindowIds).some((windowId) => !windowIds.has(windowId))) {
    context.addIssue({ code: 'custom', message: 'A clip names a window that is not in the freeze.', path: ['clipWindowIds'] })
  }
})

export const parseTrackFreeze = (value: JsonValue | LocalProjectStoredValue | undefined): TrackFreeze | undefined => {
  const parsed = trackFreezeSchema.safeParse(value)

  return parsed.success ? parsed.data : undefined
}
