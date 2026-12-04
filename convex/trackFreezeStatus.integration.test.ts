import { afterAll, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { convexTest } from "convex-test";
import { AUDIO_EFFECT_CONTRACTS } from "@daw-browser/shared";

import { api } from "./_generated/api";
import schema from "./schema";

// Failure modes for the live status of a Convex freeze (PR 11). The query is what a client subscribes to, so a collaborator's
// change shows up in the next result with no polling.
//
// - a locked input a collaborator changes leaves the status "frozen"         -> stale
// - a clip edit is read as stale, or not read at all                          -> edited and not stale
// - a mixer edit or a tempo change is read as either                          -> neither
// - a viewer can read the status, a stranger cannot                           -> the query needs project access
// - a track with a render in progress (no committed freeze) has a status      -> no entry
const modules = {
  "./_generated/api.ts": () => import("./_generated/api"),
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
const renderedWith = { runtime: "browser" as const, timeSignature: { numerator: 4, denominator: 4 }, sampleRate: 48_000, tail: { thresholdDbfs: -60, holdSec: 0.5, maximumSec: 10 } };
const gate = AUDIO_EFFECT_CONTRACTS.gate.createDefaultParams();

const log: { input: string; stale: boolean; edited: boolean }[] = [];

afterAll(async () => {
  await mkdir(fileURLToPath(new URL("../acceptance-reports/track-freeze-status/", import.meta.url)), { recursive: true });
  await writeFile(fileURLToPath(new URL("../acceptance-reports/track-freeze-status/convex-status.json", import.meta.url)), `${JSON.stringify({ collaboratorView: log }, null, 2)}\n`);
});

const setup = async () => {
  const t = convexTest(schema, modules);
  const user = t.withIdentity({ subject: owner });
  await user.mutation(api.projects.createOwnedRoom, { projectId });
  const namespace = await t.run(async (ctx) => (await ctx.db.query("projects").first())?.storageNamespace ?? "");

  await t.run(async (ctx) => {
    await ctx.db.insert("ownerships", { projectId, ownerUserId: editor, role: "editor" });
    await ctx.db.insert("ownerships", { projectId, ownerUserId: viewer, role: "viewer" });
  });

  const track = await t.run(async (ctx) => {
    const id = await ctx.db.insert("tracks", { projectId, name: "Audio", index: 0, kind: "audio" });
    await ctx.db.insert("mixerChannels", { projectId, trackId: id, volume: 0.8, channelRole: "track", sends: [] });
    await ctx.db.insert("ownerships", { projectId, ownerUserId: owner, trackId: id });

    return id;
  });

  const clip = await t.run(async (ctx) => {
    const id = await ctx.db.insert("clips", { projectId, trackId: track, startSec: 0, duration: 10, sourceAssetKey: "asset-1", sourceKind: "upload", sourceDurationSec: 40, sourceSampleRate: 48_000, sourceChannelCount: 2 });
    await ctx.db.insert("ownerships", { projectId, ownerUserId: owner, clipId: id });

    return id;
  });

  await user.mutation(api.effects.serverSetProcessorParams, { projectId, trackId: track, effect: "gate", instanceId: "gate-1", params: gate });

  await t.run((ctx) => ctx.db.insert("samples", {
    projectId, assetKey: "freeze-asset-1", sourceKind: "freeze", name: "f.wav", mimeType: "audio/wav", sizeBytes: 100, contentSha256: "a".repeat(64),
    r2Key: `asset-namespaces/${namespace}/freeze-asset-1/object`, duration: 40, sampleRate: 48_000, channelCount: 2, ownerUserId: owner, createdAt: Date.now() + 1, updatedAt: 1,
  }));

  await user.mutation(api.trackFreezes.begin, { projectId, trackId: String(track), freezeId: "freeze-a", renderedBpm: 120, renderedWith });

  await user.mutation(api.trackFreezes.commit, {
    projectId, trackId: String(track), freezeId: "freeze-a",
    segments: [{ id: "seg-1", assetKey: "freeze-asset-1", startSec: 0, durationSec: 40, sampleRate: 48_000, channelCount: 2 }],
    windows: [{ id: "w-1", segmentId: "seg-1", contentOriginFileSec: 0, bodyEndFileSec: 10, tailEndFileSec: 12 }],
    clipWindows: [],
  });

  return { t, user, editorUser: t.withIdentity({ subject: editor }), viewerUser: t.withIdentity({ subject: viewer }), track, clip };
};

type World = Awaited<ReturnType<typeof setup>>;

const statusOf = async (world: World, input: string) => {
  const rows = await world.viewerUser.query(api.trackFreezes.statuses, { projectId });
  const row = rows.find((candidate) => candidate.trackId === String(world.track));

  if (!row) throw new Error("The frozen track has no status.");
  log.push({ input, stale: row.stale, edited: row.edited });

  return row;
};

test("a collaborator's change to a locked input or a clip shows in the next status", async () => {
  const world = await setup();
  expect(await statusOf(world, "committed freeze")).toMatchObject({ stale: false, edited: false });

  await world.editorUser.mutation(api.tracks.serverSetVolume, { trackId: String(world.track), volume: 0.2 });
  expect(await statusOf(world, "mixer volume changed")).toMatchObject({ stale: false, edited: false });

  await world.editorUser.mutation(api.clips.serverMoveMany, { moves: [{ clipId: String(world.clip), startSec: 4 }] });
  expect(await statusOf(world, "clip moved by the editor")).toMatchObject({ stale: false, edited: true });

  await world.editorUser.mutation(api.clips.serverMoveMany, { moves: [{ clipId: String(world.clip), startSec: 0 }] });
  expect(await statusOf(world, "clip moved back")).toMatchObject({ stale: false, edited: false });

  // The guard refuses a device edit on a frozen track; an older client or a replaced sample reaches the row another way.
  await world.t.run(async (ctx) => {
    const row = await ctx.db.query("effects").first();

    if (!row) throw new Error("No effect row.");
    await ctx.db.patch(row._id, { params: { ...row.params, thresholdDb: -30 } });
  });

  expect(await statusOf(world, "device parameter changed")).toMatchObject({ stale: true, edited: false });
});

test('setPan clamps values, rejects non-finite input, no-ops unchanged values, and permits editors on frozen tracks', async () => {
  const world = await setup()

  await world.user.mutation(api.tracks.setPan, { trackId: world.track, pan: -4 })
  expect(await world.t.run(async (ctx) => (
    (await ctx.db.query('mixerChannels').first())?.pan
  ))).toBe(-1)

  await world.editorUser.mutation(api.tracks.serverSetPan, { trackId: String(world.track), pan: 4 })
  expect(await world.t.run(async (ctx) => (
    (await ctx.db.query('mixerChannels').first())?.pan
  ))).toBe(1)

  await world.editorUser.mutation(api.tracks.serverSetPan, { trackId: String(world.track), pan: 0.3 })

  const beforeNoop = await world.t.run(async (ctx) => (
    (await ctx.db.query('projects').first())?.revision
  ))

  await world.editorUser.mutation(api.tracks.serverSetPan, { trackId: String(world.track), pan: 0.3 })

  const afterNoop = await world.t.run(async (ctx) => (
    (await ctx.db.query('projects').first())?.revision
  ))

  expect(afterNoop).toBe(beforeNoop)

  await expect(world.editorUser.mutation(api.tracks.serverSetPan, {
    trackId: String(world.track),
    pan: Number.NaN,
  })).rejects.toThrow()

  await expect(world.viewerUser.mutation(api.tracks.serverSetPan, {
    trackId: String(world.track),
    pan: 0,
  })).rejects.toThrow()
})

test("a viewer reads the status, a stranger does not, and a render in progress has none", async () => {
  const world = await setup();
  expect((await world.viewerUser.query(api.trackFreezes.statuses, { projectId })).length).toBe(1);
  await expect(world.t.withIdentity({ subject: "stranger" }).query(api.trackFreezes.statuses, { projectId })).rejects.toThrow();

  await world.t.run(async (ctx) => {
    const row = await ctx.db.query("trackFreezes").first();

    if (row) await ctx.db.patch(row._id, { state: "rendering" });
  });

  expect(await world.viewerUser.query(api.trackFreezes.statuses, { projectId })).toEqual([]);
});
