import type { ControlActionV1, SnapshotTrackFreeze } from "@daw-browser/control";
import { projectTrackFreezeRow } from "@daw-browser/control-core";
import type { Doc, Id } from "./_generated/dataModel";
import type { DatabaseReader, DatabaseWriter } from "./_generated/server";
import { fail } from "./errors";
import { readTrackFreezeFingerprints } from "./trackFreezeFingerprints";
import { clipFreezeKey } from "./trackFreezeGuards";
import { frozenTrackFreezeRows, isLive, readFreezeRow, segmentAssetProblem } from "./trackFreezes";

type FreezeSetAction = Extract<ControlActionV1, { kind: "track.freeze.set" }>;

type ReadCtx = { db: DatabaseReader };

type WriteCtx = { db: DatabaseWriter };

const readClips = (ctx: ReadCtx, trackId: Id<"tracks">) => (
  ctx.db.query("clips").withIndex("by_track", (query) => query.eq("trackId", trackId)).collect()
);

// The same file shape the client commits through `trackFreezes.commit`.
const rowContent = (freeze: SnapshotTrackFreeze, clips: readonly Doc<"clips">[]) => ({
  freezeId: freeze.id,
  renderedBpm: freeze.renderedBpm,
  renderedWith: freeze.renderedWith,
  segments: freeze.segments.map(({ assetId, ...segment }) => ({ ...segment, assetKey: assetId })),
  windows: freeze.windows,
  clipWindows: clips.flatMap((clip) => {
    const windowId = freeze.clipWindowIds[String(clip._id)];

    return windowId === undefined ? [] : [{ clipKey: clipFreezeKey(clip), windowId }];
  }),
  lockedInputsFingerprint: freeze.fingerprints.lockedInputs,
  clipsFingerprintAtFreeze: freeze.fingerprints.clips,
});

/**
 * Why a `track.freeze.set` cannot commit against the rows as they are now, or undefined when it can: the assets must be unused freeze
 * assets of this project and both fingerprints must match what the server computes for the track.
 * A track the project does not have is left for the planner to report.
 */
export const trackFreezeSetProblem = async (ctx: ReadCtx, projectId: string, action: FreezeSetAction) => {
  if (action.track.source !== "persisted") return undefined;
  const trackId = ctx.db.normalizeId("tracks", action.track.id);
  const track = trackId && await ctx.db.get(trackId);

  if (!track || track.projectId !== projectId) return undefined;
  const existing = await readFreezeRow(ctx, track._id);

  if (existing && existing.state === "rendering" && isLive(existing)) return "This track is being frozen. Wait for the freeze to finish.";

  const assetProblem = await segmentAssetProblem(ctx, projectId, existing?._id, action.segments.map((segment) => ({ assetKey: segment.asset.id })));

  if (assetProblem) return assetProblem;
  const { renderedWith } = action;
  const fingerprints = await readTrackFreezeFingerprints(ctx, track, { sampleRate: renderedWith.sampleRate, tail: renderedWith.tail });

  if (fingerprints.lockedInputsFingerprint !== action.fingerprints.lockedInputs || fingerprints.clipsFingerprint !== action.fingerprints.clips) {
    return "The track changed since this freeze was rendered. Render it again from a fresh snapshot.";
  }

  return undefined;
};

const replaceRow = async (ctx: WriteCtx, trackId: Id<"tracks">, doc: Omit<Doc<"trackFreezes">, "_id" | "_creationTime">) => {
  const existing = await readFreezeRow(ctx, trackId);

  if (existing) await ctx.db.delete(existing._id);
  await ctx.db.insert("trackFreezes", doc);
};

// The freeze was verified in preflight, against the project as the request found it.
export const setControlTrackFreeze = async (
  ctx: WriteCtx,
  input: { projectId: string; actorId: string; trackId: Id<"tracks">; action: FreezeSetAction; changed: boolean },
) => {
  if (!input.changed) return { changed: false };
  const { action } = input;

  const freeze: SnapshotTrackFreeze = {
    id: action.freezeId,
    trackId: String(input.trackId),
    renderedBpm: action.renderedBpm,
    renderedWith: action.renderedWith,
    segments: action.segments.map(({ asset, ...segment }) => ({ ...segment, assetId: asset.id })),
    windows: action.windows,
    clipWindowIds: action.clipWindowIds,
    fingerprints: action.fingerprints,
    vst3: [],
  };

  await replaceRow(ctx, input.trackId, {
    projectId: input.projectId, trackId: input.trackId, state: "frozen", startedBy: input.actorId, createdAt: Date.now(),
    ...rowContent(freeze, await readClips(ctx, input.trackId)),
  });

  return { changed: true };
};

export const clearControlTrackFreeze = async (ctx: WriteCtx, trackId: Id<"tracks">) => {
  const existing = await readFreezeRow(ctx, trackId);

  if (existing?.state !== "frozen") return { changed: false };
  await ctx.db.delete(existing._id);

  return { changed: true };
};

/** The record a freeze action is about to remove or replace, in the shape a recovery keeps it. */
export const captureTrackFreezeRecovery = async (
  ctx: ReadCtx,
  input: { trackId: Id<"tracks">; action: ControlActionV1; changed: boolean },
) => {
  const existing = input.changed ? await readFreezeRow(ctx, input.trackId) : null;
  const [row] = existing ? frozenTrackFreezeRows([existing]) : [];

  if (!row) return null;
  const freeze = projectTrackFreezeRow(row, await readClips(ctx, input.trackId));

  return input.action.kind === "track.freeze.set" ? { trackId: String(input.trackId), freeze, replacedBy: input.action.freezeId } : { trackId: String(input.trackId), freeze };
};

/** Puts a captured record back on its track. The planner has already checked the track is in the state the recovery expects. */
export const restoreControlTrackFreeze = async (
  ctx: WriteCtx,
  input: { projectId: string; actorId: string; trackId: string; freeze: SnapshotTrackFreeze },
) => {
  const trackId = ctx.db.normalizeId("tracks", input.trackId);
  const track = trackId && await ctx.db.get(trackId);

  if (!track || track.projectId !== input.projectId) fail("not-found", "Recovery target track is unavailable.");
  const existing = await readFreezeRow(ctx, track._id);

  const problem = await segmentAssetProblem(ctx, input.projectId, existing?._id, input.freeze.segments.map(({ assetId }) => ({ assetKey: assetId })));

  if (problem) fail("validation", problem);

  await replaceRow(ctx, track._id, {
    projectId: input.projectId, trackId: track._id, state: "frozen", startedBy: input.actorId, createdAt: Date.now(),
    ...rowContent(input.freeze, await readClips(ctx, track._id)),
  });
};
