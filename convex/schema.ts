import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { audioWarpValidator, automationPointValidator, clipFadesValidator, midiValidator, projectManifestValidator, projectMidiMappingSourceValidator, projectMidiMappingTargetValidator, sendTapValidator, trackFreezeRenderedWithValidator, trackFreezeSegmentValidator, trackFreezeWindowValidator } from "./validators";

// Shared collaboration model scoped by a stable projectId.
export default defineSchema({
  tracks: defineTable({
    projectId: v.string(),
    name: v.string(),
    index: v.number(),
    kind: v.optional(v.string()), // 'audio' | 'instrument'
    historyRef: v.optional(v.string()),
    groupId: v.optional(v.id("tracks")),
    collapsed: v.optional(v.boolean()),
    color: v.optional(v.string()),
  })
    .index("by_room", ["projectId"])
    .index("by_room_index", ["projectId", "index"]),

  mixerChannels: defineTable({
    projectId: v.string(),
    trackId: v.id("tracks"),
    volume: v.number(),
    pan: v.optional(v.number()),
    muted: v.optional(v.boolean()),
    soloed: v.optional(v.boolean()),
    lockedBy: v.optional(v.string()),
    lockedAt: v.optional(v.number()),
    channelRole: v.string(),
    outputTargetId: v.optional(v.id("tracks")),
    sends: v.array(v.object({
      targetId: v.id("tracks"),
      amount: v.number(),
      tap: v.optional(sendTapValidator),
    })),
  })
    .index("by_room", ["projectId"])
    .index("by_track", ["trackId"]),

  projectMixerSettings: defineTable({
    projectId: v.string(),
    masterVolume: v.number(),
    updatedAt: v.number(),
  })
    .index("by_room", ["projectId"]),

  clips: defineTable({
    projectId: v.string(),
    trackId: v.id("tracks"),
    historyRef: v.optional(v.string()),
    startSec: v.number(),
    duration: v.number(),
    sourceAssetKey: v.optional(v.string()),
    sourceKind: v.optional(v.string()),
    sourceDurationSec: v.optional(v.number()),
    sourceSampleRate: v.optional(v.number()),
    sourceChannelCount: v.optional(v.number()),
    leftPadSec: v.optional(v.number()),
    bufferOffsetSec: v.optional(v.number()),
    audioWarp: v.optional(audioWarpValidator),
    gain: v.optional(v.number()),
    fades: v.optional(clipFadesValidator),
    color: v.optional(v.string()),
    name: v.optional(v.string()),
    sampleUrl: v.optional(v.string()),
    midi: v.optional(midiValidator),
    midiOffsetBeats: v.optional(v.number()),
  })
    .index("by_room", ["projectId"])
    .index("by_track", ["trackId"]),

  samples: defineTable({
    projectId: v.string(),
    assetKey: v.string(),
    sourceKind: v.string(),
    name: v.string(),
    mimeType: v.string(),
    sizeBytes: v.number(),
    contentSha256: v.string(),
    r2Key: v.string(),
    duration: v.optional(v.number()),
    sampleRate: v.optional(v.number()),
    channelCount: v.optional(v.number()),
    ownerUserId: v.string(),
    folderId: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_room", ["projectId"])
    .index("by_room_assetKey", ["projectId", "assetKey"])
    .index("by_room_folder", ["projectId", "folderId"]),

  assetFolders: defineTable({
    projectId: v.string(),
    name: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_project", ["projectId"]),

  assetUploadReceipts: defineTable({
    projectId: v.string(),
    actorUserId: v.string(),
    idempotencyKey: v.string(),
    contentSha256: v.string(),
    assetKey: v.string(),
    r2Key: v.string(),
    semanticDigest: v.string(),
    status: v.union(v.literal("pending"), v.literal("completed"), v.literal("failed")),
    mimeType: v.string(),
    sizeBytes: v.number(),
    durationSec: v.optional(v.number()),
    sampleRate: v.optional(v.number()),
    channelCount: v.optional(v.number()),
    name: v.string(),
    folderId: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
    completedAt: v.optional(v.number()),
    attempts: v.number(),
    transport: v.optional(v.union(v.literal("multipart"), v.literal("resumable"))),
    // Becomes the sample's sourceKind at finalize; absent = "upload".
    assetKind: v.optional(v.literal("freeze")),
    sessionId: v.optional(v.string()),
    multipartUploadId: v.optional(v.string()),
  })
    .index("by_project_actor_idempotency", ["projectId", "actorUserId", "idempotencyKey"])
    .index("by_project_status_updatedAt", ["projectId", "status", "updatedAt"])
    .index("by_status_updatedAt", ["status", "updatedAt"])
    .index("by_asset", ["projectId", "assetKey"])
    .index("by_session", ["sessionId"])
    .index("by_project_folder_status", ["projectId", "folderId", "status"]),

  assetUploadSessions: defineTable({
    sessionId: v.string(),
    projectId: v.string(),
    actorUserId: v.string(),
    idempotencyKey: v.string(),
    contentSha256: v.string(),
    assetKey: v.string(),
    r2Key: v.string(),
    multipartUploadId: v.string(),
    name: v.string(),
    mimeType: v.string(),
    sizeBytes: v.number(),
    partSizeBytes: v.number(),
    partCount: v.number(),
    acceptedBytes: v.number(),
    status: v.union(
      v.literal("uploading"), v.literal("completing"), v.literal("completed"),
      v.literal("verifying"), v.literal("finalizing"),
      v.literal("aborted"), v.literal("failed"),
    ),
    completionToken: v.optional(v.string()),
    leaseToken: v.optional(v.string()),
    leaseExpiresAt: v.optional(v.number()),
    expiresAt: v.number(),
    verificationOffsetBytes: v.optional(v.number()),
    verificationState: v.optional(v.object({
      words: v.array(v.number()),
      totalBytes: v.number(),
      tail: v.array(v.number()),
    })),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_project_actor_idempotency", ["projectId", "actorUserId", "idempotencyKey"])
    .index("by_session", ["sessionId"])
    .index("by_project_asset", ["projectId", "assetKey"])
    .index("by_project_status", ["projectId", "status"])
    .index("by_status_expiresAt", ["status", "expiresAt"]),

  assetUploadParts: defineTable({
    projectId: v.string(),
    assetKey: v.string(),
    multipartUploadId: v.string(),
    partNumber: v.number(),
    etag: v.string(),
    sizeBytes: v.number(),
    sessionId: v.optional(v.string()),
    status: v.optional(v.union(v.literal("claimed"), v.literal("accepted"))),
    leaseToken: v.optional(v.string()),
    leaseExpiresAt: v.optional(v.number()),
    attempts: v.optional(v.number()),
    nextAttemptAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_upload_part", ["projectId", "assetKey", "multipartUploadId", "partNumber"])
    .index("by_upload", ["projectId", "assetKey", "multipartUploadId"]),

  projects: defineTable({
    projectId: v.string(),
    storageNamespace: v.string(),
    ownerUserId: v.string(),
    name: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
    revision: v.number(),
    tempoBpm: v.number(),
    timeSignatureNumerator: v.number(),
    timeSignatureDenominator: v.number(),
    loopEnabled: v.boolean(),
    loopStartSec: v.number(),
    loopEndSec: v.number(),
    deletionPendingAt: v.optional(v.number()),
    // Set while a Move to cloud is still building this project, cleared once its verify passes. The project is not listed and cannot be shared meanwhile.
    importPendingAt: v.optional(v.number()),
    // Set once the clip MIDI mappings moved into `midiMappings`, so the migration runs once.
    midiMappingsMigratedAt: v.optional(v.number()),
  })
    .index("by_owner", ["ownerUserId"])
    .index("by_room", ["projectId"])
    .index("by_room_createdAt", ["projectId", "createdAt"])
    .index("by_room_owner", ["projectId", "ownerUserId"]),

  ownerships: defineTable({
    projectId: v.string(),
    ownerUserId: v.string(),
    role: v.optional(v.union(v.literal("owner"), v.literal("editor"), v.literal("viewer"))),
    clipId: v.optional(v.id("clips")),
    trackId: v.optional(v.id("tracks")),
  })
    .index("by_clip", ["clipId"])
    .index("by_track", ["trackId"])
    .index("by_room", ["projectId"])
    .index("by_owner", ["ownerUserId"])
    .index("by_owner_project_marker", ["ownerUserId", "trackId", "clipId"])
    .index("by_room_owner", ["projectId", "ownerUserId"]),

  shareInvites: defineTable({
    projectId: v.string(),
    role: v.union(v.literal("editor"), v.literal("viewer")),
    token: v.string(),
    createdBy: v.string(),
    revokedAt: v.optional(v.number()),
    expiresAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_token", ["token"])
    .index("by_room", ["projectId"]),

  cloudBackups: defineTable({
    projectId: v.string(),
    ownerUserId: v.string(),
    manifest: projectManifestValidator,
    manifestVersion: v.string(),
    updatedAt: v.number(),
    manifestUpdatedAt: v.number(),
    entityCount: v.number(),
    assetCount: v.number(),
  })
    .index("by_room", ["projectId"])
    .index("by_room_updatedAt", ["projectId", "updatedAt"])
    .index("by_room_owner", ["projectId", "ownerUserId"]),

  r2DeleteQueue: defineTable({
    projectId: v.string(),
    r2Key: v.string(),
    kind: v.union(
      v.literal("backup-asset"), v.literal("sample"), v.literal("export"),
      v.literal("multipart-abort"), v.literal("project-prefix"),
    ),
    multipartUploadId: v.optional(v.string()),
    attempts: v.number(),
    nextAttemptAt: v.number(),
    status: v.union(v.literal("pending"), v.literal("claimed"), v.literal("deleted")),
    claimedAt: v.optional(v.number()),
    claimToken: v.optional(v.string()),
    deletedAt: v.optional(v.number()),
    lastError: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_key", ["r2Key"])
    .index("by_multipart", ["projectId", "r2Key", "multipartUploadId"])
    .index("by_status_due", ["status", "nextAttemptAt"])
    .index("by_status_claimedAt", ["status", "claimedAt"])
    .index("by_room", ["projectId"])
    .index("by_room_status_due", ["projectId", "status", "nextAttemptAt"])
    .index("by_room_kind_status_due", ["projectId", "kind", "status", "nextAttemptAt"])
    .index("by_room_kind_claimedAt", ["projectId", "kind", "status", "claimedAt"]),

  sharedOperationResults: defineTable({
    projectId: v.string(),
    userId: v.string(),
    operationId: v.string(),
    result: v.any(),
    createdAt: v.number(),
  })
    .index("by_room_user_operation", ["projectId", "userId", "operationId"]),

  clipDeletionRecoveries: defineTable({
    projectId: v.string(),
    actorUserId: v.string(),
    sourceClipId: v.string(),
    deleteOperationId: v.string(),
    payload: v.any(),
    payloadDigest: v.string(),
    createdAt: v.number(),
    expiresAt: v.number(),
    consumedAt: v.optional(v.number()),
    restoredClipId: v.optional(v.string()),
  })
    .index("by_project_actor_source", ["projectId", "actorUserId", "sourceClipId"])
    .index("by_project_expiresAt", ["projectId", "expiresAt"])
    .index("by_project_createdAt", ["projectId", "createdAt"]),

  clipDeletionRecoveryReceipts: defineTable({
    projectId: v.string(),
    actorUserId: v.string(),
    recoveryId: v.string(),
    restoredClipId: v.string(),
    createdAt: v.number(),
    expiresAt: v.number(),
  })
    .index("by_recovery", ["recoveryId"])
    .index("by_project_createdAt", ["projectId", "createdAt"]),

  controlCommits: defineTable({
    projectId: v.string(),
    apiVersion: v.literal("v1"),
    actorSubject: v.string(),
    actorIssuer: v.optional(v.string()),
    actorTokenIdentifier: v.optional(v.string()),
    actorRole: v.union(v.literal("owner"), v.literal("editor"), v.literal("viewer")),
    idempotencyKey: v.string(),
    requestDigest: v.string(),
    semanticRequest: v.string(),
    priorRevision: v.number(),
    finalRevision: v.number(),
    applied: v.boolean(),
    result: v.any(),
    createdAt: v.number(),
    status: v.literal("completed"),
  })
    .index("by_project_actor_idempotency", ["projectId", "actorSubject", "idempotencyKey"])
    .index("by_project_createdAt", ["projectId", "createdAt"]),

  controlApprovals: defineTable({
    projectId: v.string(),
    actorSubject: v.string(),
    requestDigest: v.string(),
    baseRevision: v.number(),
    actionIndexes: v.array(v.number()),
    tokenHash: v.string(),
    createdAt: v.number(),
    expiresAt: v.number(),
    consumedAt: v.optional(v.number()),
  })
    .index("by_tokenHash", ["tokenHash"])
    .index("by_project_actor_createdAt", ["projectId", "actorSubject", "createdAt"])
    .index("by_project", ["projectId"])
    .index("by_project_createdAt", ["projectId", "createdAt"])
    .index("by_project_expiresAt", ["projectId", "expiresAt"]),

  controlRecoveries: defineTable({
    projectId: v.string(),
    actorSubject: v.string(),
    sourceCommitId: v.optional(v.id("controlCommits")),
    sourceActionIndex: v.number(),
    kind: v.union(
      v.literal("clip.delete"),
      v.literal("effect.remove"),
      v.literal("instrument.remove"),
      v.literal("arpeggiator.remove"),
      v.literal("automation.delete"),
      v.literal("sidechain.remove"),
      v.literal("asset.delete"),
      v.literal("track.delete"),
      v.literal("track.ungroup"),
      v.literal("timeline.range.delete"),
      v.literal("track.freeze.set"),
      v.literal("track.freeze.clear"),
      v.literal("locator.remove"),
    ),
    payload: v.string(),
    payloadHash: v.string(),
    impact: v.object({
      tracks: v.optional(v.number()),
      clips: v.number(),
      processors: v.number(),
      automation: v.number(),
      sidechains: v.number(),
      assets: v.number(),
    }),
    createdAt: v.number(),
    expiresAt: v.number(),
    consumedAt: v.optional(v.number()),
  })
    .index("by_project_createdAt", ["projectId", "createdAt"])
    .index("by_project_actor_createdAt", ["projectId", "actorSubject", "createdAt"])
    .index("by_project_expiresAt", ["projectId", "expiresAt"]),

  effects: defineTable({
    projectId: v.string(),
    targetType: v.string(),
    trackId: v.optional(v.id("tracks")),
    index: v.number(),
    type: v.string(),
    instanceId: v.optional(v.string()),
    params: v.any(),
    // Version of the params shape for this row's effect, instrument or arpeggiator kind; absent = 1.
    paramsVersion: v.optional(v.number()),
    createdAt: v.number(),
    // Project revision of the transaction that last wrote this row. Rows written before stamping have none.
    revision: v.optional(v.number()),
  })
    .index("by_track", ["trackId"])
    .index("by_room", ["projectId"])
    .index("by_room_target", ["projectId", "targetType"])
    .index("by_track_order", ["trackId", "index"]),

  sidechainRoutes: defineTable({
    projectId: v.string(),
    sourceTrackId: v.id("tracks"),
    targetTrackId: v.id("tracks"),
    effectInstanceId: v.string(),
  })
    .index("by_room", ["projectId"])
    .index("by_source", ["sourceTrackId"])
    .index("by_target", ["targetTrackId"])
    .index("by_room_target_effect", ["projectId", "targetTrackId", "effectInstanceId"]),

  // Project-wide MIDI mappings. The target track is a plain string so a mapping outlives a deleted track.
  midiMappings: defineTable({
    projectId: v.string(),
    mappingId: v.string(),
    source: projectMidiMappingSourceValidator,
    target: projectMidiMappingTargetValidator,
    outputMin: v.number(),
    outputMax: v.number(),
    updatedAt: v.number(),
  })
    .index("by_project", ["projectId"])
    .index("by_project_mapping", ["projectId", "mappingId"]),

  // Named points in project time. Locators only move the playhead.
  locators: defineTable({
    projectId: v.string(),
    locatorId: v.string(),
    timeSec: v.number(),
    name: v.optional(v.string()),
    updatedAt: v.number(),
  })
    .index("by_project", ["projectId"])
    .index("by_project_locator", ["projectId", "locatorId"]),

  // One row per frozen (or rendering) track. The freeze model lives in packages/timeline-core/src/track-freeze.ts.
  trackFreezes: defineTable({
    projectId: v.string(),
    trackId: v.id("tracks"),
    freezeId: v.string(),
    state: v.union(v.literal("rendering"), v.literal("frozen")),
    startedBy: v.string(),
    // A rendering row stops blocking edits once its lease has passed.
    leaseExpiresAt: v.optional(v.number()),
    renderedBpm: v.optional(v.number()),
    renderedWith: v.optional(trackFreezeRenderedWithValidator),
    segments: v.optional(v.array(trackFreezeSegmentValidator)),
    windows: v.optional(v.array(trackFreezeWindowValidator)),
    // Pairs, not a record: Convex objects hold at most 1024 fields and a track can hold more clips.
    clipWindows: v.optional(v.array(v.object({ clipKey: v.string(), windowId: v.string() }))),
    lockedInputsFingerprint: v.optional(v.string()),
    clipsFingerprintAtFreeze: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_room", ["projectId"])
    .index("by_track", ["trackId"]),

  automationEnvelopes: defineTable({
    projectId: v.string(),
    targetKind: v.union(v.literal("track"), v.literal("master")),
    trackId: v.optional(v.id("tracks")),
    effectInstanceId: v.optional(v.string()),
    targetKey: v.string(),
    parameterId: v.string(),
    enabled: v.boolean(),
    points: v.array(automationPointValidator),
    // Version of the effect or instrument kind whose parameter units the point values are in; absent = 1. Unset for mixer lanes.
    valuesVersion: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index("by_project", ["projectId"])
    .index("by_project_track", ["projectId", "trackId"])
    .index("by_project_target_key", ["projectId", "targetKey"]),

  projectMessages: defineTable({
    projectId: v.string(),
    senderUserId: v.string(),
    content: v.string(),
    createdAt: v.number(),
    senderName: v.optional(v.string()),
    kind: v.optional(v.string()),
  })
    .index("by_room", ["projectId"])
    .index("by_room_createdAt", ["projectId", "createdAt"]),

  exports: defineTable({
    projectId: v.string(),
    name: v.string(),
    url: v.string(),
    r2Key: v.string(),
    format: v.string(),
    duration: v.optional(v.number()),
    sampleRate: v.optional(v.number()),
    sizeBytes: v.optional(v.number()),
    createdAt: v.number(),
    createdBy: v.string(),
  })
    .index("by_room_createdAt", ["projectId", "createdAt"])
    .index("by_room", ["projectId"])
});
