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
    const clipA = await ctx.db.insert("clips", { projectId, trackId, startSec: 2, duration: 2, midi });
    await ctx.db.insert("ownerships", { projectId, ownerUserId: owner, clipId: clipA });
    const clipB = await ctx.db.insert("clips", { projectId, trackId, startSec: 6, duration: 2, midi });
    await ctx.db.insert("ownerships", { projectId, ownerUserId: owner, clipId: clipB });

    return { trackId, clipA, clipB };
  });

  return { t, ...rows };
};

const clipRows = (t: Awaited<ReturnType<typeof seed>>["t"]) => t.run(async (ctx) => (
  (await ctx.db.query("clips").withIndex("by_room", (q) => q.eq("projectId", projectId)).collect())
    .sort((left, right) => left.startSec - right.startSec)
));

const args = (world: Awaited<ReturnType<typeof seed>>, operationId = "consolidate-1") => ({
  projectId,
  operationId,
  consolidations: [{
    creates: [{ projectId, trackId: String(world.trackId), startSec: 2, duration: 6, clipKind: "midi", midi, name: "A" }],
    removeClipIds: [String(world.clipA), String(world.clipB)],
  }],
});

test("creates the merged clip and deletes the sources in one mutation, once per operation id, with a recovery per source", async () => {
  const world = await seed();
  const user = world.t.withIdentity({ subject: owner });
  const result = await user.mutation(api.clips.serverConsolidate, args(world));
  const repeated = await user.mutation(api.clips.serverConsolidate, args(world));
  const rows = await clipRows(world.t);

  expect(rows.map((row) => [row.startSec, row.duration])).toEqual([[2, 6]]);
  expect(result.createdIds).toEqual([rows[0]?._id]);
  expect(result.recoveries.map((recovery) => recovery.sourceClipId).sort()).toEqual([world.clipA, world.clipB].sort());
  expect(repeated).toEqual(result);
});

test("refuses a viewer and writes nothing", async () => {
  const world = await seed();

  await expect(world.t.withIdentity({ subject: viewer }).mutation(api.clips.serverConsolidate, args(world))).rejects.toThrow();
  expect((await clipRows(world.t)).map((row) => [row.startSec, row.duration])).toEqual([[2, 2], [6, 2]]);
});

test("a failing delete rolls the create back, so no half-applied consolidate remains", async () => {
  const world = await seed();
  const failing = { ...args(world), consolidations: [{ ...args(world).consolidations[0]!, removeClipIds: [String(world.clipA), "not-a-clip"] }] };

  await expect(world.t.withIdentity({ subject: owner }).mutation(api.clips.serverConsolidate, failing)).rejects.toThrow();
  expect((await clipRows(world.t)).map((row) => [row.startSec, row.duration])).toEqual([[2, 2], [6, 2]]);
});

test("refuses a merged clip on a track other than the source clips'", async () => {
  const world = await seed();
  const otherTrack = await world.t.run((ctx) => ctx.db.insert("tracks", { projectId, name: "Other", index: 1, kind: "instrument" }));
  const base = args(world);
  const moved = { ...base, consolidations: base.consolidations.map((item) => ({ ...item, creates: item.creates.map((create) => ({ ...create, trackId: String(otherTrack) })) })) };

  await expect(world.t.withIdentity({ subject: owner }).mutation(api.clips.serverConsolidate, moved)).rejects.toThrow("same track");
  expect((await clipRows(world.t)).map((row) => [row.startSec, row.duration])).toEqual([[2, 2], [6, 2]]);
});

test("a frozen track refuses the consolidate and keeps its clips", async () => {
  const world = await seed();

  await world.t.run(async (ctx) => {
    await ctx.db.insert("trackFreezes", {
      projectId, trackId: world.trackId, freezeId: "freeze-1", state: "frozen", startedBy: owner, createdAt: 1, renderedBpm: 120,
      renderedWith: { runtime: "browser", timeSignature: { numerator: 4, denominator: 4 }, sampleRate: 48_000, tail: { thresholdDbfs: -60, holdSec: 0.5, maximumSec: 10 } },
      segments: [{ id: "seg-1", assetKey: "freeze-asset-1", startSec: 0, durationSec: 40, sampleRate: 48_000, channelCount: 2 }],
      windows: [{ id: "w1", segmentId: "seg-1", contentOriginFileSec: 2, bodyEndFileSec: 4, tailEndFileSec: 5 }],
      clipWindows: [{ clipKey: String(world.clipA), windowId: "w1" }],
      lockedInputsFingerprint: "locked", clipsFingerprintAtFreeze: "clips",
    });
  });

  await expect(world.t.withIdentity({ subject: owner }).mutation(api.clips.serverConsolidate, args(world))).rejects.toThrow();
  expect((await clipRows(world.t)).map((row) => [row.startSec, row.duration])).toEqual([[2, 2], [6, 2]]);
});
