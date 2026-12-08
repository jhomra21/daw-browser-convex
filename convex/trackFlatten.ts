import { isMixerAutomationParameter } from "@daw-browser/shared";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { fail } from "./errors";
import { audioWarpValidator, clipFadesValidator } from "./validators";

/** One audio clip a Flatten leaves on the track: what the frozen track plays, as the client derived it. */
export const flattenClipValidator = v.object({
  id: v.string(),
  historyRef: v.optional(v.string()),
  name: v.string(),
  color: v.string(),
  startSec: v.number(),
  duration: v.number(),
  leftPadSec: v.optional(v.number()),
  bufferOffsetSec: v.optional(v.number()),
  sourceAssetKey: v.string(),
  audioWarp: audioWarpValidator,
  fades: v.optional(clipFadesValidator),
});

/**
 * Everything a Flatten removed, as stored. Row bodies are checked by the schema when undo inserts them again, and the ids in
 * them are replaced by the ones of the rows undo creates.
 */
export const flattenSnapshotValidator = v.object({
  trackKind: v.optional(v.string()),
  trackName: v.optional(v.string()),
  // Only a Flatten of a committed freeze has one to put back; a Bounce never made a frozen track.
  freeze: v.optional(v.object({
    freezeId: v.string(), startedBy: v.string(), createdAt: v.number(), renderedBpm: v.optional(v.number()), renderedWith: v.optional(v.any()),
    segments: v.optional(v.any()), windows: v.optional(v.any()), clipWindows: v.optional(v.array(v.object({ clipKey: v.string(), windowId: v.string() }))),
    lockedInputsFingerprint: v.optional(v.string()), clipsFingerprintAtFreeze: v.optional(v.string()),
  })),
  clips: v.array(v.object({ oldId: v.string(), ownerUserId: v.string(), row: v.any() })),
  effects: v.array(v.any()),
  envelopes: v.array(v.any()),
  sidechains: v.array(v.object({ sourceTrackId: v.string(), effectInstanceId: v.string() })),
  assetKinds: v.array(v.object({ assetKey: v.string(), sourceKind: v.string(), name: v.optional(v.string()) })),
});

type FlattenClip = typeof flattenClipValidator.type;

export type FlattenSnapshot = typeof flattenSnapshotValidator.type;

const withoutSystemFields = <Row extends { _id: unknown; _creationTime: number }>({ _id, _creationTime, ...row }: Row) => row;

const clipsOf = (ctx: MutationCtx, trackId: Id<"tracks">) => ctx.db.query("clips").withIndex("by_track", (query) => query.eq("trackId", trackId)).collect();

const deleteClipsOf = async (ctx: MutationCtx, clips: readonly Doc<"clips">[]) => {
  for (const clip of clips) {
    for (const ownership of await ctx.db.query("ownerships").withIndex("by_clip", (query) => query.eq("clipId", clip._id)).collect()) await ctx.db.delete(ownership._id);
    await ctx.db.delete(clip._id);
  }
};

const setAssetKinds = async (ctx: MutationCtx, projectId: string, assetKinds: readonly { assetKey: string; sourceKind: string; name?: string }[]) => {
  for (const { assetKey, sourceKind, name } of assetKinds) {
    const sample = await ctx.db.query("samples").withIndex("by_room_assetKey", (query) => query.eq("projectId", projectId).eq("assetKey", assetKey)).first();

    if (sample) await ctx.db.patch(sample._id, { sourceKind, name: name ?? sample.name });
  }
};

/**
 * Replaces a track's clips by the given audio clips and removes its devices, instrument, arp, device automation, the sidechain routes
 * into it and its freeze row. The audio files turn into recordings so clips may use them, and the track takes `name` when given.
 * Returns what was removed. Undo gets a freeze back only when the row was a committed one: a Bounce flattens its own rendering row.
 */
export const flattenTrackRows = async (ctx: MutationCtx, input: { userId: string; track: Doc<"tracks">; assetKeys: readonly string[]; freeze?: Doc<"trackFreezes">; clips: readonly FlattenClip[]; name?: string }): Promise<FlattenSnapshot> => {
  const { track, freeze } = input;
  const segmentAssetKeys = new Set(input.assetKeys);
  const samples = new Map<string, Doc<"samples">>();

  for (const assetKey of segmentAssetKeys) {
    const sample = await ctx.db.query("samples").withIndex("by_room_assetKey", (query) => query.eq("projectId", track.projectId).eq("assetKey", assetKey)).first();

    if (sample) samples.set(assetKey, sample);
  }

  for (const clip of input.clips) {
    if (!segmentAssetKeys.has(clip.sourceAssetKey) || !samples.has(clip.sourceAssetKey)) fail("validation", `Clip ${clip.id} does not play this track's frozen audio.`);

    if (!Number.isFinite(clip.startSec) || !Number.isFinite(clip.duration) || clip.duration <= 0) fail("invalid-request", `Clip ${clip.id} has an invalid position.`);
  }

  const [oldClips, effects, envelopes, sidechains] = await Promise.all([
    clipsOf(ctx, track._id),
    ctx.db.query("effects").withIndex("by_track", (query) => query.eq("trackId", track._id)).collect(),
    ctx.db.query("automationEnvelopes").withIndex("by_project_track", (query) => query.eq("projectId", track.projectId).eq("trackId", track._id)).collect(),
    ctx.db.query("sidechainRoutes").withIndex("by_target", (query) => query.eq("targetTrackId", track._id)).collect(),
  ]);

  const deviceEnvelopes = envelopes.filter((envelope) => !isMixerAutomationParameter(envelope.parameterId));

  const snapshot: FlattenSnapshot = {
    trackKind: track.kind,
    trackName: track.name,
    freeze: freeze?.state === "frozen" ? {
      freezeId: freeze.freezeId, startedBy: freeze.startedBy, createdAt: freeze.createdAt, renderedBpm: freeze.renderedBpm, renderedWith: freeze.renderedWith,
      segments: freeze.segments, windows: freeze.windows, clipWindows: freeze.clipWindows,
      lockedInputsFingerprint: freeze.lockedInputsFingerprint, clipsFingerprintAtFreeze: freeze.clipsFingerprintAtFreeze,
    } : undefined,
    clips: await Promise.all(oldClips.map(async (clip) => ({
      oldId: String(clip._id),
      ownerUserId: (await ctx.db.query("ownerships").withIndex("by_clip", (query) => query.eq("clipId", clip._id)).first())?.ownerUserId ?? input.userId,
      row: withoutSystemFields(clip),
    }))),
    effects: effects.map(withoutSystemFields),
    envelopes: deviceEnvelopes.map(withoutSystemFields),
    sidechains: sidechains.map((route) => ({ sourceTrackId: String(route.sourceTrackId), effectInstanceId: route.effectInstanceId })),
    assetKinds: [...samples.values()].map((sample) => ({ assetKey: sample.assetKey, sourceKind: sample.sourceKind, name: sample.name })),
  };

  if (freeze) await ctx.db.delete(freeze._id);
  await deleteClipsOf(ctx, oldClips);

  for (const row of [...effects, ...deviceEnvelopes, ...sidechains]) await ctx.db.delete(row._id);
  await ctx.db.patch(track._id, { kind: "audio", name: input.name ?? track.name });
  // A kept render is listed with the project's samples, so it takes the name of the clips that play it instead of the render's file name.
  await setAssetKinds(ctx, track.projectId, [...samples.values()].map((sample) => {
    const clipName = input.clips.find((clip) => clip.sourceAssetKey === sample.assetKey)?.name;

    return { assetKey: sample.assetKey, sourceKind: "recording", name: clipName ? `${clipName}.wav` : undefined };
  }));

  for (const clip of input.clips) {
    const sample = samples.get(clip.sourceAssetKey);

    const clipId = await ctx.db.insert("clips", {
      projectId: track.projectId, trackId: track._id, historyRef: clip.historyRef ?? clip.id, name: clip.name, color: clip.color,
      startSec: clip.startSec, duration: clip.duration, leftPadSec: clip.leftPadSec, bufferOffsetSec: clip.bufferOffsetSec,
      sourceAssetKey: clip.sourceAssetKey, sourceKind: "recording", sourceDurationSec: sample?.duration, sourceSampleRate: sample?.sampleRate, sourceChannelCount: sample?.channelCount,
      audioWarp: clip.audioWarp, fades: clip.fades,
      sampleUrl: `/api/samples/${encodeURIComponent(track.projectId)}/${encodeURIComponent(clip.sourceAssetKey)}`,
    });

    await ctx.db.insert("ownerships", { projectId: track.projectId, ownerUserId: input.userId, clipId });
  }

  return snapshot;
};

/** Puts back what flattenTrackRows removed. The restored clips get new ids, so the freeze names the ones that had no history ref by their new id. */
export const restoreFlattenedRows = async (ctx: MutationCtx, input: { userId: string; track: Doc<"tracks">; before: FlattenSnapshot }) => {
  const { track, before } = input;

  if (await ctx.db.query("trackFreezes").withIndex("by_track", (query) => query.eq("trackId", track._id)).first()) fail("validation", "This track is frozen. Unfreeze it before undoing a flatten.");

  await deleteClipsOf(ctx, await clipsOf(ctx, track._id));

  // A replayed undo of a Bounce finds the devices it already put back; the restore replaces them.
  if (!before.freeze) {
    const [effects, envelopes, sidechains] = await Promise.all([
      ctx.db.query("effects").withIndex("by_track", (query) => query.eq("trackId", track._id)).collect(),
      ctx.db.query("automationEnvelopes").withIndex("by_project_track", (query) => query.eq("projectId", track.projectId).eq("trackId", track._id)).collect(),
      ctx.db.query("sidechainRoutes").withIndex("by_target", (query) => query.eq("targetTrackId", track._id)).collect(),
    ]);

    for (const row of [...effects, ...envelopes.filter((envelope) => envelope.parameterId !== "volume"), ...sidechains]) await ctx.db.delete(row._id);
  }

  const newIdByOldId = new Map<string, string>();

  for (const clip of before.clips) {
    const clipId = await ctx.db.insert("clips", { ...clip.row, projectId: track.projectId, trackId: track._id });
    await ctx.db.insert("ownerships", { projectId: track.projectId, ownerUserId: clip.ownerUserId, clipId });
    newIdByOldId.set(clip.oldId, String(clipId));
  }

  for (const effect of before.effects) await ctx.db.insert("effects", { ...effect, projectId: track.projectId, trackId: track._id });

  for (const envelope of before.envelopes) await ctx.db.insert("automationEnvelopes", { ...envelope, projectId: track.projectId, trackId: track._id });

  for (const route of before.sidechains) {
    const sourceTrackId = ctx.db.normalizeId("tracks", route.sourceTrackId);

    if (sourceTrackId && await ctx.db.get(sourceTrackId)) await ctx.db.insert("sidechainRoutes", { projectId: track.projectId, sourceTrackId, targetTrackId: track._id, effectInstanceId: route.effectInstanceId });
  }

  const { freeze } = before;

  if (freeze) {
    await ctx.db.insert("trackFreezes", {
      ...freeze, projectId: track.projectId, trackId: track._id, state: "frozen",
      clipWindows: freeze.clipWindows?.map((entry) => ({ ...entry, clipKey: newIdByOldId.get(entry.clipKey) ?? entry.clipKey })),
    });
  }

  await ctx.db.patch(track._id, { kind: before.trackKind, name: before.trackName ?? track.name });
  await setAssetKinds(ctx, track.projectId, before.assetKinds);
};
