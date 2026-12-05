import { expect, test } from "bun:test";
import { convexTest } from "convex-test";
import { readControlErrorV1 } from "@daw-browser/control";

import { api } from "./_generated/api";
import schema from "./schema";

const modules = {
  "./_generated/api.ts": () => import("./_generated/api"),
  "./clips.ts": () => import("./clips"),
  "./clipSectionEdit.ts": () => import("./clipSectionEdit"),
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
    const channelId = await ctx.db.insert("mixerChannels", { projectId, trackId, volume: 0.8, channelRole: "track", sends: [] });
    await ctx.db.insert("ownerships", { projectId, ownerUserId: owner, trackId });
    await ctx.db.insert("ownerships", { projectId, ownerUserId: viewer, role: "viewer" });
    const clipA = await ctx.db.insert("clips", { projectId, trackId, startSec: 2, duration: 2, midi, name: "A" });
    await ctx.db.insert("ownerships", { projectId, ownerUserId: owner, clipId: clipA });
    const clipB = await ctx.db.insert("clips", { projectId, trackId, startSec: 6, duration: 2, midi, name: "B" });
    await ctx.db.insert("ownerships", { projectId, ownerUserId: owner, clipId: clipB });

    return { trackId, channelId, clipA, clipB };
  });

  return { t, user: t.withIdentity({ subject: owner }), ...rows };
};

type World = Awaited<ReturnType<typeof seed>>;

const clipRows = (world: World) => world.t.run(async (ctx) => (
  (await ctx.db.query("clips").withIndex("by_room", (q) => q.eq("projectId", projectId)).collect())
    .sort((left, right) => left.startSec - right.startSec)
    .map((row) => [row.name, row.startSec, row.duration])
));

const recoveryCount = (world: World) => world.t.run(async (ctx) => (await ctx.db.query("clipDeletionRecoveries").collect()).length);

const newClip = (world: World, patch: { startSec?: number; duration?: number; color?: string } = {}) => ({
  projectId, trackId: String(world.trackId), startSec: 10, duration: 1, clipKind: "midi", midi, name: "New", midiOffsetBeats: 1.5, ...patch,
});

const empty = { deleteClipIds: [], restoreRecoveryIds: [], creates: [], timings: [] };

test("deletes, restores, creates and retimes in one call, and returns every id and recovery", async () => {
  const world = await seed();
  const first = await world.user.mutation(api.clips.removeMany, { projectId, clipIds: [world.clipA], operationId: "delete-a" });
  const recoveryId = first.recoveries[0]?.recoveryId ?? "";

  const result = await world.user.mutation(api.clipSectionEdit.apply, {
    projectId,
    operationId: "section-1",
    deleteClipIds: [String(world.clipB)],
    restoreRecoveryIds: [recoveryId],
    creates: [newClip(world)],
    timings: [],
  });

  expect(await clipRows(world)).toEqual([["A", 2, 2], ["New", 10, 1]]);
  expect(result.createdIds).toHaveLength(1);
  expect(result.restoredClipIds).toHaveLength(1);
  expect(result.recoveries.map((recovery) => recovery.sourceClipId)).toEqual([String(world.clipB)]);
  expect(await recoveryCount(world)).toBe(1);

  const created = await world.t.run(async (ctx) => (await ctx.db.query("clips").collect()).find((row) => row.name === "New"));
  expect(created).toMatchObject({ _id: result.createdIds[0], midiOffsetBeats: 1.5 });
});

test("applies a timing in the same transaction as the create", async () => {
  const world = await seed();

  await world.user.mutation(api.clipSectionEdit.apply, {
    ...empty,
    projectId,
    operationId: "split-1",
    creates: [newClip(world, { startSec: 4, duration: 4 })],
    timings: [{ clipId: String(world.clipA), startSec: 2, duration: 1 }],
  });

  expect(await clipRows(world)).toEqual([["A", 2, 1], ["New", 4, 4], ["B", 6, 2]]);
});

test("is applied once per operation id", async () => {
  const world = await seed();
  const args = { ...empty, projectId, operationId: "once", deleteClipIds: [String(world.clipB)] };
  const first = await world.user.mutation(api.clipSectionEdit.apply, args);
  const repeated = await world.user.mutation(api.clipSectionEdit.apply, args);

  expect(repeated).toEqual(first);
  expect(await recoveryCount(world)).toBe(1);
});

test("an unknown recovery id refuses the whole call: the delete and the create are rolled back", async () => {
  const world = await seed();

  await expect(world.user.mutation(api.clipSectionEdit.apply, {
    ...empty, projectId, operationId: "bad-recovery", deleteClipIds: [String(world.clipB)], restoreRecoveryIds: ["not-a-recovery"], creates: [newClip(world)],
  })).rejects.toThrow();

  expect(await clipRows(world)).toEqual([["A", 2, 2], ["B", 6, 2]]);
  expect(await recoveryCount(world)).toBe(0);
});

test("a clip on a track another user has locked refuses the whole call", async () => {
  const world = await seed();
  await world.t.run((ctx) => ctx.db.patch(world.channelId, { lockedBy: "other-user", lockedAt: Date.now() }));

  const refusal = await world.user.mutation(api.clipSectionEdit.apply, {
    ...empty, projectId, operationId: "locked", deleteClipIds: [String(world.clipB)], creates: [newClip(world)],
  }).then(() => undefined, readControlErrorV1);

  expect(refusal).toMatchObject({ code: "forbidden" });
  expect(await clipRows(world)).toEqual([["A", 2, 2], ["B", 6, 2]]);
  expect(await recoveryCount(world)).toBe(0);
});

test("a clip of another project refuses the whole call", async () => {
  const world = await seed();

  const foreign = await world.t.run(async (ctx) => {
    const trackId = await ctx.db.insert("tracks", { projectId: "project-2", name: "Other", index: 0, kind: "instrument" });
    const clipId = await ctx.db.insert("clips", { projectId: "project-2", trackId, startSec: 0, duration: 1, midi, name: "Foreign" });
    await ctx.db.insert("ownerships", { projectId: "project-2", ownerUserId: owner, clipId });

    return clipId;
  });

  await expect(world.user.mutation(api.clipSectionEdit.apply, {
    ...empty, projectId, operationId: "foreign", deleteClipIds: [String(world.clipB), String(foreign)], creates: [newClip(world)],
  })).rejects.toThrow();

  expect(await clipRows(world)).toEqual([["A", 2, 2], ["B", 6, 2]]);
  expect(await world.t.run((ctx) => ctx.db.get(foreign))).not.toBeNull();
});

test("a viewer is refused and nothing changes", async () => {
  const world = await seed();

  await expect(world.t.withIdentity({ subject: viewer }).mutation(api.clipSectionEdit.apply, {
    ...empty, projectId, operationId: "viewer", deleteClipIds: [String(world.clipB)],
  })).rejects.toThrow();

  expect(await clipRows(world)).toEqual([["A", 2, 2], ["B", 6, 2]]);
});

test("a create the server refuses rolls back the delete and the timing before it", async () => {
  const world = await seed();

  await expect(world.user.mutation(api.clipSectionEdit.apply, {
    ...empty,
    projectId,
    operationId: "bad-create",
    deleteClipIds: [String(world.clipB)],
    timings: [{ clipId: String(world.clipA), startSec: 2, duration: 1 }],
    creates: [newClip(world, { color: "not-a-color" })],
  })).rejects.toThrow("Invalid clip color");

  expect(await clipRows(world)).toEqual([["A", 2, 2], ["B", 6, 2]]);
  expect(await recoveryCount(world)).toBe(0);
});

test("a timing that changes nothing is refused like the single-clip replay refuses it", async () => {
  const world = await seed();

  await expect(world.user.mutation(api.clipSectionEdit.apply, {
    ...empty, projectId, operationId: "noop-timing", deleteClipIds: [String(world.clipB)], timings: [{ clipId: String(world.clipA), startSec: 2, duration: 2 }],
  })).rejects.toThrow();

  expect(await clipRows(world)).toEqual([["A", 2, 2], ["B", 6, 2]]);
});
