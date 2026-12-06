import type { MutationCtx } from "./_generated/server";
import { MAX_BPM, MIN_BPM } from "@daw-browser/timeline-core/project-defaults";
import { fail } from "./errors";

export const tempoToConvertTo = async (
  ctx: MutationCtx,
  projectId: string,
  basisTempoBpm: number | undefined,
) => {
  if (basisTempoBpm === undefined) return undefined;

  if (!Number.isInteger(basisTempoBpm) || basisTempoBpm < MIN_BPM || basisTempoBpm > MAX_BPM) {
    fail("validation", `Basis tempo must be an integer from ${MIN_BPM} to ${MAX_BPM} BPM.`);
  }

  const project = await ctx.db.query("projects")
    .withIndex("by_room", (q) => q.eq("projectId", projectId))
    .unique();

  return project && project.tempoBpm !== basisTempoBpm ? project.tempoBpm : undefined;
};
