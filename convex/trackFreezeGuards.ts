import { classifyFrozenEdit, type FrozenEdit } from "@daw-browser/control-core";
import type { Doc, Id } from "./_generated/dataModel";
import type { DatabaseReader, DatabaseWriter, MutationCtx } from "./_generated/server";
import { fail } from "./errors";

type FreezeReadCtx = { db: DatabaseReader };

/** Where the window of a clip created on a frozen track comes from: a clip being split or copied, or a window of a deleted clip being restored. */
export type FrozenWindowSource = { clipKey?: string; windowId?: string };

const renderingMessage = "This track is being frozen. Wait for the freeze to finish.";
const deviceMessage = "This track is frozen. Unfreeze it to edit its devices.";
const clipSettingMessage = "This track is frozen. Unfreeze it to change clip gain, fades, warp, source or MIDI notes.";
const windowlessMessage = "This track is frozen. Only copies of its own clips can be added to it.";

/** The freeze that locks a track now: a frozen track, or a render whose lease has not run out. */
export const readActiveTrackFreeze = async (ctx: FreezeReadCtx, trackId: Id<"tracks">) => {
  const row = await ctx.db.query("trackFreezes").withIndex("by_track", (query) => query.eq("trackId", trackId)).unique();

  if (!row || (row.state === "rendering" && (row.leaseExpiresAt ?? 0) <= Date.now())) return null;

  return row;
};

const clipWindowIds = (row: Doc<"trackFreezes">) => Object.fromEntries((row.clipWindows ?? []).map((entry) => [entry.clipKey, entry.windowId]));

/** Refuses every device, instrument, device-automation and sidechain-target write on a frozen or rendering track. */
export const guardFrozenDevices = async (ctx: FreezeReadCtx, trackId: Id<"tracks"> | undefined) => {
  const freeze = trackId && await readActiveTrackFreeze(ctx, trackId);

  if (freeze) fail("validation", freeze.state === "rendering" ? renderingMessage : deviceMessage);
};

/** Mixer-owned automation (volume) stays editable on a frozen track; every other lane belongs to a device. */
export const guardFrozenDeviceAutomation = async (ctx: FreezeReadCtx, trackId: Id<"tracks"> | undefined, parameterId: string) => {
  if (parameterId !== "volume") await guardFrozenDevices(ctx, trackId);
};

/** Applies the frozen-edit classifier to a clip edit. Returns the window a new clip must join, when the edit creates one. */
export const guardFrozenClipEdit = async (ctx: FreezeReadCtx, trackId: Id<"tracks">, edit: FrozenEdit) => {
  const freeze = await readActiveTrackFreeze(ctx, trackId);

  if (!freeze) return undefined;

  if (freeze.state === "rendering") return edit.kind === "clip-cosmetic" || edit.kind === "mixer" ? undefined : fail("validation", renderingMessage);

  const verdict = classifyFrozenEdit({ clipWindowIds: clipWindowIds(freeze) }, edit);

  if (verdict.outcome === "allowed") return undefined;

  if (verdict.outcome === "needs-window") return clipWindowIds(freeze)[verdict.sourceKey];

  return fail("validation", verdict.reason === "locked-device" ? deviceMessage : verdict.reason === "locked-clip-setting" ? clipSettingMessage : windowlessMessage);
};

/** A clip moving between tracks: it may leave a frozen track, and may not enter one. */
export const guardFrozenClipMove = async (ctx: FreezeReadCtx, fromTrackId: Id<"tracks">, toTrackId: Id<"tracks">) => {
  if (fromTrackId === toTrackId) return await guardFrozenClipEdit(ctx, fromTrackId, { kind: "clip-move" });

  await guardFrozenClipEdit(ctx, fromTrackId, { kind: "clip-move-out" });
  await guardFrozenClipEdit(ctx, toTrackId, { kind: "clip-move-in" });
};

/** The window a clip created on this track joins, or undefined on a track that is not frozen. Refuses a clip that has no window to join. */
export const frozenWindowForNewClip = async (ctx: FreezeReadCtx, trackId: Id<"tracks">, source: FrozenWindowSource = {}) => {
  if (source.windowId !== undefined) {
    const freeze = await readActiveTrackFreeze(ctx, trackId);

    if (!freeze) return undefined;

    if (freeze.state === "rendering") return fail("validation", renderingMessage);

    return (freeze.windows ?? []).some((window) => window.id === source.windowId) ? source.windowId : fail("validation", windowlessMessage);
  }

  return await guardFrozenClipEdit(ctx, trackId, { kind: "clip-create", freezeSourceClipKey: source.clipKey });
};

/** The key a freeze stores a clip under. It matches the client's trackFreezeClipKey, so a restore that keeps the historyRef keeps the window. */
export const clipFreezeKey = (clip: Pick<Doc<"clips">, "_id" | "historyRef">) => clip.historyRef ?? String(clip._id);

export const assignClipWindow = async (ctx: { db: DatabaseWriter }, trackId: Id<"tracks">, clipId: Id<"clips">, windowId: string) => {
  const freeze = await readActiveTrackFreeze(ctx, trackId);
  const clip = freeze && await ctx.db.get(clipId);

  if (freeze && clip) await ctx.db.patch(freeze._id, { clipWindows: [...(freeze.clipWindows ?? []), { clipKey: clipFreezeKey(clip), windowId }] });
};

/** The window a clip plays, so a delete can carry it into the recovery that restores the clip. */
export const frozenWindowOfClip = async (ctx: FreezeReadCtx, clip: Doc<"clips">) => {
  const freeze = await readActiveTrackFreeze(ctx, clip.trackId);
  const key = clipFreezeKey(clip);

  return freeze?.clipWindows?.find((entry) => entry.clipKey === key)?.windowId;
};

/** A freeze keeps its segment assets alive. */
export const assertAssetNotFrozen = async (ctx: FreezeReadCtx, projectId: string, assetKey: string) => {
  const freezes = await ctx.db.query("trackFreezes").withIndex("by_room", (query) => query.eq("projectId", projectId)).collect();

  if (freezes.some((freeze) => freeze.segments?.some((segment) => segment.assetKey === assetKey))) {
    fail("validation", "Assets used by a frozen track cannot be deleted. Unfreeze the track first.");
  }
};

export const deleteTrackFreezeRows = async (ctx: MutationCtx, trackIds: readonly Id<"tracks">[]) => {
  for (const trackId of trackIds) {
    const row = await ctx.db.query("trackFreezes").withIndex("by_track", (query) => query.eq("trackId", trackId)).unique();

    if (row) await ctx.db.delete(row._id);
  }
};
