import { expect, test } from "bun:test";
import { convexTest } from "convex-test";
import { readControlErrorV1 } from "@daw-browser/control";

import { api } from "./_generated/api";
import schema from "./schema";

// Refusals from the whole-track writers must be typed so the shared outbox dead-letters them (403 or 400) instead of
// retrying a plain Error at the head of its queue forever.
//
// - a whole-routing write to a track locked by another user retries forever   -> locked-routing-typed
// - a group edit of a locked track retries forever                           -> locked-group-typed
// - a viewer's volume, pan, routing or group write retries forever           -> viewer-typed
// - a write to a deleted track retries forever                               -> missing-track-typed
const modules = {
  "./_generated/api.ts": () => import("./_generated/api"),
  "./projects.ts": () => import("./projects"),
  "./r2Deletes.ts": () => import("./r2Deletes"),
  "./timeline.ts": () => import("./timeline"),
  "./tracks.ts": () => import("./tracks"),
};

const owner = "owner-1";
const viewer = "viewer-1";
const projectId = "project-1";

const setup = async () => {
  const t = convexTest(schema, modules);
  await t.withIdentity({ subject: owner }).mutation(api.projects.createOwnedRoom, { projectId });

  const ids = await t.run(async (ctx) => {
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

    return {
      source: await addTrack("Source", 0, "track"),
      group: await addTrack("Group", 1, "group"),
      locked: await addTrack("Locked", 2, "track", "someone-else"),
      gone: await addTrack("Gone", 3, "track"),
    };
  });

  await t.run(async (ctx) => await ctx.db.delete(ids.gone));

  return { t, ...ids };
};

const codeOf = async (attempt: Promise<unknown>) => {
  try {
    await attempt;
  } catch (error) {
    return readControlErrorV1(error)?.code ?? "untyped";
  }

  return "accepted";
};

test("a whole-routing write and a group edit on a track locked by another user are forbidden", async () => {
  const world = await setup();
  const client = world.t.withIdentity({ subject: owner });

  expect(await codeOf(client.mutation(api.tracks.serverSetVolume, { trackId: String(world.locked), volume: 0.5 }))).toBe("forbidden");
  expect(await codeOf(client.mutation(api.tracks.serverSetPan, { trackId: String(world.locked), pan: 0.5 }))).toBe("forbidden");
  expect(await codeOf(client.mutation(api.tracks.serverSetRouting, { trackId: String(world.locked), sends: [] }))).toBe("forbidden");
  expect(await codeOf(client.mutation(api.tracks.setRouting, { trackId: world.locked, sends: [] }))).toBe("forbidden");
  expect(await codeOf(client.mutation(api.tracks.serverSetGroup, { trackId: String(world.locked), groupId: String(world.group) }))).toBe("forbidden");
});

test("the user who holds a track lock may write its volume and pan", async () => {
  const world = await setup();
  const client = world.t.withIdentity({ subject: owner });

  await world.t.run(async (ctx) => {
    const channel = await ctx.db.query("mixerChannels").withIndex("by_track", (query) => query.eq("trackId", world.locked)).unique();

    if (!channel) throw new Error("Expected locked mixer channel.");
    await ctx.db.patch(channel._id, { lockedBy: owner });
  });

  await expect(client.mutation(api.tracks.serverSetVolume, { trackId: String(world.locked), volume: 0.5 })).resolves.toBeNull();
  await expect(client.mutation(api.tracks.serverSetPan, { trackId: String(world.locked), pan: 0.5 })).resolves.toBeNull();
});

test("a viewer's volume, pan, routing and group writes are forbidden", async () => {
  const world = await setup();
  const client = world.t.withIdentity({ subject: viewer });
  const trackId = String(world.source);

  expect(await codeOf(client.mutation(api.tracks.serverSetVolume, { trackId, volume: 0.5 }))).toBe("forbidden");
  expect(await codeOf(client.mutation(api.tracks.serverSetPan, { trackId, pan: 0.5 }))).toBe("forbidden");
  expect(await codeOf(client.mutation(api.tracks.serverSetRouting, { trackId, sends: [] }))).toBe("forbidden");
  expect(await codeOf(client.mutation(api.tracks.serverSetGroup, { trackId, groupId: String(world.group) }))).toBe("forbidden");
});

test("a volume, pan or routing write to a deleted track is not-found", async () => {
  const world = await setup();
  const client = world.t.withIdentity({ subject: owner });
  const trackId = String(world.gone);

  expect(await codeOf(client.mutation(api.tracks.serverSetVolume, { trackId, volume: 0.5 }))).toBe("not-found");
  expect(await codeOf(client.mutation(api.tracks.serverSetPan, { trackId, pan: 0.5 }))).toBe("not-found");
  expect(await codeOf(client.mutation(api.tracks.serverSetRouting, { trackId, sends: [] }))).toBe("not-found");
});

test("routing writes to missing output and send targets are not-found", async () => {
  const world = await setup();
  const client = world.t.withIdentity({ subject: owner });

  expect(await codeOf(client.mutation(api.tracks.serverSetRouting, {
    trackId: String(world.source),
    outputTargetId: "missing-output-target",
  }))).toBe("not-found");
  expect(await codeOf(client.mutation(api.tracks.serverSetRouting, {
    trackId: String(world.source),
    sends: [{ targetId: "missing-send-target", amount: 0.5 }],
  }))).toBe("not-found");
});
