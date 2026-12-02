import { planLegacyMidiMappingMigration } from "@daw-browser/control-core";
import { v } from "convex/values";
import { mutation } from "./_generated/server";
import { readProjectControlSnapshotV2 } from "./controlSnapshot";
import { requireAuthenticatedUserId } from "./identity";
import { setMidiMappingRow } from "./midiMappings";
import { requireProjectRow, withProjectEdit } from "./projectRows";

/**
 * Owner-run, once per project: moves the clip mappings into `midiMappings` and empties the clips' own lists in one
 * revision. The plan is computed before any write, so a failure leaves the project and its marker untouched.
 */
export const migrateLegacy = mutation({
  args: { projectId: v.string() },
  returns: v.object({ status: v.union(v.literal("migrated"), v.literal("already-migrated"), v.literal("not-owner")) }),
  handler: async (ctx, { projectId }) => {
    const userId = await requireAuthenticatedUserId(ctx);
    const project = await requireProjectRow(ctx, projectId);

    if (project.ownerUserId !== userId) return { status: "not-owner" as const };

    if (project.midiMappingsMigratedAt !== undefined) return { status: "already-migrated" as const };

    const plan = planLegacyMidiMappingMigration(await readProjectControlSnapshotV2(ctx, projectId));

    await withProjectEdit(ctx, projectId, async (edit) => {
      if (plan.migratedClipIds.length > 0) edit.stamp();

      for (const mapping of plan.midiMappings) await setMidiMappingRow(ctx, projectId, mapping);

      for (const id of plan.migratedClipIds) {
        const clipId = ctx.db.normalizeId("clips", id);
        const clip = clipId === null ? null : await ctx.db.get(clipId);

        if (clipId !== null && clip?.midi) await ctx.db.patch(clipId, { midi: { ...clip.midi, mappings: [] } });
      }

      await ctx.db.patch(project._id, { midiMappingsMigratedAt: Date.now() });
    });

    return { status: "migrated" as const };
  },
});
