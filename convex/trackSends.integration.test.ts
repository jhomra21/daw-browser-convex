import { expect, test } from "bun:test";
import { convexTest } from "convex-test";

import { api } from "./_generated/api";
import schema from "./schema";

// Failure modes for the per-send writer (tracks.setSendAmount), which patches one send so collaborators do not overwrite each other.
//
// - two clients set different sends and the later write replaces the other's   -> both-sends-survive
// - an amount at or under 0.0001 leaves a silent entry behind                  -> entry-removed
// - an amount over 1 is stored as written                                      -> clamped-to-one
// - a non-finite amount is stored                                              -> rejected
// - a missing, non-return or self target is accepted                           -> refused-targets
// - a viewer, or a track locked by another user, can still write               -> refused-writers
// - a write that changes nothing bumps the project revision                    -> noop
const modules = {
  "./_generated/api.ts": () => import("./_generated/api"),
  "./projects.ts": () => import("./projects"),
  "./r2Deletes.ts": () => import("./r2Deletes"),
  "./timeline.ts": () => import("./timeline"),
  "./tracks.ts": () => import("./tracks"),
};

const owner = "owner-1";
const editor = "editor-1";
const viewer = "viewer-1";
const projectId = "project-1";

const setup = async () => {
  const t = convexTest(schema, modules);
  await t.withIdentity({ subject: owner }).mutation(api.projects.createOwnedRoom, { projectId });

  const ids = await t.run(async (ctx) => {
    await ctx.db.insert("ownerships", { projectId, ownerUserId: editor, role: "editor" });
    await ctx.db.insert("ownerships", { projectId, ownerUserId: viewer, role: "viewer" });

    const addTrack = async (name: string, index: number, channelRole: string, lockedBy?: string) => {
      const id = await ctx.db.insert("tracks", { projectId, name, index, kind: "audio" });
      await ctx.db.insert("mixerChannels", {
        projectId, trackId: id, volume: 0.8, channelRole, sends: [],
        lockedBy, lockedAt: lockedBy ? Date.now() : undefined,
      });
      await ctx.db.insert("ownerships", { projectId, ownerUserId: owner, trackId: id });

      return id;
    };

    const source = await addTrack("Source", 0, "track");
    const returnA = await addTrack("Return A", 1, "return");
    const returnB = await addTrack("Return B", 2, "return");
    const group = await addTrack("Group", 3, "group");
    const locked = await addTrack("Locked", 4, "track", "someone-else");

    return { source, returnA, returnB, group, locked };
  });

  return { t, ...ids };
};

type World = Awaited<ReturnType<typeof setup>>;

const sendsOf = async (world: World, trackId: World["source"]) => await world.t.run(async (ctx) => (
  (await ctx.db.query("mixerChannels").withIndex("by_track", (q) => q.eq("trackId", trackId)).first())?.sends
));

const revision = async (world: World) => await world.t.run(async (ctx) => (await ctx.db.query("projects").first())?.revision);

test("two clients setting different sends on one track keep both", async () => {
  const world = await setup();
  const ownerClient = world.t.withIdentity({ subject: owner });
  const editorClient = world.t.withIdentity({ subject: editor });

  await ownerClient.mutation(api.tracks.setSendAmount, { trackId: world.source, targetId: world.returnA, amount: 0.5 });
  await editorClient.mutation(api.tracks.serverSetSendAmount, { trackId: String(world.source), targetId: String(world.returnB), amount: 0.25 });
  expect(await sendsOf(world, world.source)).toEqual([
    { targetId: world.returnA, amount: 0.5 },
    { targetId: world.returnB, amount: 0.25 },
  ]);

  await ownerClient.mutation(api.tracks.setSendAmount, { trackId: world.source, targetId: world.returnA, amount: 0.75 });
  expect(await sendsOf(world, world.source)).toEqual([
    { targetId: world.returnA, amount: 0.75 },
    { targetId: world.returnB, amount: 0.25 },
  ]);
});

test("a send keeps its tap when only its amount changes", async () => {
  const world = await setup();
  const client = world.t.withIdentity({ subject: owner });

  await world.t.run(async (ctx) => {
    const channel = await ctx.db.query("mixerChannels").withIndex("by_track", (q) => q.eq("trackId", world.source)).first();

    if (channel) await ctx.db.patch(channel._id, { sends: [{ targetId: world.returnA, amount: 0.5, tap: "pre-fader" }] });
  });
  await client.mutation(api.tracks.setSendAmount, { trackId: world.source, targetId: world.returnA, amount: 0.9 });
  expect(await sendsOf(world, world.source)).toEqual([{ targetId: world.returnA, amount: 0.9, tap: "pre-fader" }]);
});

test("an amount at or under 0.0001 removes only that send", async () => {
  const world = await setup();
  const client = world.t.withIdentity({ subject: owner });

  await client.mutation(api.tracks.setSendAmount, { trackId: world.source, targetId: world.returnA, amount: 0.5 });
  await client.mutation(api.tracks.setSendAmount, { trackId: world.source, targetId: world.returnB, amount: 0.5 });
  await client.mutation(api.tracks.setSendAmount, { trackId: world.source, targetId: world.returnA, amount: 0.0001 });
  expect(await sendsOf(world, world.source)).toEqual([{ targetId: world.returnB, amount: 0.5 }]);

  await client.mutation(api.tracks.setSendAmount, { trackId: world.source, targetId: world.returnB, amount: 0 });
  expect(await sendsOf(world, world.source)).toEqual([]);
});

test("amounts clamp to 1, non-finite amounts are rejected, and an unchanged amount is a no-op", async () => {
  const world = await setup();
  const client = world.t.withIdentity({ subject: owner });

  await client.mutation(api.tracks.setSendAmount, { trackId: world.source, targetId: world.returnA, amount: 4 });
  expect(await sendsOf(world, world.source)).toEqual([{ targetId: world.returnA, amount: 1 }]);

  const before = await revision(world);
  await client.mutation(api.tracks.setSendAmount, { trackId: world.source, targetId: world.returnA, amount: 1 });
  await client.mutation(api.tracks.setSendAmount, { trackId: world.source, targetId: world.returnB, amount: 0 });
  expect(await revision(world)).toBe(before);

  await expect(client.mutation(api.tracks.setSendAmount, { trackId: world.source, targetId: world.returnB, amount: Number.NaN })).rejects.toThrow();
  expect(await sendsOf(world, world.source)).toEqual([{ targetId: world.returnA, amount: 1 }]);
});

test("a send to a missing, non-return or own track is refused, and returns and groups have no sends", async () => {
  const world = await setup();
  const client = world.t.withIdentity({ subject: owner });

  for (const targetId of [world.group, world.source]) {
    await expect(client.mutation(api.tracks.setSendAmount, { trackId: world.source, targetId, amount: 0.5 })).rejects.toThrow();
  }

  await expect(client.mutation(api.tracks.setSendAmount, { trackId: world.returnA, targetId: world.returnB, amount: 0.5 })).rejects.toThrow();
  await expect(client.mutation(api.tracks.setSendAmount, { trackId: world.group, targetId: world.returnB, amount: 0.5 })).rejects.toThrow();
  expect(await sendsOf(world, world.source)).toEqual([]);
});

test("a send to a return track that was deleted is a no-op, not a refusal", async () => {
  const world = await setup();
  const client = world.t.withIdentity({ subject: owner });
  await world.t.run(async (ctx) => await ctx.db.delete(world.returnA));

  await client.mutation(api.tracks.setSendAmount, { trackId: world.source, targetId: world.returnA, amount: 0 });
  await client.mutation(api.tracks.serverSetSendAmount, { trackId: String(world.source), targetId: String(world.returnA), amount: 0.5 });
  expect(await sendsOf(world, world.source)).toEqual([]);
});

test("a send to a track in another project is still refused", async () => {
  const world = await setup();
  const client = world.t.withIdentity({ subject: owner });

  const elsewhere = await world.t.run(async (ctx) => {
    const id = await ctx.db.insert("tracks", { projectId: "other-project", name: "Elsewhere", index: 0, kind: "audio" });
    await ctx.db.insert("mixerChannels", { projectId: "other-project", trackId: id, volume: 0.8, channelRole: "return", sends: [] });

    return id;
  });

  await expect(client.mutation(api.tracks.setSendAmount, { trackId: world.source, targetId: elsewhere, amount: 0.5 })).rejects.toThrow();
});

test("a viewer and a track locked by another user cannot set a send", async () => {
  const world = await setup();

  await expect(world.t.withIdentity({ subject: viewer }).mutation(api.tracks.serverSetSendAmount, {
    trackId: String(world.source), targetId: String(world.returnA), amount: 0.5,
  })).rejects.toThrow();

  await expect(world.t.withIdentity({ subject: owner }).mutation(api.tracks.setSendAmount, {
    trackId: world.locked, targetId: world.returnA, amount: 0.5,
  })).rejects.toThrow("Track locked by another user");

  expect(await sendsOf(world, world.source)).toEqual([]);
  expect(await sendsOf(world, world.locked)).toEqual([]);
});

test("a send written with a tap stores it, and a tap outside the three is refused", async () => {
  const world = await setup();
  const client = world.t.withIdentity({ subject: owner });

  await client.mutation(api.tracks.setSendAmount, { trackId: world.source, targetId: world.returnA, amount: 0.5, tap: "pre-fx" });
  await client.mutation(api.tracks.serverSetSendAmount, { trackId: String(world.source), targetId: String(world.returnB), amount: 0.25, tap: "pre-fader" });
  expect(await sendsOf(world, world.source)).toEqual([
    { targetId: world.returnA, amount: 0.5, tap: "pre-fx" },
    { targetId: world.returnB, amount: 0.25, tap: "pre-fader" },
  ]);

  await expect(client.mutation(api.tracks.serverSetSendAmount, {
    trackId: String(world.source), targetId: String(world.returnA), amount: 0.5,
    // @ts-expect-error a tap outside the three is the point of this check
    tap: "loud",
  })).rejects.toThrow();
});
