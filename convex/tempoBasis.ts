import type { MutationCtx } from "./_generated/server";
import { MAX_BPM, MIN_BPM } from "@daw-browser/timeline-core/project-defaults";
import { retempoSeconds } from "@daw-browser/timeline-core/retempo";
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

// Seconds made at `basisTempoBpm`, as the project holds them now. Reads the project once, for a batch of seconds.
export const secondsAtProjectTempo = async (
  ctx: MutationCtx,
  projectId: string,
  basisTempoBpm: number | undefined,
) => {
  const targetTempoBpm = await tempoToConvertTo(ctx, projectId, basisTempoBpm);

  return (seconds: number) => (
    targetTempoBpm === undefined || basisTempoBpm === undefined ? seconds : retempoSeconds(seconds, basisTempoBpm, targetTempoBpm)
  );
};
