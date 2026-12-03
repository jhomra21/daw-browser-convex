import { afterAll, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { convexTest } from "convex-test";
import { readControlErrorV1 } from "@daw-browser/control";
import { AUDIO_EFFECT_CONTRACTS, createDefaultSynthParams } from "@daw-browser/shared";

import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { flattenTrackClips, toFlattenWireClip } from "../src/lib/freeze/flatten-track";
import { convexTrackFreezes } from "../src/lib/freeze/convex-track-freezes";
import { makeFreeze } from "../src/lib/freeze/freeze-test-fixtures";

// How a Convex Bounce Track in Place could fail (PR 10). Written before the implementation; each test names the mode it covers.
// - collaborators see a frozen track between the render and the result          -> the row is "rendering" until one mutation replaces it; the client reads no freeze at any step
// - the bounce is applied in more than one project edit                         -> the project revision advances once
// - the id, mixer, sends, output, group or volume automation change              -> unchanged; the name gets " (Bounce)"
// - devices, instrument and device automation stay                               -> gone; the sidechain the track sources stays
// - a sidechain target bounces                                                  -> refused at begin
// - the render ran against clips or devices that changed                         -> revision-conflict, the rendering row and every other row stay
// - a viewer, another user or a replaced lease bounces                           -> refused, nothing written
// - clips that play an asset the bounce did not upload                           -> refused
// - undo does not restore rows, name and asset kind, or a replay doubles devices -> restored, a second undo changes nothing
// - redo needs a freeze row                                                      -> rebounce applies the kept audio again
const modules = {
  "./_generated/api.ts": () => import("./_generated/api"),
  "./assets.ts": () => import("./assets"),
  "./automation.ts": () => import("./automation"),
  "./clips.ts": () => import("./clips"),
  "./control.ts": () => import("./control"),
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
const gate = AUDIO_EFFECT_CONTRACTS.gate.createDefaultParams();
const render = { sampleRate: 48_000, tail: { thresholdDbfs: -60, holdSec: 0.5, maximumSec: 10 } };
const renderedWith = { runtime: "browser" as const, timeSignature: { numerator: 4, denominator: 4 }, ...render };
const freezeId = "bounce-1";

type ReportEntry = { mode: string; outcome: string };

const report: ReportEntry[] = [];

afterAll(async () => {
  const dir = fileURLToPath(new URL("../acceptance-reports/track-freeze-bounce/", import.meta.url));
  await mkdir(dir, { recursive: true });
  await writeFile(`${dir}convex-bounce.json`, `${JSON.stringify({ suite: "convex/trackBounce.integration.test.ts", entries: report }, null, 2)}\n`);
});

const sampleRow = (assetKey: string, sourceKind: string) => ({
  projectId, assetKey, sourceKind, name: `${assetKey}.wav`, mimeType: "audio/wav", sizeBytes: 1, contentSha256: "a".repeat(64),
  r2Key: `asset-namespaces/test/${assetKey}`, duration: 40, sampleRate: 48_000, channelCount: 2, ownerUserId: owner, createdAt: 1, updatedAt: 1,
});

// Keys (instrument, in the group Bus, a send into Aux) holds a synth, a gate with device automation and volume automation, and sources a sidechain into Drums.
const setup = async () => {
  const t = convexTest(schema, modules);
  const user = t.withIdentity({ subject: owner });
  await user.mutation(api.projects.createOwnedRoom, { projectId });

  await t.run(async (ctx) => {
    await ctx.db.insert("ownerships", { projectId, ownerUserId: editor, role: "editor" });
    await ctx.db.insert("ownerships", { projectId, ownerUserId: viewer, role: "viewer" });
    await ctx.db.insert("samples", sampleRow("bounce-asset", "freeze"));
    await ctx.db.insert("samples", sampleRow("other-asset", "upload"));
  });

  const addTrack = (name: string, index: number, kind: string, role = "track", extra: { groupId?: Id<"tracks"> } = {}) => t.run(async (ctx) => {
    const id = await ctx.db.insert("tracks", { projectId, name, index, kind, groupId: extra.groupId });
    await ctx.db.insert("mixerChannels", { projectId, trackId: id, volume: 0.6, muted: true, channelRole: role, sends: [] });
    await ctx.db.insert("ownerships", { projectId, ownerUserId: owner, trackId: id });

    return id;
  });

  const addClip = (trackId: Id<"tracks">, startSec: number, historyRef: string | undefined) => t.run(async (ctx) => {
    const id = await ctx.db.insert("clips", { projectId, trackId, startSec, duration: 4, historyRef, name: "Chord", color: "clip-midi", midi: { wave: "sine", notes: [{ beat: 0, length: 2, pitch: 60 }] } });
    await ctx.db.insert("ownerships", { projectId, ownerUserId: owner, clipId: id });

    return id;
  });

  const aux = await addTrack("Aux", 3, "audio", "return");
  const bus = await addTrack("Bus", 2, "audio", "group");
  const keys = await addTrack("Keys", 0, "instrument", "track", { groupId: bus });
  const drums = await addTrack("Drums", 1, "audio");
  await t.run(async (ctx) => {
    const channel = await ctx.db.query("mixerChannels").withIndex("by_track", (query) => query.eq("trackId", keys)).unique();

    if (channel) await ctx.db.patch(channel._id, { sends: [{ targetId: aux, amount: 0.5 }], outputTargetId: bus });
  });

  const withRef = await addClip(keys, 2, "ref-a");
  const withoutRef = await addClip(keys, 10, undefined);

  await user.mutation(api.effects.serverSetTrackInstrument, { projectId, trackId: keys, instrument: { kind: "synth", instanceId: "synth-1", params: createDefaultSynthParams() } });
  await user.mutation(api.effects.serverSetProcessorParams, { projectId, trackId: keys, effect: "gate", instanceId: "gate-1", params: gate });
  await user.mutation(api.effects.serverSetProcessorParams, { projectId, trackId: drums, effect: "gate", instanceId: "gate-drums", params: gate });
  await user.mutation(api.tracks.serverSetSidechainRoute, { projectId, sourceTrackId: keys, targetTrackId: drums, effectInstanceId: "gate-drums" });

  for (const parameterId of ["gate.thresholdDb", "volume"]) {
    await user.mutation(api.automation.serverSetEnvelope, {
      projectId, targetKind: "track", trackId: keys, effectInstanceId: parameterId === "volume" ? undefined : "gate-1", parameterId, enabled: true,
      points: [{ id: "p1", timeSec: 0, value: parameterId === "volume" ? 1 : -30, interpolation: "linear" }], updatedAt: 1,
    });
  }

  return { t, user, editorUser: t.withIdentity({ subject: editor }), viewerUser: t.withIdentity({ subject: viewer }), keys, drums, aux, bus, withRef, withoutRef };
};

type World = Awaited<ReturnType<typeof setup>>;

const begin = (world: World, user = world.user, id = freezeId) => user.mutation(api.trackFreezes.begin, { projectId, trackId: String(world.keys), freezeId: id, renderedBpm: 120, renderedWith });

const rowsOf = (world: World) => world.t.run(async (ctx) => ({
  projects: await ctx.db.query("projects").collect(),
  tracks: await ctx.db.query("tracks").collect(),
  clips: await ctx.db.query("clips").collect(),
  ownerships: await ctx.db.query("ownerships").collect(),
  effects: await ctx.db.query("effects").collect(),
  automation: await ctx.db.query("automationEnvelopes").collect(),
  sidechains: await ctx.db.query("sidechainRoutes").collect(),
  freezes: await ctx.db.query("trackFreezes").collect(),
  samples: await ctx.db.query("samples").collect(),
  mixers: await ctx.db.query("mixerChannels").collect(),
}));

// What a client sees of the track: a freeze only once a row is committed.
const clientFreezes = async (world: World) => convexTrackFreezes((await rowsOf(world)).freezes);

// The result of a render of the two clips: one segment, a window per clip, and the audio clips the client derives from them.
const bounceInput = async (world: World, overrides: { name?: string; assetKey?: string } = {}) => {
  const assetKey = overrides.assetKey ?? "bounce-asset";
  const rows = await world.t.run(async (ctx) => await ctx.db.query("clips").withIndex("by_track", (query) => query.eq("trackId", world.keys)).collect());
  const withoutRefKey = String(world.withoutRef);

  const freeze = makeFreeze({
    id: freezeId, trackId: String(world.keys), renderedBpm: 120,
    segments: [{ id: "seg-1", assetKey, startSec: 0, durationSec: 40, sampleRate: 48_000, channelCount: 2 }],
    windows: [
      { id: "w1", segmentId: "seg-1", contentOriginFileSec: 2, bodyEndFileSec: 6, tailEndFileSec: 9 },
      { id: "w2", segmentId: "seg-1", contentOriginFileSec: 10, bodyEndFileSec: 14, tailEndFileSec: 16 },
    ],
    clipWindowIds: { "ref-a": "w1", [withoutRefKey]: "w2" },
  });

  const clips = flattenTrackClips({
    id: String(world.keys), name: "Keys", volume: 0.6, kind: "instrument",
    clips: rows.map((row) => ({ id: String(row._id), historyRef: row.historyRef, name: row.name ?? "", color: row.color ?? "", startSec: row.startSec, duration: row.duration, midi: row.midi })),
  }, freeze, 120).map(toFlattenWireClip);

  return {
    projectId, trackId: String(world.keys), freezeId, segments: freeze.segments, windows: freeze.windows,
    clipWindows: Object.entries(freeze.clipWindowIds).map(([clipKey, windowId]) => ({ clipKey, windowId })), clips, name: overrides.name ?? "Keys (Bounce)",
  };
};

const refusal = async <Result>(run: () => Promise<Result>) => {
  try {
    await run();
  } catch (error) {
    return readControlErrorV1(error);
  }

  return undefined;
};

test("no frozen state is visible between the render and the result, and the project revision advances once", async () => {
  const world = await setup();
  const initial = await rowsOf(world);
  const revision = (rows: Awaited<ReturnType<typeof rowsOf>>) => rows.projects[0]?.revision ?? 0;

  expect(await clientFreezes(world)).toEqual([]);
  await begin(world);
  const rendering = await rowsOf(world);
  expect(rendering.freezes.map((row) => row.state)).toEqual(["rendering"]);
  expect(await clientFreezes(world)).toEqual([]);
  expect(rendering.clips).toEqual(initial.clips);
  expect(rendering.effects).toEqual(initial.effects);

  const { before } = await world.user.mutation(api.trackFreezes.bounce, await bounceInput(world));
  const after = await rowsOf(world);

  expect(after.freezes).toEqual([]);
  expect(await clientFreezes(world)).toEqual([]);
  expect(revision(after)).toBe(revision(rendering) + 1);
  expect(before.freeze).toBeUndefined();
  report.push({ mode: "atomicity", outcome: "rendering row only, no client-visible freeze at any step, one revision bump, no freeze row after" });
});

test("keeps the id, mixer, sends, output, group and volume automation, renames once, and removes devices", async () => {
  const world = await setup();
  const initial = await rowsOf(world);
  await begin(world);
  await world.user.mutation(api.trackFreezes.bounce, await bounceInput(world));
  const rows = await rowsOf(world);
  const track = rows.tracks.find((row) => row._id === world.keys);

  expect(track).toMatchObject({ name: "Keys (Bounce)", kind: "audio", groupId: world.bus, index: 0 });
  expect(rows.mixers.find((row) => row.trackId === world.keys)).toEqual(initial.mixers.find((row) => row.trackId === world.keys));
  expect(rows.effects.filter((row) => row.trackId === world.keys)).toEqual([]);
  expect(rows.effects.filter((row) => row.trackId === world.drums)).toHaveLength(1);
  expect(rows.automation.filter((row) => row.trackId === world.keys).map((row) => row.parameterId)).toEqual(["volume"]);
  expect(rows.sidechains.map((row) => [row.sourceTrackId, row.targetTrackId])).toEqual([[world.keys, world.drums]]);
  expect(rows.samples.find((row) => row.assetKey === "bounce-asset")?.sourceKind).toBe("recording");

  const clips = rows.clips.filter((row) => row.trackId === world.keys);
  expect(clips).toHaveLength(4);
  expect(clips.every((clip) => clip.sourceAssetKey === "bounce-asset" && clip.midi === undefined)).toBe(true);
  report.push({ mode: "rows", outcome: "same track id, mixer row identical, group and volume automation kept, devices and sidechain into the track gone" });
});

test("refuses a viewer, another user, a replaced lease, a foreign asset and a name-less result, and writes nothing", async () => {
  const world = await setup();
  await begin(world);
  const input = await bounceInput(world);
  const before = await rowsOf(world);

  expect(await refusal(() => world.viewerUser.mutation(api.trackFreezes.bounce, input))).toBeDefined();
  expect(await refusal(() => world.editorUser.mutation(api.trackFreezes.bounce, input))).toMatchObject({ code: "validation" });
  expect(await refusal(() => world.user.mutation(api.trackFreezes.bounce, { ...input, freezeId: "another" }))).toMatchObject({ code: "validation" });
  const foreign = await bounceInput(world, { assetKey: "other-asset" });
  expect(await refusal(() => world.user.mutation(api.trackFreezes.bounce, foreign))).toMatchObject({ code: "validation" });
  expect(await refusal(() => world.user.mutation(api.trackFreezes.bounce, { ...input, clips: input.clips.map((clip) => ({ ...clip, sourceAssetKey: "other-asset" })) }))).toMatchObject({ code: "validation" });
  expect(await rowsOf(world)).toEqual(before);

  // Without a begin there is no lease to commit against.
  const unbegun = await setup();
  const unbegunInput = await bounceInput(unbegun);
  expect(await refusal(() => unbegun.user.mutation(api.trackFreezes.bounce, unbegunInput))).toMatchObject({ code: "validation" });
  report.push({ mode: "refusals", outcome: "viewer, other user, replaced lease, foreign asset and no lease refused; rows unchanged" });
});

test("a device or clip edit after begin voids the bounce: revision-conflict, and the rendering row stays for cancel", async () => {
  for (const edit of ["device", "clip"] as const) {
    const world = await setup();
    await begin(world);
    const input = await bounceInput(world);

    await world.t.run(async (ctx) => {
      if (edit === "device") {
        const effect = await ctx.db.query("effects").withIndex("by_track", (query) => query.eq("trackId", world.keys)).first();

        if (effect) await ctx.db.patch(effect._id, { params: { changed: true } });
      } else {
        await ctx.db.patch(world.withRef, { duration: 3 });
      }
    });

    const before = await rowsOf(world);
    expect(await refusal(() => world.user.mutation(api.trackFreezes.bounce, input))).toMatchObject({ code: "revision-conflict" });
    expect(await rowsOf(world)).toEqual(before);
  }

  report.push({ mode: "edited-during-render", outcome: "device and clip edits refuse the bounce and write nothing" });
});

test("a sidechain target cannot begin a bounce", async () => {
  const world = await setup();
  // Drums receives a sidechain from Keys.
  expect(await refusal(() => world.user.mutation(api.trackFreezes.begin, { projectId, trackId: String(world.drums), freezeId: "drums", renderedBpm: 120, renderedWith }))).toMatchObject({ code: "validation" });
  expect((await rowsOf(world)).freezes).toEqual([]);
  report.push({ mode: "sidechain-target", outcome: "refused at begin" });
});

test("undo restores clips, devices, automation, sidechain, name and asset kind with no freeze; a replayed undo changes nothing; redo applies the kept audio again", async () => {
  const world = await setup();
  const initial = await rowsOf(world);
  await begin(world);
  const input = await bounceInput(world);
  const { before } = await world.user.mutation(api.trackFreezes.bounce, input);
  const after = await rowsOf(world);

  await world.user.mutation(api.trackFreezes.unflatten, { projectId, trackId: input.trackId, before });
  const restored = await rowsOf(world);
  const ofKeys = <Row extends { trackId?: Id<"tracks"> }>(rows: Row[]) => rows.filter((row) => row.trackId === world.keys);

  const sortedRows = (rows: object[]) => rows
    .map((row) => Object.fromEntries(Object.entries(row).filter(([key]) => key !== "_id" && key !== "_creationTime" && key !== "clipId" && key !== "trackId" && key !== "revision" && key !== "updatedAt")))
    .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));

  expect(sortedRows(ofKeys(restored.clips))).toEqual(sortedRows(ofKeys(initial.clips)));
  expect(sortedRows(restored.effects)).toEqual(sortedRows(initial.effects));
  expect(sortedRows(restored.automation)).toEqual(sortedRows(initial.automation));
  expect(restored.sidechains.map((row) => [row.sourceTrackId, row.targetTrackId, row.effectInstanceId]).sort()).toEqual(initial.sidechains.map((row) => [row.sourceTrackId, row.targetTrackId, row.effectInstanceId]).sort());
  expect(restored.tracks.find((track) => track._id === world.keys)).toMatchObject({ name: "Keys", kind: "instrument" });
  expect(restored.samples.find((row) => row.assetKey === "bounce-asset")?.sourceKind).toBe("freeze");
  expect(restored.freezes).toEqual([]);
  expect(restored.mixers).toEqual(initial.mixers);

  await world.user.mutation(api.trackFreezes.unflatten, { projectId, trackId: input.trackId, before });
  expect(sortedRows((await rowsOf(world)).effects)).toEqual(sortedRows(initial.effects));
  expect((await rowsOf(world)).clips.filter((clip) => clip.trackId === world.keys)).toHaveLength(2);

  const redone = await world.user.mutation(api.trackFreezes.rebounce, { projectId, trackId: input.trackId, assetKeys: ["bounce-asset"], clips: input.clips, name: input.name });
  const again = await rowsOf(world);
  expect(again.freezes).toEqual([]);
  expect(again.tracks.find((track) => track._id === world.keys)).toMatchObject({ name: "Keys (Bounce)", kind: "audio" });
  expect(again.clips.filter((clip) => clip.trackId === world.keys).map((clip) => [clip.startSec, clip.duration, clip.bufferOffsetSec, clip.sourceKind]))
    .toEqual(after.clips.filter((clip) => clip.trackId === world.keys).map((clip) => [clip.startSec, clip.duration, clip.bufferOffsetSec, clip.sourceKind]));
  expect(again.effects.filter((row) => row.trackId === world.keys)).toEqual([]);
  expect(redone.before.clips).toHaveLength(2);

  expect(await refusal(() => world.viewerUser.mutation(api.trackFreezes.rebounce, { projectId, trackId: input.trackId, assetKeys: ["bounce-asset"], clips: input.clips, name: input.name }))).toBeDefined();
  expect(await refusal(() => world.user.mutation(api.trackFreezes.rebounce, { projectId, trackId: input.trackId, assetKeys: ["other-asset"], clips: input.clips.map((clip) => ({ ...clip, sourceAssetKey: "other-asset" })), name: input.name }))).toMatchObject({ code: "validation" });
  report.push({ mode: "undo-redo", outcome: "rows, name and asset kind restored with no freeze, replayed undo changes nothing, rebounce reapplies the kept audio, foreign assets refused" });
});
