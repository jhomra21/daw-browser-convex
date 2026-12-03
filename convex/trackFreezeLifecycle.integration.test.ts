import { expect, test } from "bun:test";
import { convexTest } from "convex-test";
import { readControlErrorV1 } from "@daw-browser/control";
import { AUDIO_EFFECT_CONTRACTS } from "@daw-browser/shared";

import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

// Failure modes for the Convex freeze lifecycle (PR 4: begin, commit, cancel). Written before the implementation.
const modules = {
  "./_generated/api.ts": () => import("./_generated/api"),
  "./assets.ts": () => import("./assets"),
  "./clips.ts": () => import("./clips"),
  "./effects.ts": () => import("./effects"),
  "./projects.ts": () => import("./projects"),
  "./r2Deletes.ts": () => import("./r2Deletes"),
  "./timeline.ts": () => import("./timeline"),
  "./trackFreezes.ts": () => import("./trackFreezes"),
  "./tracks.ts": () => import("./tracks"),
};

const owner = "owner-1";
const editor = "editor-1";
const viewer = "viewer-1";
const projectId = "project-1";
const leaseMs = 15 * 60_000;

const renderedWith = { runtime: "browser" as const, timeSignature: { numerator: 4, denominator: 4 }, sampleRate: 48_000, tail: { thresholdDbfs: -60, holdSec: 0.5, maximumSec: 10 } };
const gate = AUDIO_EFFECT_CONTRACTS.gate.createDefaultParams();

const setup = async () => {
  const t = convexTest(schema, modules);
  const user = t.withIdentity({ subject: owner });
  await user.mutation(api.projects.createOwnedRoom, { projectId });
  const namespace = await t.run(async (ctx) => (await ctx.db.query("projects").first())?.storageNamespace ?? "");

  await t.run(async (ctx) => {
    await ctx.db.insert("ownerships", { projectId, ownerUserId: editor, role: "editor" });
    await ctx.db.insert("ownerships", { projectId, ownerUserId: viewer, role: "viewer" });
  });

  const addTrack = (name: string, index: number, channelRole = "track") => t.run(async (ctx) => {
    const id = await ctx.db.insert("tracks", { projectId, name, index, kind: "audio" });
    await ctx.db.insert("mixerChannels", { projectId, trackId: id, volume: 0.8, channelRole, sends: [] });
    await ctx.db.insert("ownerships", { projectId, ownerUserId: owner, trackId: id });

    return id;
  });

  const addClip = (trackId: Id<"tracks">, startSec: number) => t.run(async (ctx) => {
    const id = await ctx.db.insert("clips", {
      projectId, trackId, startSec, duration: 10, sourceAssetKey: "asset-1", sourceKind: "upload", sourceDurationSec: 40, sourceSampleRate: 48_000, sourceChannelCount: 2,
    });
    await ctx.db.insert("ownerships", { projectId, ownerUserId: owner, clipId: id });

    return id;
  });

  const audio = await addTrack("Audio", 0);
  const other = await addTrack("Other", 1);
  const empty = await addTrack("Empty", 2);
  const group = await addTrack("Group", 3, "group");
  const target = await addTrack("Sidechain target", 4);
  const source = await addTrack("Sidechain source", 5);
  const clips = { a1: await addClip(audio, 0), a2: await addClip(audio, 20), o1: await addClip(other, 0), g1: await addClip(group, 0), t1: await addClip(target, 0) };

  await user.mutation(api.effects.serverSetProcessorParams, { projectId, trackId: audio, effect: "gate", instanceId: "gate-1", params: gate });
  await user.mutation(api.effects.serverSetProcessorParams, { projectId, trackId: target, effect: "gate", instanceId: "gate-t", params: gate });
  await user.mutation(api.tracks.serverSetSidechainRoute, { projectId, sourceTrackId: source, targetTrackId: target, effectInstanceId: "gate-t" });

  const sample = (assetKey: string, overrides: { sourceKind?: string; projectId?: string; ownerUserId?: string; createdAt?: number } = {}) => t.run((ctx) => ctx.db.insert("samples", {
    projectId: overrides.projectId ?? projectId, assetKey, sourceKind: overrides.sourceKind ?? "freeze", name: `${assetKey}.wav`, mimeType: "audio/wav", sizeBytes: 100,
    contentSha256: "a".repeat(64), r2Key: `asset-namespaces/${namespace}/${assetKey}/object`, duration: 40, sampleRate: 48_000, channelCount: 2,
    ownerUserId: overrides.ownerUserId ?? owner, createdAt: overrides.createdAt ?? Date.now() + 1, updatedAt: 1,
  }));

  return { t, user, editorUser: t.withIdentity({ subject: editor }), viewerUser: t.withIdentity({ subject: viewer }), audio, other, empty, group, target, source, clips, sample, namespace };
};

type World = Awaited<ReturnType<typeof setup>>;

const begin = (world: World, trackId: Id<"tracks">, freezeId = "freeze-a", as: "user" | "editorUser" | "viewerUser" = "user") => (
  world[as].mutation(api.trackFreezes.begin, { projectId, trackId: String(trackId), freezeId, renderedBpm: 120, renderedWith })
);

const commitArgs = (trackId: Id<"tracks">, freezeId = "freeze-a", overrides: { segments?: Array<{ id: string; assetKey: string; startSec: number; durationSec: number; sampleRate: number; channelCount: 1 | 2 }> } = {}) => ({
  projectId, trackId: String(trackId), freezeId,
  segments: overrides.segments ?? [{ id: "seg-1", assetKey: "freeze-asset-1", startSec: 0, durationSec: 40, sampleRate: 48_000, channelCount: 2 as const }],
  windows: [
    { id: "w-1", segmentId: "seg-1", contentOriginFileSec: 0, bodyEndFileSec: 10, tailEndFileSec: 12 },
    { id: "w-2", segmentId: "seg-1", contentOriginFileSec: 20, bodyEndFileSec: 30, tailEndFileSec: 32 },
  ],
});

const snapshot = (world: World) => world.t.run(async (ctx) => ({
  revision: (await ctx.db.query("projects").first())?.revision,
  freezes: await ctx.db.query("trackFreezes").collect(),
  samples: await ctx.db.query("samples").collect(),
  r2: await ctx.db.query("r2DeleteQueue").collect(),
}));

const refusal = async (run: () => Promise<unknown>) => {
  try {
    await run();
  } catch (error) {
    return readControlErrorV1(error) ?? { code: "untyped", message: String(error) };
  }

  return undefined;
};

const clipWindowsOf = async (world: World, trackId: Id<"tracks">) => (await world.t.run((ctx) => ctx.db.query("clips").withIndex("by_track", (query) => query.eq("trackId", trackId)).collect()))
  .map((row) => ({ clipKey: row.historyRef ?? String(row._id), windowId: row.startSec < 15 ? "w-1" : "w-2" }));

const committable = async (world: World, trackId: Id<"tracks">, freezeId = "freeze-a") => ({ ...commitArgs(trackId, freezeId), clipWindows: await clipWindowsOf(world, trackId) });

test("begin-refused: viewer, group, empty, sidechain target, track locked by another user, already frozen", async () => {
  const world = await setup();
  const before = await snapshot(world);

  expect(await refusal(() => begin(world, world.audio, "freeze-v", "viewerUser"))).toBeDefined();
  expect(await refusal(() => begin(world, world.group))).toMatchObject({ code: "validation" });
  expect(await refusal(() => begin(world, world.empty))).toMatchObject({ code: "validation" });
  expect(await refusal(() => begin(world, world.target))).toMatchObject({ code: "validation", message: expect.stringMatching(/sidechain/i) });

  await world.t.run(async (ctx) => {
    const channel = await ctx.db.query("mixerChannels").withIndex("by_track", (query) => query.eq("trackId", world.other)).unique();
    if (channel) await ctx.db.patch(channel._id, { lockedBy: editor, lockedAt: Date.now() });
  });
  expect(await refusal(() => begin(world, world.other))).toMatchObject({ code: "validation", message: expect.stringMatching(/locked/i) });
  expect((await snapshot(world)).freezes).toEqual(before.freezes);
  expect((await snapshot(world)).revision).toBe(before.revision);

  await world.t.run((ctx) => ctx.db.insert("trackFreezes", { projectId, trackId: world.audio, freezeId: "old", state: "frozen", startedBy: owner, createdAt: 1 }));
  expect(await refusal(() => begin(world, world.audio))).toMatchObject({ code: "validation", message: expect.stringMatching(/already frozen/i) });
});

test("begin-writes-a-leased-rendering-row: 15 minute lease, server fingerprints, no revision bump", async () => {
  const world = await setup();
  const before = await snapshot(world);
  const started = Date.now();
  const result = await begin(world, world.audio);
  const after = await snapshot(world);
  const row = after.freezes[0];

  expect(result.freezeId).toBe("freeze-a");
  expect(result.leaseExpiresAt).toBeGreaterThanOrEqual(started + leaseMs);
  expect(result.leaseExpiresAt).toBeLessThanOrEqual(Date.now() + leaseMs);
  expect(result.lockedInputsFingerprint).toMatch(/^[0-9a-f]{64}$/);
  expect(result.clipsFingerprint).toMatch(/^[0-9a-f]{64}$/);
  expect(row).toMatchObject({ trackId: world.audio, state: "rendering", startedBy: owner, freezeId: "freeze-a", leaseExpiresAt: result.leaseExpiresAt, renderedBpm: 120 });
  expect(after.revision).toBe(before.revision);

  // A network retry of the same begin returns the same lease instead of failing.
  expect(await begin(world, world.audio)).toEqual(result);
});

test("second-begin-fails-while-first-runs: another user, and the same user with another freeze id", async () => {
  const world = await setup();
  await begin(world, world.audio);

  expect(await refusal(() => begin(world, world.audio, "freeze-b", "editorUser"))).toMatchObject({ code: "validation", message: expect.stringMatching(/being frozen/i) });
  expect(await refusal(() => begin(world, world.audio, "freeze-c"))).toMatchObject({ code: "validation" });
  expect((await snapshot(world)).freezes.map((row) => row.freezeId)).toEqual(["freeze-a"]);
});

test("collaborator-device-edit-refused-while-rendering, mixer edits pass", async () => {
  const world = await setup();
  await begin(world, world.audio);

  const device = await refusal(() => world.editorUser.mutation(api.effects.serverRemoveAudioEffect, { projectId, targetType: "track", trackId: world.audio, effect: "gate", instanceId: "gate-1" }));
  expect(device).toMatchObject({ code: "validation", message: expect.stringMatching(/frozen/i) });
  expect(await refusal(() => world.editorUser.mutation(api.clips.move, { clipId: world.clips.a1, startSec: 3 }))).toMatchObject({ code: "validation" });
  expect(await refusal(() => world.editorUser.mutation(api.tracks.serverSetVolume, { trackId: world.audio, volume: 0.4 }))).toBeUndefined();
});

test("lease-expiry-lets-another-user-begin: the stale render can no longer commit or cancel the new row", async () => {
  const world = await setup();
  await begin(world, world.audio);
  await world.sample("freeze-asset-1", { createdAt: Date.now() + 1 });
  await world.t.run(async (ctx) => {
    const row = await ctx.db.query("trackFreezes").first();
    if (row) await ctx.db.patch(row._id, { leaseExpiresAt: Date.now() - 1 });
  });

  const replaced = await begin(world, world.audio, "freeze-b", "editorUser");
  expect(replaced.freezeId).toBe("freeze-b");

  const after = await snapshot(world);
  expect(after.freezes.map((row) => [row.freezeId, row.startedBy, row.state])).toEqual([["freeze-b", editor, "rendering"]]);
  const staleCommit = await committable(world, world.audio, "freeze-a");
  expect(await refusal(() => world.user.mutation(api.trackFreezes.commit, staleCommit))).toMatchObject({ code: "validation" });
  expect(await world.user.mutation(api.trackFreezes.cancel, { projectId, trackId: String(world.audio), freezeId: "freeze-a", assetKeys: [] })).toMatchObject({ cancelled: false });
  expect((await snapshot(world)).freezes.map((row) => row.freezeId)).toEqual(["freeze-b"]);
});

test("expired-render-assets-are-collected: the replacing begin queues R2 deletes for the dead render's uploads, not for others", async () => {
  const world = await setup();
  await begin(world, world.audio);
  await world.sample("dead-render-asset");
  await world.sample("someone-elses-asset", { ownerUserId: editor });
  await world.sample("older-asset", { createdAt: 0 });
  await world.t.run(async (ctx) => {
    const row = await ctx.db.query("trackFreezes").first();
    if (row) await ctx.db.patch(row._id, { leaseExpiresAt: Date.now() - 1 });
  });

  await begin(world, world.audio, "freeze-b", "editorUser");
  const after = await snapshot(world);

  expect(after.samples.map((row) => row.assetKey).sort()).toEqual(["older-asset", "someone-elses-asset"]);
  expect(after.r2.map((row) => [row.kind, row.r2Key.split("/")[2]]).sort()).toEqual([["sample", "dead-render-asset"]]);
});

test("commit-publishes-one-project-edit: frozen row, windows, clip windows, revision +1, readable by a collaborator", async () => {
  const world = await setup();
  await begin(world, world.audio);
  await world.sample("freeze-asset-1");
  const before = await snapshot(world);

  expect(await world.user.mutation(api.trackFreezes.commit, await committable(world, world.audio))).toEqual({ status: "committed" });

  const after = await snapshot(world);
  expect(after.revision).toBe((before.revision ?? 0) + 1);
  expect(after.freezes[0]?.leaseExpiresAt).toBeUndefined();
  expect(after.freezes[0]).toMatchObject({ state: "frozen", renderedBpm: 120, segments: [{ assetKey: "freeze-asset-1" }], windows: [{ id: "w-1" }, { id: "w-2" }] });
  expect(after.freezes[0]?.clipWindows).toHaveLength(2);

  const view = await world.viewerUser.query(api.timeline.fullView, { projectId });
  expect(view.trackFreezes.map((row) => [row.state, row.segments?.[0]?.assetKey])).toEqual([["frozen", "freeze-asset-1"]]);
});

test("commit-refused: asset problems, other user, changed fingerprints, bad references, nothing is written", async () => {
  const world = await setup();
  await begin(world, world.audio);
  const before = await snapshot(world);
  const args = await committable(world, world.audio);
  const run = (value: typeof args) => refusal(() => world.user.mutation(api.trackFreezes.commit, value));

  expect(await run(args)).toMatchObject({ code: "validation", message: expect.stringMatching(/asset/i) });

  await world.sample("freeze-asset-1", { sourceKind: "upload" });
  expect(await run(args)).toMatchObject({ code: "validation", message: expect.stringMatching(/freeze asset/i) });
  await world.t.run(async (ctx) => { const row = await ctx.db.query("samples").first(); if (row) await ctx.db.delete(row._id); });

  await world.sample("freeze-asset-1", { projectId: "another-project" });
  expect(await run(args)).toMatchObject({ code: "validation" });
  await world.t.run(async (ctx) => { const row = await ctx.db.query("samples").first(); if (row) await ctx.db.delete(row._id); });
  await world.sample("freeze-asset-1");

  expect(await refusal(() => world.editorUser.mutation(api.trackFreezes.commit, args))).toMatchObject({ code: "validation" });
  expect(await run({ ...args, windows: [{ id: "w-x", segmentId: "missing-segment", contentOriginFileSec: 0, bodyEndFileSec: 1, tailEndFileSec: 2 }] })).toMatchObject({ code: "validation" });
  expect(await run({ ...args, clipWindows: [{ clipKey: "not-a-clip", windowId: "w-1" }] })).toMatchObject({ code: "validation" });
  expect(await run({ ...args, clipWindows: [{ clipKey: String(world.clips.a1), windowId: "no-window" }] })).toMatchObject({ code: "validation" });
  expect(await run({ ...args, segments: Array.from({ length: 65 }, (_, index) => ({ id: `s${index}`, assetKey: "freeze-asset-1", startSec: index, durationSec: 1, sampleRate: 48_000, channelCount: 2 as const })) })).toMatchObject({ code: "validation" });

  expect((await snapshot(world)).freezes).toEqual(before.freezes);
  expect((await snapshot(world)).revision).toBe(before.revision);
});

test("commit-with-a-changed-fingerprint-refused: a locked input or a clip changed under the render", async () => {
  const lockedChange = await setup();
  await begin(lockedChange, lockedChange.audio);
  await lockedChange.sample("freeze-asset-1");
  await lockedChange.t.run((ctx) => ctx.db.insert("effects", { projectId, targetType: "track", trackId: lockedChange.audio, index: 5, type: "utility", instanceId: "sneaky", params: AUDIO_EFFECT_CONTRACTS.utility.createDefaultParams(), createdAt: 1 }));
  expect(await refusal(async () => lockedChange.user.mutation(api.trackFreezes.commit, await committable(lockedChange, lockedChange.audio)))).toMatchObject({ code: "revision-conflict" });
  expect((await snapshot(lockedChange)).freezes[0]?.state).toBe("rendering");

  const clipChange = await setup();
  await begin(clipChange, clipChange.audio);
  await clipChange.sample("freeze-asset-1");
  await clipChange.t.run((ctx) => ctx.db.patch(clipChange.clips.a2, { startSec: 25 }));
  expect(await refusal(async () => clipChange.user.mutation(api.trackFreezes.commit, await committable(clipChange, clipChange.audio)))).toMatchObject({ code: "revision-conflict" });

  // A cosmetic edit passes during rendering and is not part of the fingerprint.
  const cosmetic = await setup();
  await begin(cosmetic, cosmetic.audio);
  await cosmetic.sample("freeze-asset-1");
  await cosmetic.editorUser.mutation(api.clips.setName, { clipId: cosmetic.clips.a1, name: "renamed" });
  expect(await cosmetic.user.mutation(api.trackFreezes.commit, await committable(cosmetic, cosmetic.audio))).toEqual({ status: "committed" });
});

test("commit-after-lease-expiry-without-replacement: a slow render still commits", async () => {
  const world = await setup();
  await begin(world, world.audio);
  await world.sample("freeze-asset-1");
  await world.t.run(async (ctx) => { const row = await ctx.db.query("trackFreezes").first(); if (row) await ctx.db.patch(row._id, { leaseExpiresAt: Date.now() - 1 }); });

  expect(await world.user.mutation(api.trackFreezes.commit, await committable(world, world.audio))).toEqual({ status: "committed" });
});

test("commit-replay-with-the-same-key-does-nothing", async () => {
  const world = await setup();
  await begin(world, world.audio);
  await world.sample("freeze-asset-1");
  const args = await committable(world, world.audio);
  await world.user.mutation(api.trackFreezes.commit, args);
  const before = await snapshot(world);

  expect(await world.user.mutation(api.trackFreezes.commit, args)).toEqual({ status: "replay" });
  expect(await snapshot(world)).toEqual(before);
  expect(await refusal(() => world.user.mutation(api.trackFreezes.commit, { ...args, freezeId: "freeze-other" }))).toMatchObject({ code: "validation" });
});

test("cancel-deletes-the-render-and-queues-r2-deletes-for-its-uploads", async () => {
  const world = await setup();
  await begin(world, world.audio);
  await world.sample("freeze-asset-1");
  await world.sample("freeze-asset-2");
  await world.sample("plain-upload", { sourceKind: "upload" });
  const before = await snapshot(world);
  const cancel = (assetKeys: string[], as: "user" | "editorUser" = "user") => refusal(() => world[as].mutation(api.trackFreezes.cancel, { projectId, trackId: String(world.audio), freezeId: "freeze-a", assetKeys }));

  expect(await cancel(["freeze-asset-1", "plain-upload"])).toMatchObject({ code: "validation" });
  expect(await cancel(["freeze-asset-1"], "editorUser")).toMatchObject({ code: "validation" });
  expect(await snapshot(world)).toEqual(before);

  expect(await world.user.mutation(api.trackFreezes.cancel, { projectId, trackId: String(world.audio), freezeId: "freeze-a", assetKeys: ["freeze-asset-1", "freeze-asset-2"] })).toEqual({ cancelled: true, deletedAssets: 2 });
  const after = await snapshot(world);

  expect(after.freezes).toEqual([]);
  expect(after.samples.map((row) => row.assetKey)).toEqual(["plain-upload"]);
  expect(after.r2.map((row) => [row.kind, row.r2Key.split("/")[2]]).sort()).toEqual([["sample", "freeze-asset-1"], ["sample", "freeze-asset-2"]]);
  expect(await world.user.mutation(api.trackFreezes.cancel, { projectId, trackId: String(world.audio), freezeId: "freeze-a", assetKeys: [] })).toMatchObject({ cancelled: false });

  // Edits flow again once the render is gone.
  expect(await refusal(() => world.editorUser.mutation(api.clips.move, { clipId: world.clips.a1, startSec: 3 }))).toBeUndefined();
});

test("cancel-refuses-a-committed-freeze-and-keeps-assets-another-freeze-uses", async () => {
  const world = await setup();
  await begin(world, world.audio);
  await world.sample("freeze-asset-1");
  await world.user.mutation(api.trackFreezes.commit, await committable(world, world.audio));
  const before = await snapshot(world);

  expect(await refusal(() => world.user.mutation(api.trackFreezes.cancel, { projectId, trackId: String(world.audio), freezeId: "freeze-a", assetKeys: ["freeze-asset-1"] }))).toMatchObject({ code: "validation" });
  expect(await snapshot(world)).toEqual(before);

  await begin(world, world.other, "freeze-o");
  expect(await refusal(() => world.user.mutation(api.trackFreezes.cancel, { projectId, trackId: String(world.other), freezeId: "freeze-o", assetKeys: ["freeze-asset-1"] }))).toMatchObject({ code: "validation", message: expect.stringMatching(/in use/i) });
});
