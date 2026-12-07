import type { MutationCtx } from "./_generated/server";
import { MAX_BPM, MIN_BPM } from "@daw-browser/timeline-core/project-defaults";
import { retempoClip, retempoSeconds } from "@daw-browser/timeline-core/retempo";
import type { Clip } from "@daw-browser/timeline-core/types";
import { fail } from "./errors";

export const projectTempoBpm = async (ctx: MutationCtx, projectId: string) => (
  await ctx.db.query("projects").withIndex("by_room", (q) => q.eq("projectId", projectId)).unique()
)?.tempoBpm;

export const tempoToConvertTo = async (
  ctx: MutationCtx,
  projectId: string,
  basisTempoBpm: number | undefined,
) => {
  if (basisTempoBpm === undefined) return undefined;

  if (!Number.isInteger(basisTempoBpm) || basisTempoBpm < MIN_BPM || basisTempoBpm > MAX_BPM) {
    fail("validation", `Basis tempo must be an integer from ${MIN_BPM} to ${MAX_BPM} BPM.`);
  }

  const tempoBpm = await projectTempoBpm(ctx, projectId);

  return tempoBpm !== undefined && tempoBpm !== basisTempoBpm ? tempoBpm : undefined;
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

// A clip restored from a deletion made at `deletedAtBpm`: its start and, for a clip that follows beats, its length, as the
// project holds them now. A recovery from before the tempo was recorded has no tempo and comes back as it was.
export const restoredTimingAtProjectTempo = async (
  ctx: MutationCtx,
  clip: Pick<Clip, "startSec" | "duration" | "leftPadSec" | "audioWarp" | "midi" | "fades"> & { projectId: string },
  deletedAtBpm: number | undefined,
) => {
  const targetTempoBpm = await tempoToConvertTo(ctx, clip.projectId, deletedAtBpm);

  return targetTempoBpm === undefined || deletedAtBpm === undefined ? {} : retempoClip(clip, deletedAtBpm, targetTempoBpm);
};
