import { z } from 'zod'
import { assetRefSchemaV1, finiteNumberSchema, secondsSchema, stableIdSchema, trackRefSchemaV1 } from './primitives'

export const maxTrackFreezeSegments = 64
export const maxTrackFreezeWindows = 4096

const fingerprintSchema = z.string().min(1).max(256)

const trackFreezeRenderedWithSchema = z.object({
  runtime: z.enum(['desktop', 'browser']),
  timeSignature: z.object({ numerator: z.number().int().positive().max(64), denominator: z.number().int().positive().max(64) }).strict(),
  sampleRate: z.number().int().positive().max(384_000),
  tail: z.object({ thresholdDbfs: finiteNumberSchema, holdSec: secondsSchema, maximumSec: secondsSchema }).strict(),
}).strict()

const trackFreezeWindowSchema = z.object({
  id: stableIdSchema,
  segmentId: stableIdSchema,
  contentOriginFileSec: finiteNumberSchema,
  bodyEndFileSec: secondsSchema,
  tailEndFileSec: secondsSchema,
}).strict()

const trackFreezeFingerprintsSchema = z.object({
  lockedInputs: fingerprintSchema.describe('Fingerprint of the track inputs the freeze locks: devices, automation and sample hashes.'),
  clips: fingerprintSchema.describe('Fingerprint of the track clips at freeze time.'),
}).strict()

const trackFreezeSegmentFields = {
  id: stableIdSchema,
  startSec: finiteNumberSchema,
  durationSec: secondsSchema,
  sampleRate: z.number().int().positive().max(384_000),
  channelCount: z.union([z.literal(1), z.literal(2)]),
}

// Keys are clip IDs from the snapshot; values are window IDs from `windows`.
const clipWindowIdsSchema = z.record(stableIdSchema, stableIdSchema).refine((ids) => Object.keys(ids).length <= maxTrackFreezeWindows, 'Too many clip windows.')

const trackFreezeVst3Schema = z.object({
  instanceId: stableIdSchema,
  pluginId: z.string().min(1).max(256),
  bundleFingerprint: z.string().min(1).max(256),
  stateSha256: z.string().min(1).max(256).optional(),
}).strict()

const trackFreezeBodyFields = {
  renderedBpm: finiteNumberSchema.positive(),
  renderedWith: trackFreezeRenderedWithSchema,
  windows: z.array(trackFreezeWindowSchema).min(1).max(maxTrackFreezeWindows),
  clipWindowIds: clipWindowIdsSchema,
  fingerprints: trackFreezeFingerprintsSchema,
}

export const trackFreezeSetActionSchema = z.object({
  kind: z.literal('track.freeze.set'),
  track: trackRefSchemaV1,
  freezeId: stableIdSchema,
  segments: z.array(z.object({
    ...trackFreezeSegmentFields,
    asset: assetRefSchemaV1.describe('Freeze-kind asset of this project holding the rendered audio.'),
  }).strict()).min(1).max(maxTrackFreezeSegments),
  ...trackFreezeBodyFields,
}).strict().describe('Store the rendered freeze of a track. Preview verifies the track, the freeze assets and both fingerprints.')

export const trackFreezeClearActionSchema = z.object({
  kind: z.literal('track.freeze.clear'),
  track: trackRefSchemaV1,
}).strict().describe('Remove the freeze record of a track. A recovery restores it.')

export const snapshotTrackFreezeSchema = z.object({
  id: stableIdSchema,
  trackId: stableIdSchema,
  segments: z.array(z.object({ ...trackFreezeSegmentFields, assetId: stableIdSchema }).strict()).min(1).max(maxTrackFreezeSegments),
  vst3: z.array(trackFreezeVst3Schema).max(64),
  ...trackFreezeBodyFields,
}).strict()

export type SnapshotTrackFreeze = z.infer<typeof snapshotTrackFreezeSchema>
