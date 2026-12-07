import { expect, test } from "bun:test";
import { convexTest } from "convex-test";

import { api } from "./_generated/api";
import schema from "./schema";

const modules = {
  "./_generated/api.ts": () => import("./_generated/api"),
  "./clips.ts": () => import("./clips"),
  "./clipSectionEdit.ts": () => import("./clipSectionEdit"),
  "./projects.ts": () => import("./projects"),
};

const owner = "owner-1";

// A midi clip and an unwarped audio clip at 4s..6s on a project at 120 BPM, both deleted; then the project goes to 90.
const deleteThenChangeTempo = async () => {
  const t = convexTest(schema, modules);
  const user = t.withIdentity({ subject: owner });
  await user.mutation(api.projects.createOwnedRoom, { projectId: "project-1" });

  const clipIds = await t.run(async (ctx) => {
    const project = await ctx.db.query("projects").withIndex("by_room", (q) => q.eq("projectId", "project-1")).unique();

    if (!project) throw new Error("Expected project.");
    await ctx.db.patch(project._id, { tempoBpm: 120 });

    const addTrack = async (kind: "instrument" | "audio", index: number) => {
      const trackId = await ctx.db.insert("tracks", { projectId: "project-1", name: kind, index, kind });
      await ctx.db.insert("mixerChannels", { projectId: "project-1", trackId, volume: 0.8, channelRole: "track", sends: [] });
      await ctx.db.insert("ownerships", { projectId: "project-1", ownerUserId: owner, trackId });

      return trackId;
    };

    const midiTrackId = await addTrack("instrument", 0);
    const audioTrackId = await addTrack("audio", 1);
    const midi = await ctx.db.insert("clips", { projectId: "project-1", trackId: midiTrackId, startSec: 4, duration: 2, midi: { wave: "sine", notes: [] } });
    const audio = await ctx.db.insert("clips", { projectId: "project-1", trackId: audioTrackId, startSec: 4, duration: 2, sampleUrl: "https://legacy.example/a.wav" });

    for (const clipId of [midi, audio]) await ctx.db.insert("ownerships", { projectId: "project-1", ownerUserId: owner, clipId });

    return [midi, audio];
  });

  const deleted = await user.mutation(api.clips.removeMany, { projectId: "project-1", clipIds, operationId: "delete-at-120" });

  await t.run(async (ctx) => {
    const project = await ctx.db.query("projects").withIndex("by_room", (q) => q.eq("projectId", "project-1")).unique();

    if (project) await ctx.db.patch(project._id, { tempoBpm: 90 });
  });

  return { t, user, recoveryIds: deleted.recoveries.map((recovery) => String(recovery.recoveryId)) };
};

const rowsOf = async (t: Awaited<ReturnType<typeof deleteThenChangeTempo>>["t"]) => await t.run(async (ctx) => (
  (await ctx.db.query("clips").collect()).map((clip) => ({ midi: clip.midi !== undefined, startSec: clip.startSec, duration: clip.duration }))
));

const atBeat = [
  { midi: true, startSec: expect.closeTo(4 * 120 / 90, 9), duration: expect.closeTo(2 * 120 / 90, 9) },
  { midi: false, startSec: expect.closeTo(4 * 120 / 90, 9), duration: 2 },
];

test("restoring a deleted clip after a tempo change puts it on the beat it was deleted at; unwarped audio keeps its length", async () => {
  const { t, user, recoveryIds } = await deleteThenChangeTempo();

  for (const recoveryId of recoveryIds) expect((await user.mutation(api.clips.restoreDeleted, { recoveryId })).status).toBe("applied");
  expect(await rowsOf(t)).toEqual(atBeat);
});

test("a section restore after a tempo change puts the clips on the beat they were deleted at", async () => {
  const { t, user, recoveryIds } = await deleteThenChangeTempo();

  await user.mutation(api.clipSectionEdit.apply, {
    projectId: "project-1", operationId: "restore-section", deleteClipIds: [], restoreRecoveryIds: recoveryIds, creates: [], timings: [],
  });
  expect(await rowsOf(t)).toEqual(atBeat);
});
