import { z } from 'zod'
import {
  midiClipReadSchema,
  persistedProcessorSnapshotSchema,
  projectLocatorsSchema,
  projectMidiMappingsSchema,
} from '@daw-browser/shared'
import { snapshotTrackFreezeSchema } from './track-freezes'
import { CONTROL_API_VERSION_V1, CONTROL_API_VERSION_V2, controlLimitsV1 } from './versions'
import {
  audioWarpSchema,
  automationPointSchema,
  clipColorSchema,
  clipFadesSnapshotSchema,
  finiteNumberSchema,
  nameSchema,
  projectIdSchema,
  requestDigestSchema,
  secondsSchema,
  stableIdSchema,
  trackRoleSchema,
} from './primitives'

const persistedProcessorTargetSchema = z.union([
  z.object({ trackId: stableIdSchema }).strict(),
  z.object({ master: z.literal(true) }).strict(),
])

const externalProcessorSnapshotSchema = z.object({
  kind: z.literal('external-vst3'),
  params: z.object({
    identity: z.object({
      name: z.string().min(1).max(256),
      vendor: z.string().min(1).max(256),
      classId: z.string().min(1).max(256),
      role: z.enum(['effect', 'instrument']),
    }).strict(),
    bypassed: z.boolean(),
    parameterOverrides: z.record(
      z.string().regex(/^(0|[1-9]\d*)$/),
      finiteNumberSchema.min(0).max(1),
    ).superRefine((overrides, context) => {
      if (Object.keys(overrides).length > 16_384) {
        context.addIssue({ code: 'custom', message: 'External plugin parameter override limit exceeded.' })
      }

      for (const key of Object.keys(overrides)) {
        const id = Number(key)

        if (!Number.isSafeInteger(id) || id > 0xffff_ffff) {
          context.addIssue({ code: 'custom', message: 'External plugin parameter IDs must be unsigned 32-bit integers.' })
        }
      }
    }),
    parameters: z.array(z.object({
      id: z.number().int().min(0).max(0xffff_ffff),
      readOnly: z.boolean(),
    }).strict()).max(16_384).superRefine((parameters, context) => {
      const ids = parameters.map((parameter) => parameter.id)

      if (new Set(ids).size !== ids.length) {
        context.addIssue({ code: 'custom', message: 'External plugin parameter IDs must be unique.' })
      }
    }),
  }).strict(),
}).strict()

const controlProcessorSnapshotSchema = z.union([
  persistedProcessorSnapshotSchema,
  externalProcessorSnapshotSchema,
])

const snapshotTrackSchemaV1 = z.object({
  id: stableIdSchema,
  name: nameSchema,
  index: z.number().int().nonnegative(),
  kind: z.enum(['audio', 'instrument']),
  channelRole: trackRoleSchema,
  groupId: stableIdSchema.optional(),
  volume: finiteNumberSchema,
  muted: z.boolean(),
  soloed: z.boolean(),
  outputTargetId: stableIdSchema.optional(),
  sends: z.array(z.object({ targetTrackId: stableIdSchema, amount: finiteNumberSchema, tap: z.enum(['pre-fx', 'pre-fader', 'post-fader']).optional() }).strict()),
  collapsed: z.boolean(),
  color: clipColorSchema.optional(),
}).strict()

const snapshotTrackSchemaV2 = snapshotTrackSchemaV1.extend({
  pan: finiteNumberSchema.min(-1).max(1).default(0),
}).strict()

export const assetMimeTypeSchema = z.enum([
  "audio/mpeg",
  "audio/wav",
  "audio/x-wav",
  "audio/flac",
  "audio/ogg",
  "audio/mp4",
  "audio/aac",
  "audio/webm",
])

export const assetSourceKindSchema = z.enum(["upload", "url", "recording"])

export const assetFolderSchemaV1 = z.object({
  id: stableIdSchema,
  name: nameSchema,
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
}).strict()

export const assetSnapshotSchemaV1 = z.object({
  id: stableIdSchema,
  name: nameSchema,
  sourceKind: assetSourceKindSchema,
  mimeType: assetMimeTypeSchema,
  sizeBytes: z.number().int().positive().max(controlLimitsV1.maxAssetUploadBytes),
  contentSha256: requestDigestSchema,
  durationSec: secondsSchema.optional(),
  sampleRate: z.number().int().positive().optional(),
  channelCount: z.number().int().positive().max(64).optional(),
  folderId: stableIdSchema.optional(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
}).strict()

export const assetSnapshotSchemaV2 = assetSnapshotSchemaV1.extend({
  sizeBytes: z.number().int().positive().safe(),
}).strict()

export const assetUploadResultSchemaV1 = z.object({
  asset: assetSnapshotSchemaV1,
  idempotencyReplay: z.boolean(),
}).strict()

export const assetFolderResultSchemaV1 = z.object({
  folder: assetFolderSchemaV1,
  applied: z.boolean(),
}).strict()

const snapshotMidiSchemaV1 = z.object({
  wave: z.string(),
  gain: finiteNumberSchema.optional(),
  notes: z.array(z.object({
    beat: finiteNumberSchema,
    length: finiteNumberSchema,
    pitch: finiteNumberSchema,
    velocity: finiteNumberSchema.optional(),
  }).strict()),
}).strict()

const snapshotClipSchemaV1 = z.object({
  id: stableIdSchema, trackId: stableIdSchema, name: nameSchema, startSec: secondsSchema,
  duration: finiteNumberSchema.positive(), gain: finiteNumberSchema.optional(),
  leftPadSec: secondsSchema,
  bufferOffsetSec: secondsSchema,
  midiOffsetBeats: secondsSchema,
  fades: clipFadesSnapshotSchema.optional(),
  color: clipColorSchema.optional(),
  audioWarp: audioWarpSchema.optional(),
  source: z.object({
    assetId: stableIdSchema,
    sourceKind: assetSourceKindSchema,
    durationSec: secondsSchema.optional(),
    sampleRate: z.number().int().positive().optional(),
    channelCount: z.number().int().positive().max(64).optional(),
  }).strict().optional(),
  midi: snapshotMidiSchemaV1.optional(),
}).strict()

export const projectSnapshotSchemaV1 = z.object({
  version: z.literal(CONTROL_API_VERSION_V1),
  project: z.object({
    id: projectIdSchema,
    name: nameSchema,
    revision: z.number().int().nonnegative(),
    tempoBpm: finiteNumberSchema,
    timeSignature: z.object({ numerator: z.number().int().positive(), denominator: z.number().int().positive() }).strict(),
    loop: z.object({ enabled: z.boolean(), startSec: secondsSchema, endSec: secondsSchema }).strict(),
    masterVolume: finiteNumberSchema,
    updatedAt: z.number().int().nonnegative(),
  }).strict(),
  tracks: z.array(snapshotTrackSchemaV1),
  clips: z.array(snapshotClipSchemaV1),
  processors: z.array(z.object({
    id: stableIdSchema,
    target: persistedProcessorTargetSchema,
    instanceId: stableIdSchema.optional(),
    index: z.number().int().nonnegative(),
    processor: controlProcessorSnapshotSchema,
  }).strict()),
  automation: z.array(z.object({
    target: persistedProcessorTargetSchema,
    effectInstanceId: stableIdSchema.optional(),
    parameterId: stableIdSchema,
    enabled: z.boolean(),
    points: z.array(automationPointSchema),
  }).strict()),
  sidechains: z.array(z.object({
    sourceTrackId: stableIdSchema,
    targetTrackId: stableIdSchema,
    effectInstanceId: stableIdSchema,
  }).strict()),
  assets: z.array(assetSnapshotSchemaV1).max(controlLimitsV1.maxAssetsPerSnapshot),
  assetFolders: z.array(assetFolderSchemaV1).max(controlLimitsV1.maxAssetFoldersPerSnapshot),
}).strict()

const snapshotClipSchemaV2 = snapshotClipSchemaV1.extend({
  midi: midiClipReadSchema.optional(),
}).strict()

export const projectSnapshotSchemaV2 = projectSnapshotSchemaV1.extend({
  version: z.literal(CONTROL_API_VERSION_V2),
  tracks: z.array(snapshotTrackSchemaV2),
  clips: z.array(snapshotClipSchemaV2),
  assets: z.array(assetSnapshotSchemaV2).max(controlLimitsV1.maxAssetsPerSnapshot),
  midiMappings: projectMidiMappingsSchema.default([]),
  trackFreezes: z.array(snapshotTrackFreezeSchema).default([]),
  locators: projectLocatorsSchema.default([]),
}).strict()

export const canonicalProjectSnapshotSchema = projectSnapshotSchemaV2

/**
 * A V2 snapshot as it goes over the wire. A project with no locators leaves the field out, because clients from before
 * locators validate the snapshot with a strict schema and would reject the unknown key; the schema defaults it back.
 */
export const projectWireSnapshotV2 = (snapshot: ProjectSnapshotV2): Omit<ProjectSnapshotV2, 'locators'> & Partial<Pick<ProjectSnapshotV2, 'locators'>> => {
  const { locators, ...rest } = snapshot

  return locators.length === 0 ? rest : snapshot
}

export const projectCanonicalProjectSnapshotV1 = (
  snapshot: ProjectSnapshotV2,
): ProjectSnapshotV1 => {
  const { midiMappings: _midiMappings, trackFreezes: _trackFreezes, locators: _locators, ...snapshotV1 } = snapshot

  return projectSnapshotSchemaV1.parse({
    ...snapshotV1,
    version: CONTROL_API_VERSION_V1,
    tracks: snapshot.tracks.map(({ pan: _pan, ...track }) => track),
    clips: snapshot.clips.map((clip) => ({
      ...clip,
      midi: clip.midi === undefined ? undefined : {
        wave: clip.midi.wave,
        gain: clip.midi.gain,
        notes: clip.midi.notes.map(({ beat, length, pitch, velocity }) => ({
          beat,
          length,
          pitch,
          velocity,
        })),
      },
    })),
  })
}

export const projectCanonicalProjectSnapshotV2 = (
  snapshot: ProjectSnapshotV1,
): ProjectSnapshotV2 => projectSnapshotSchemaV2.parse({
  ...snapshot,
  version: CONTROL_API_VERSION_V2,
  tracks: snapshot.tracks.map((track) => ({ ...track, pan: 0 })),
})

export type ProjectSnapshotV1 = z.infer<typeof projectSnapshotSchemaV1>

export type ProjectSnapshotV2 = z.infer<typeof projectSnapshotSchemaV2>

export type AssetSnapshotV1 = z.infer<typeof assetSnapshotSchemaV1>

export type AssetSnapshotV2 = z.infer<typeof assetSnapshotSchemaV2>

export type AssetFolderV1 = z.infer<typeof assetFolderSchemaV1>

export type AssetUploadResultV1 = z.infer<typeof assetUploadResultSchemaV1>

export type CanonicalProjectSnapshot = ProjectSnapshotV2
