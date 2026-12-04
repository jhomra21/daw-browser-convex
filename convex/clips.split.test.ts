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

const expectedBounds = { startSec: 2, duration: 8 };

const withExpected = (args: ReturnType<typeof splitArgs>) => ({
  ...args,
  splits: args.splits.map((split) => ({ ...split, expected: expectedBounds })),
});

test("refuses a half created on a track other than the source clip's", async () => {
  const world = await seed();
  const otherTrack = await world.t.run((ctx) => ctx.db.insert("tracks", { projectId, name: "Other", index: 1, kind: "instrument" }));
  const args = withExpected(splitArgs(world));
  const moved = { ...args, splits: args.splits.map((split) => ({ ...split, creates: split.creates.map((create) => ({ ...create, trackId: String(otherTrack) })) })) };

  await expect(world.t.withIdentity({ subject: owner }).mutation(api.clips.serverSplit, moved)).rejects.toThrow("same track");
  expect((await clipRows(world.t)).map((row) => [row.startSec, row.duration])).toEqual([[2, 8]]);
});

test("refuses a split with no right half instead of only trimming the clip", async () => {
  const world = await seed();
  const args = withExpected(splitArgs(world));
  const empty = { ...args, splits: args.splits.map((split) => ({ ...split, creates: [] })) };

  await expect(world.t.withIdentity({ subject: owner }).mutation(api.clips.serverSplit, empty)).rejects.toThrow("at least one");
  expect((await clipRows(world.t)).map((row) => [row.startSec, row.duration])).toEqual([[2, 8]]);
});

test("refuses a second split planned against the clip as it was before the first one", async () => {
  const world = await seed();
  const user = world.t.withIdentity({ subject: owner });

  await user.mutation(api.clips.serverSplit, withExpected(splitArgs(world, "split-1")));
  await expect(user.mutation(api.clips.serverSplit, withExpected(splitArgs(world, "split-2")))).rejects.toThrow("changed");
  expect((await clipRows(world.t)).map((row) => [row.startSec, row.duration])).toEqual([[2, 3], [5, 5]]);
});

test("on a frozen track the trim keeps the fade-out the clip had and the right half joins the clip's window", async () => {
  const world = await seed();

  await world.t.run(async (ctx) => {
    await ctx.db.patch(world.clipId, { fades: { fadeInSec: 0, fadeOutSec: 1, fadeInCurve: 0, fadeOutCurve: 0 } });

    await ctx.db.insert("trackFreezes", {
      projectId, trackId: world.trackId, freezeId: "freeze-1", state: "frozen", startedBy: owner, createdAt: 1, renderedBpm: 120,
      renderedWith: { runtime: "browser", timeSignature: { numerator: 4, denominator: 4 }, sampleRate: 48_000, tail: { thresholdDbfs: -60, holdSec: 0.5, maximumSec: 10 } },
      segments: [{ id: "seg-1", assetKey: "freeze-asset-1", startSec: 0, durationSec: 40, sampleRate: 48_000, channelCount: 2 }],
      windows: [{ id: "w1", segmentId: "seg-1", contentOriginFileSec: 2, bodyEndFileSec: 10, tailEndFileSec: 12 }],
      clipWindows: [{ clipKey: String(world.clipId), windowId: "w1" }],
      lockedInputsFingerprint: "locked", clipsFingerprintAtFreeze: "clips",
    });
  });

  const args = withExpected(splitArgs(world));
  const frozen = { ...args, splits: args.splits.map((split) => ({ ...split, creates: split.creates.map((create) => ({ ...create, freezeSourceClipKey: String(world.clipId) })) })) };
  const ids = await world.t.withIdentity({ subject: owner }).mutation(api.clips.serverSplit, frozen);
  const freeze = await world.t.run((ctx) => ctx.db.query("trackFreezes").first());
  const rows = await clipRows(world.t);

  expect(rows.map((row) => [row.startSec, row.duration])).toEqual([[2, 3], [5, 5]]);
  expect(rows[0]?.fades?.fadeOutSec).toBe(1);
  expect(freeze?.clipWindows?.find((entry) => entry.clipKey === String(ids[0]))?.windowId).toBe("w1");
});
