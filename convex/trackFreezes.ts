import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query } from "./_generated/server";
import type { DatabaseReader, MutationCtx } from "./_generated/server";
import { fail } from "./errors";
import { requireAuthenticatedUserId } from "./identity";
import { normalizeMixerLockState } from "./mixerChannels";
import { requireProjectAccess, requireProjectRole } from "./projectAccess";
import { editProject, requireProjectRow } from "./projectRows";
import { enqueueR2DeleteRows } from "./r2Deletes";
import { deleteSampleRow, findSampleRow } from "./sampleRows";
import { readTrackFreezeFingerprints } from "./trackFreezeFingerprints";
import { flattenClipValidator, flattenSnapshotValidator, flattenTrackRows, restoreFlattenedRows } from "./trackFlatten";
import { trackFreezeRenderedWithValidator, trackFreezeSegmentValidator, trackFreezeWindowValidator } from "./validators";

/** A render that outlives its lease can still commit while nobody has replaced its row; a new begin may replace it. */
const leaseMs = 15 * 60_000;
const maxSegments = 64;

export const listProjectTrackFreezes = async (ctx: { db: DatabaseReader }, projectId: string) => (
  await ctx.db.query("trackFreezes").withIndex("by_room", (query) => query.eq("projectId", projectId)).collect()
);

/** The committed rows, in the shape control snapshots and recoveries read them. A frozen row always carries its record. */
export const frozenTrackFreezeRows = (rows: readonly Doc<"trackFreezes">[]) => rows.flatMap((row) => {
  const { renderedBpm, renderedWith, segments, windows, clipWindows, lockedInputsFingerprint, clipsFingerprintAtFreeze } = row;

  if (row.state !== "frozen" || !renderedBpm || !renderedWith || !segments || !windows || !clipWindows || lockedInputsFingerprint === undefined || clipsFingerprintAtFreeze === undefined) return [];

  return [{ trackId: row.trackId, freezeId: row.freezeId, renderedBpm, renderedWith, segments, windows, clipWindows, lockedInputsFingerprint, clipsFingerprintAtFreeze }];
});

export const isLive = (row: Doc<"trackFreezes">) => row.state === "frozen" || (row.leaseExpiresAt ?? 0) > Date.now();

const readTrackRow = async (ctx: { db: DatabaseReader }, projectId: string, trackId: string) => {
  const normalized = ctx.db.normalizeId("tracks", trackId);
  const track = normalized && await ctx.db.get(normalized);

  if (!track || track.projectId !== projectId) fail("not-found", "Track not found.");

  return track;
};

export const readFreezeRow = (ctx: { db: DatabaseReader }, trackId: Id<"tracks">) => (
  ctx.db.query("trackFreezes").withIndex("by_track", (query) => query.eq("trackId", trackId)).unique()
);

/** Freeze assets nobody references: uploaded by this render's user since it began, in no committed freeze. */
const unreferencedFreezeAssets = async (ctx: { db: DatabaseReader }, row: Doc<"trackFreezes">) => {
  const freezes = await listProjectTrackFreezes(ctx, row.projectId);

  // Another live render by the same user could own those uploads, so nothing can be attributed.
  if (freezes.some((other) => other._id !== row._id && other.state === "rendering" && other.startedBy === row.startedBy && isLive(other))) return [];

  const referenced = new Set(freezes.flatMap((freeze) => freeze.segments?.map((segment) => segment.assetKey) ?? []));

  return (await ctx.db.query("samples").withIndex("by_room", (query) => query.eq("projectId", row.projectId)).take(1_000))
    .filter((sample) => sample.sourceKind === "freeze" && sample.ownerUserId === row.startedBy && sample.createdAt >= row.createdAt && !referenced.has(sample.assetKey));
};

const deleteFreezeAssets = async (ctx: MutationCtx, projectId: string, assets: readonly Doc<"samples">[]) => {
  const { storageNamespace } = await requireProjectRow(ctx, projectId);

  for (const asset of assets) await deleteSampleRow(ctx, { projectId, assetKey: asset.assetKey });
  await enqueueR2DeleteRows(ctx, { projectId, storageNamespace, keys: assets.map((asset) => asset.r2Key), kind: "sample" });
};

const beginResult = (row: Doc<"trackFreezes">) => ({
  freezeId: row.freezeId,
  leaseExpiresAt: row.leaseExpiresAt ?? 0,
  lockedInputsFingerprint: row.lockedInputsFingerprint ?? "",
  clipsFingerprint: row.clipsFingerprintAtFreeze ?? "",
});

/**
 * Starts a render: a leased "rendering" row that refuses other users' device and clip edits on the track.
 * The server fingerprints the inputs now and compares them again at commit. A repeat of the same freezeId returns the same lease.
 */
export const begin = mutation({
  args: { projectId: v.string(), trackId: v.string(), freezeId: v.string(), renderedBpm: v.number(), renderedWith: trackFreezeRenderedWithValidator },
  handler: async (ctx, { projectId, trackId, freezeId, renderedBpm, renderedWith }) => {
    const userId = await requireAuthenticatedUserId(ctx);
    await requireProjectRole(ctx, projectId, userId, ["owner", "editor"]);
    const track = await readTrackRow(ctx, projectId, trackId);
    const existing = await readFreezeRow(ctx, track._id);

    if (existing?.state === "frozen") fail("validation", "This track is already frozen.");

    if (existing && isLive(existing)) {
      if (existing.startedBy === userId && existing.freezeId === freezeId) return beginResult(existing);

      fail("validation", "This track is being frozen. Wait for the freeze to finish.");
    }

    const channel = await ctx.db.query("mixerChannels").withIndex("by_track", (query) => query.eq("trackId", track._id)).unique();
    const lock = normalizeMixerLockState(channel?.lockedBy, channel?.lockedAt);

    if (channel && channel.channelRole !== "track") fail("validation", "Only tracks can be frozen, not groups or returns.");

    if (lock.isLocked && lock.lockedBy !== userId) fail("validation", "This track is locked by another user.");

    if (!await ctx.db.query("clips").withIndex("by_track", (query) => query.eq("trackId", track._id)).first()) fail("validation", "This track has no clips to freeze.");

    if (await ctx.db.query("sidechainRoutes").withIndex("by_target", (query) => query.eq("targetTrackId", track._id)).first()) {
      fail("validation", "A track that receives a sidechain cannot be frozen.");
    }

    if (!Number.isFinite(renderedBpm) || renderedBpm <= 0) fail("invalid-request", "The rendered tempo is invalid.");

    const fingerprints = await readTrackFreezeFingerprints(ctx, track, { sampleRate: renderedWith.sampleRate, tail: renderedWith.tail });
    const now = Date.now();

    if (existing) {
      await deleteFreezeAssets(ctx, projectId, await unreferencedFreezeAssets(ctx, existing));
      await ctx.db.delete(existing._id);
    }

    const id = await ctx.db.insert("trackFreezes", {
      projectId, trackId: track._id, freezeId, state: "rendering", startedBy: userId, leaseExpiresAt: now + leaseMs,
      renderedBpm, renderedWith, lockedInputsFingerprint: fingerprints.lockedInputsFingerprint, clipsFingerprintAtFreeze: fingerprints.clipsFingerprint, createdAt: now,
    });

    const row = await ctx.db.get(id);

    if (!row) throw new Error("Freeze row was not written.");

    return beginResult(row);
  },
});

/** Why these segment assets cannot back the freeze of `rowId`'s track, or undefined when they can. */
export const segmentAssetProblem = async (
  ctx: { db: DatabaseReader },
  projectId: string,
  rowId: Id<"trackFreezes"> | undefined,
  segments: readonly { assetKey: string }[],
) => {
  const inUse = new Set((await listProjectTrackFreezes(ctx, projectId)).flatMap((freeze) => freeze._id === rowId ? [] : freeze.segments?.map((segment) => segment.assetKey) ?? []));

  for (const { assetKey } of segments) {
    const sample = await findSampleRow(ctx, { projectId, assetKey });

    if (!sample) return `Freeze asset ${assetKey} was not uploaded to this project.`;

    if (sample.sourceKind !== "freeze") return `Segment asset ${assetKey} is not a freeze asset.`;

    if (inUse.has(assetKey)) return `Freeze asset ${assetKey} is in use by another freeze.`;
  }

  return undefined;
};

const assertSegmentAssets = async (ctx: MutationCtx, row: Doc<"trackFreezes">, assetKeys: readonly string[]) => {
  const problem = await segmentAssetProblem(ctx, row.projectId, row._id, assetKeys.map((assetKey) => ({ assetKey })));

  if (problem) fail("validation", problem);
};

/** A render may be published only if its assets are this project's unused freeze files and the track still holds the inputs it rendered. */
const assertRenderCurrent = async (ctx: MutationCtx, input: { track: Doc<"tracks">; row: Doc<"trackFreezes">; assetKeys: readonly string[] }) => {
  await assertSegmentAssets(ctx, input.row, input.assetKeys);

  if (!input.row.renderedWith) fail("validation", "Rendering freeze row has no render settings.");

  const fingerprints = await readTrackFreezeFingerprints(ctx, input.track, { sampleRate: input.row.renderedWith.sampleRate, tail: input.row.renderedWith.tail });

  if (fingerprints.lockedInputsFingerprint !== input.row.lockedInputsFingerprint || fingerprints.clipsFingerprint !== input.row.clipsFingerprintAtFreeze) {
    fail("revision-conflict", "The track changed while it was being frozen. Freeze it again.");
  }

  return fingerprints;
};

/**
 * Publishes a finished render in one project edit. The freezeId is the idempotency key: committing it again changes nothing.
 * Refused when another begin replaced the row, or when the track's locked inputs or clips changed since begin.
 */
export const commit = mutation({
  args: {
    projectId: v.string(), trackId: v.string(), freezeId: v.string(),
    segments: v.array(trackFreezeSegmentValidator), windows: v.array(trackFreezeWindowValidator),
    clipWindows: v.array(v.object({ clipKey: v.string(), windowId: v.string() })),
  },
  handler: async (ctx, { projectId, trackId, freezeId, segments, windows, clipWindows }) => {
    const userId = await requireAuthenticatedUserId(ctx);
    await requireProjectRole(ctx, projectId, userId, ["owner", "editor"]);
    const track = await readTrackRow(ctx, projectId, trackId);
    const row = await readFreezeRow(ctx, track._id);

    if (!row || row.freezeId !== freezeId || row.startedBy !== userId) fail("validation", "This freeze was replaced or cancelled. Start it again.");

    if (row.state === "frozen") return { status: "replay" as const };

    const segmentIds = new Set(segments.map((segment) => segment.id));
    const windowIds = new Set(windows.map((window) => window.id));

    if (segments.length < 1 || segments.length > maxSegments || segmentIds.size !== segments.length) fail("validation", `A freeze holds 1 to ${maxSegments} distinct segments.`);

    if (windowIds.size !== windows.length || windows.some((window) => !segmentIds.has(window.segmentId))) fail("validation", "Every window must belong to one segment.");

    const fingerprints = await assertRenderCurrent(ctx, { track, row, assetKeys: segments.map((segment) => segment.assetKey) });

    if (clipWindows.some((entry) => !fingerprints.clipKeys.has(entry.clipKey) || !windowIds.has(entry.windowId))) fail("validation", "Every clip must point at a window of this freeze.");

    await editProject(ctx, projectId, async () => {
      await ctx.db.patch(row._id, { state: "frozen", leaseExpiresAt: undefined, segments, windows, clipWindows });

      return { changed: true };
    });

    return { status: "committed" as const };
  },
});

/**
 * Drops the caller's render and queues R2 deletes for its uploads: the keys it names plus any freeze upload of
 * this render that finished late. A committed freeze is not cancelled, it is unfrozen.
 */
export const cancel = mutation({
  args: { projectId: v.string(), trackId: v.string(), freezeId: v.string(), assetKeys: v.array(v.string()) },
  handler: async (ctx, { projectId, trackId, freezeId, assetKeys }) => {
    const userId = await requireAuthenticatedUserId(ctx);
    await requireProjectRole(ctx, projectId, userId, ["owner", "editor"]);
    const track = await readTrackRow(ctx, projectId, trackId);
    const row = await readFreezeRow(ctx, track._id);

    if (!row || row.freezeId !== freezeId) return { cancelled: false, deletedAssets: 0 };

    if (row.state === "frozen") fail("validation", "A committed freeze cannot be cancelled. Unfreeze the track instead.");

    if (row.startedBy !== userId) fail("validation", "Only the user who started this freeze can cancel it.");

    const referenced = new Set((await listProjectTrackFreezes(ctx, projectId)).flatMap((freeze) => freeze.segments?.map((segment) => segment.assetKey) ?? []));
    const named: Doc<"samples">[] = [];

    for (const assetKey of assetKeys) {
      const sample = await findSampleRow(ctx, { projectId, assetKey });

      if (!sample) continue;

      if (sample.sourceKind !== "freeze" || sample.ownerUserId !== userId) fail("validation", `Asset ${assetKey} is not a freeze upload of yours.`);

      if (referenced.has(assetKey)) fail("validation", `Freeze asset ${assetKey} is in use by a freeze.`);
      named.push(sample);
    }

    const assets = new Map([...named, ...await unreferencedFreezeAssets(ctx, row)].map((sample) => [sample.assetKey, sample]));

    await deleteFreezeAssets(ctx, projectId, [...assets.values()]);
    await ctx.db.delete(row._id);

    return { cancelled: true, deletedAssets: assets.size };
  },
});

/**
 * What a client subscribes to for the badge of each committed freeze: whether an input the freeze baked changed (stale) and
 * whether clips changed since (edited). The result changes with any collaborator's write, so nothing polls.
 */
export const statuses = query({
  args: { projectId: v.string() },
  handler: async (ctx, { projectId }) => {
    const userId = await requireAuthenticatedUserId(ctx);
    await requireProjectAccess(ctx, projectId, userId);

    return (await Promise.all((await listProjectTrackFreezes(ctx, projectId)).map(async (row) => {
      const { renderedWith } = row;
      const track = await ctx.db.get(row.trackId);

      if (row.state !== "frozen" || !renderedWith || !track) return [];
      const current = await readTrackFreezeFingerprints(ctx, track, { sampleRate: renderedWith.sampleRate, tail: renderedWith.tail });

      return [{
        trackId: String(row.trackId),
        stale: current.lockedInputsFingerprint !== row.lockedInputsFingerprint,
        edited: current.clipsFingerprint !== row.clipsFingerprintAtFreeze,
      }];
    }))).flat();
  },
});

/** Any owner or editor may unfreeze, whoever froze the track. The segment assets stay until nothing references them. */
export const unfreeze = mutation({
  args: { projectId: v.string(), trackId: v.string() },
  handler: async (ctx, { projectId, trackId }) => {
    const userId = await requireAuthenticatedUserId(ctx);
    await requireProjectRole(ctx, projectId, userId, ["owner", "editor"]);
    const normalizedTrackId = ctx.db.normalizeId("tracks", trackId);

    if (!normalizedTrackId) return { unfrozen: false };

    const row = await readFreezeRow(ctx, normalizedTrackId);

    if (!row || row.projectId !== projectId) return { unfrozen: false };

    await editProject(ctx, projectId, async () => {
      await ctx.db.delete(row._id);

      return { changed: true };
    });

    return { unfrozen: true };
  },
});

const bounceName = (name: string) => {
  if (name.trim().length === 0) fail("invalid-request", "A bounced track needs a name.");

  return name;
};

/**
 * Flatten Track: the frozen audio becomes the track's ordinary clips and every device goes, in one project edit. Refused when the freeze is not
 * the one the caller read or its locked inputs changed since. Returns what it removed, for the undo that puts it back.
 */
export const flatten = mutation({
  args: { projectId: v.string(), trackId: v.string(), freezeId: v.string(), clips: v.array(flattenClipValidator), name: v.optional(v.string()) },
  handler: async (ctx, { projectId, trackId, freezeId, clips, name }) => {
    const userId = await requireAuthenticatedUserId(ctx);
    await requireProjectRole(ctx, projectId, userId, ["owner", "editor"]);
    const track = await readTrackRow(ctx, projectId, trackId);
    const freeze = await readFreezeRow(ctx, track._id);

    if (!freeze || freeze.state !== "frozen" || freeze.freezeId !== freezeId) fail("validation", "This track is not frozen with the freeze you flattened. Reload the project and try again.");

    if (!freeze.renderedWith) throw new Error("Frozen row has no render settings.");

    const fingerprints = await readTrackFreezeFingerprints(ctx, track, { sampleRate: freeze.renderedWith.sampleRate, tail: freeze.renderedWith.tail });

    if (fingerprints.lockedInputsFingerprint !== freeze.lockedInputsFingerprint) fail("revision-conflict", "The track changed since it was frozen. Unfreeze and freeze it again, then flatten.");

    const { value } = await editProject(ctx, projectId, async () => ({ changed: true, value: await flattenTrackRows(ctx, { userId, track, freeze, assetKeys: (freeze.segments ?? []).map((segment) => segment.assetKey), clips, name: name === undefined ? undefined : bounceName(name) }) }));

    return { before: value };
  },
});


/**
 * Bounce Track in Place, the result: the render's audio becomes the track's clips and every device goes, in one project edit that also
 * removes the leased "rendering" row. Collaborators therefore never see a frozen track. Refused like a commit: a replaced lease, an asset
 * that is not this render's, or inputs that changed since begin.
 */
export const bounce = mutation({
  args: { projectId: v.string(), trackId: v.string(), freezeId: v.string(), assetKeys: v.array(v.string()), clips: v.array(flattenClipValidator), name: v.string() },
  handler: async (ctx, { projectId, trackId, freezeId, assetKeys, clips, name }) => {
    const userId = await requireAuthenticatedUserId(ctx);
    await requireProjectRole(ctx, projectId, userId, ["owner", "editor"]);
    const track = await readTrackRow(ctx, projectId, trackId);
    const row = await readFreezeRow(ctx, track._id);

    if (!row || row.freezeId !== freezeId || row.startedBy !== userId || row.state !== "rendering") fail("validation", "This bounce was replaced or cancelled. Start it again.");

    if (assetKeys.length < 1 || assetKeys.length > maxSegments || new Set(assetKeys).size !== assetKeys.length) fail("validation", `A bounce holds 1 to ${maxSegments} distinct audio files.`);

    await assertRenderCurrent(ctx, { track, row, assetKeys });
    const { value } = await editProject(ctx, projectId, async () => ({ changed: true, value: await flattenTrackRows(ctx, { userId, track, freeze: row, assetKeys, clips, name: bounceName(name) }) }));

    return { before: value };
  },
});

/** Redo of a bounce: puts the kept audio on the track again, with no render and no lease. The audio is still a hidden freeze file after the undo. */
export const rebounce = mutation({
  args: { projectId: v.string(), trackId: v.string(), assetKeys: v.array(v.string()), clips: v.array(flattenClipValidator), name: v.string() },
  handler: async (ctx, { projectId, trackId, assetKeys, clips, name }) => {
    const userId = await requireAuthenticatedUserId(ctx);
    await requireProjectRole(ctx, projectId, userId, ["owner", "editor"]);
    const track = await readTrackRow(ctx, projectId, trackId);

    if (await readFreezeRow(ctx, track._id)) fail("validation", "This track is frozen or being frozen. Wait for it, or unfreeze it, before redoing a bounce.");

    for (const assetKey of assetKeys) {
      if ((await findSampleRow(ctx, { projectId, assetKey }))?.sourceKind !== "freeze") fail("validation", `Asset ${assetKey} is not a kept bounce file.`);
    }

    const { value } = await editProject(ctx, projectId, async () => ({ changed: true, value: await flattenTrackRows(ctx, { userId, track, assetKeys, clips, name: bounceName(name) }) }));

    return { before: value };
  },
});

/** Undo of a flatten: puts back the clips, devices, automation, sidechain routes, freeze and freeze file kind the flatten removed. */
export const unflatten = mutation({
  args: { projectId: v.string(), trackId: v.string(), before: flattenSnapshotValidator },
  handler: async (ctx, { projectId, trackId, before }) => {
    const userId = await requireAuthenticatedUserId(ctx);
    await requireProjectRole(ctx, projectId, userId, ["owner", "editor"]);
    const track = await readTrackRow(ctx, projectId, trackId);

    await editProject(ctx, projectId, async () => {
      await restoreFlattenedRows(ctx, { userId, track, before });

      return { changed: true };
    });

    return { restored: true };
  },
});
