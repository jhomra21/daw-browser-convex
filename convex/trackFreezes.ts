import { v } from "convex/values";
import { mutation } from "./_generated/server";
import type { DatabaseReader } from "./_generated/server";
import { requireAuthenticatedUserId } from "./identity";
import { requireProjectRole } from "./projectAccess";
import { editProject } from "./projectRows";

export const listProjectTrackFreezes = async (ctx: { db: DatabaseReader }, projectId: string) => (
  await ctx.db.query("trackFreezes").withIndex("by_room", (query) => query.eq("projectId", projectId)).collect()
);

/** Any owner or editor may unfreeze, whoever froze the track. The segment assets stay until nothing references them. */
export const unfreeze = mutation({
  args: { projectId: v.string(), trackId: v.string() },
  handler: async (ctx, { projectId, trackId }) => {
    const userId = await requireAuthenticatedUserId(ctx);
    await requireProjectRole(ctx, projectId, userId, ["owner", "editor"]);
    const normalizedTrackId = ctx.db.normalizeId("tracks", trackId);

    if (!normalizedTrackId) return { unfrozen: false };

    const row = await ctx.db.query("trackFreezes").withIndex("by_track", (query) => query.eq("trackId", normalizedTrackId)).unique();

    if (!row || row.projectId !== projectId) return { unfrozen: false };

    await editProject(ctx, projectId, async () => {
      await ctx.db.delete(row._id);

      return { changed: true };
    });

    return { unfrozen: true };
  },
});
