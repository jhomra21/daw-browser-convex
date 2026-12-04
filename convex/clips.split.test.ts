import { expect, test } from "bun:test";
import { convexTest } from "convex-test";

import { api } from "./_generated/api";
import schema from "./schema";

const modules = {
  "./_generated/api.ts": () => import("./_generated/api"),
  "./clips.ts": () => import("./clips"),
  "./projects.ts": () => import("./projects"),
};

const owner = "owner-1";
const viewer = "viewer-1";
const projectId = "project-1";
const midi = { wave: "sine" as const, notes: [] };

const seed = async () => {
  const t = convexTest(schema, modules);
  await t.withIdentity({ subject: owner }).mutation(api.projects.createOwnedRoom, { projectId });

  const rows = await t.run(async (ctx) => {
    const trackId = await ctx.db.insert("tracks", { projectId, name: "Keys", index: 0, kind: "instrument" });
    await ctx.db.insert("mixerChannels", { projectId, trackId, volume: 0.8, channelRole: "track", sends: [] });
    await ctx.db.insert("ownerships", { projectId, ownerUserId: owner, trackId });
    await ctx.db.insert("ownerships", { projectId, ownerUserId: viewer, role: "viewer" });
    const clipId = await ctx.db.insert("clips", { projectId, trackId, startSec: 2, duration: 8, midi, midiOffsetBeats: 3 });
    await ctx.db.insert("ownerships", { projectId, ownerUserId: owner, clipId });

    return { trackId, clipId };
  });

  return { t, ...rows };
};

const clipRows = (t: Awaited<ReturnType<typeof seed>>["t"]) => t.run(async (ctx) => (
  (await ctx.db.query("clips").withIndex("by_room", (q) => q.eq("projectId", projectId)).collect())
    .sort((left, right) => left.startSec - right.startSec)
));

const splitArgs = (world: Awaited<ReturnType<typeof seed>>, operationId = "split-1") => ({
  projectId,
  operationId,
  splits: [{
    timing: { clipId: String(world.clipId), startSec: 2, duration: 3 },
    creates: [{ projectId, trackId: String(world.trackId), startSec: 5, duration: 5, clipKind: "midi", midi, midiOffsetBeats: 6, name: "Chords" }],
  }],
});

test("creates the right half and shortens the original in one mutation, once per operation id", async () => {
  const world = await seed();
  const ids = await world.t.withIdentity({ subject: owner }).mutation(api.clips.serverSplit, splitArgs(world));
  const repeated = await world.t.withIdentity({ subject: owner }).mutation(api.clips.serverSplit, splitArgs(world));
  const rows = await clipRows(world.t);

  expect(ids).toHaveLength(1);
  expect(repeated).toEqual(ids);
  expect(rows.map((row) => [row.startSec, row.duration])).toEqual([[2, 3], [5, 5]]);
  expect(rows[1]?._id).toBe(ids[0]);
  expect(rows[1]?.midiOffsetBeats).toBe(6);
});

test("refuses a viewer and writes nothing", async () => {
  const world = await seed();

  await expect(world.t.withIdentity({ subject: viewer }).mutation(api.clips.serverSplit, splitArgs(world))).rejects.toThrow("Actor cannot split");
  expect((await clipRows(world.t)).map((row) => [row.startSec, row.duration])).toEqual([[2, 8]]);
});

test("a failing second write rolls the first back, so no half-applied split remains", async () => {
  const world = await seed();
  const args = splitArgs(world);

  const failing = {
    ...args,
    splits: [...args.splits, { timing: { clipId: "not-a-clip", startSec: 0, duration: 1 }, creates: [] }],
  };

  await expect(world.t.withIdentity({ subject: owner }).mutation(api.clips.serverSplit, failing)).rejects.toThrow("Clip split target");
  expect((await clipRows(world.t)).map((row) => [row.startSec, row.duration])).toEqual([[2, 8]]);
});
