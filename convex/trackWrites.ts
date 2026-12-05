import type { Doc, Id } from "./_generated/dataModel";
import type { DatabaseReader } from "./_generated/server";
import { fail } from "./errors";
import { canWriteProject, getProjectRole } from "./projectAccess";

type TrackWriteAccess = {
  owner: Doc<"ownerships">;
  track: Doc<"tracks">;
  projectWriter: boolean;
};

type TrackWriteContext = {
  db: DatabaseReader;
};

async function readTrackWriteAccess(ctx: TrackWriteContext, trackId: Id<"tracks">) {
  const track = await ctx.db.get(trackId);

  if (!track) {
    return {
      owner: null,
      track: null,
    };
  }

  const owners = await ctx.db
    .query("ownerships")
    .withIndex("by_track", (q: any) => q.eq("trackId", trackId))
    .collect();

  return {
    owner: owners[0] ?? null,
    track,
  };
}

export async function getTrackWriteAccess(
  ctx: any,
  trackId: Id<"tracks">,
  userId: string,
): Promise<TrackWriteAccess | null> {
  const access = await readTrackWriteAccess(ctx, trackId);

  if (!access.track || !access.owner) return null;
  const projectWriter = canWriteProject(await getProjectRole(ctx, access.track.projectId, userId));

  if (access.owner.ownerUserId !== userId && !projectWriter) return null;

  return {
    owner: access.owner,
    track: access.track,
    projectWriter,
  };
}

export async function requireTrackOwnerForWrite(
  ctx: any,
  trackId: Id<"tracks">,
  userId: string,
): Promise<TrackWriteAccess> {
  const access = await readTrackWriteAccess(ctx, trackId);

  // Refusals are typed so the shared outbox dead-letters a replayed write instead of retrying it at the head of its queue.
  if (!access.track) fail("not-found", "Track not found.");

  if (!access.owner) fail("forbidden", "Only the track owner can update this track.");

  const projectWriter = canWriteProject(await getProjectRole(ctx, access.track.projectId, userId));

  if (access.owner.ownerUserId !== userId && !projectWriter) fail("forbidden", "Only the track owner can update this track.");

  return {
    owner: access.owner,
    track: access.track,
    projectWriter,
  };
}
