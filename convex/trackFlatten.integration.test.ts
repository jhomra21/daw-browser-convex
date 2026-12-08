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
import { readTrackFreezeFingerprints } from "./trackFreezeFingerprints";

// How a Convex Flatten could fail (PR 9). Written before the implementation; each test names the mode it covers.
// - flattening a track that is not frozen, is mid-render, or whose freeze is not the one the caller read      -> refused
// - flattening after a locked input changed                                                                    -> refused (stale), nothing written
// - a viewer flattens                                                                                          -> refused
// - clips that point at an asset the freeze does not own                                                       -> refused, nothing written
// - devices, instrument, arp, device automation, sidechain into the track survive                              -> all gone; volume automation, mixer, source sidechain stay
// - the freeze asset stays hidden as a freeze file while clips use it                                          -> becomes a recording
// - a collaborator edits devices afterwards                                                                    -> refused: no device is left to edit, the instrument add is allowed (an ordinary track)
// - undo does not restore rows, the freeze or the asset kind, or a replay doubles the clips                    -> every row back, the freeze keyed to the new clip ids, a second undo refused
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

type ReportEntry = { mode: string; outcome: string; detail?: string };

const report: ReportEntry[] = [];

afterAll(async () => {
  const dir = fileURLToPath(new URL("../acceptance-reports/track-freeze-flatten/", import.meta.url));
  await mkdir(dir, { recursive: true });
  await writeFile(`${dir}convex-flatten.json`, `${JSON.stringify({ suite: "convex/trackFlatten.integration.test.ts", entries: report }, null, 2)}\n`);
});

const sampleRow = (assetKey: string, sourceKind: string) => ({
  projectId, assetKey, sourceKind, name: `${assetKey}.wav`, mimeType: "audio/wav", sizeBytes: 1, contentSha256: "a".repeat(64),
  r2Key: `asset-namespaces/test/${assetKey}`, duration: 40, sampleRate: 48_000, channelCount: 2, ownerUserId: owner, createdAt: 1, updatedAt: 1,
});

// Keys (instrument) holds a synth, a gate with device automation, a sidechain into it and volume automation; Drums is the sidechain source and target.
const setup = async (options: { frozen?: boolean } = {}) => {
  const t = convexTest(schema, modules);
  const user = t.withIdentity({ subject: owner });
  await user.mutation(api.projects.createOwnedRoom, { projectId });

  await t.run(async (ctx) => {
    await ctx.db.insert("ownerships", { projectId, ownerUserId: editor, role: "editor" });
    await ctx.db.insert("ownerships", { projectId, ownerUserId: viewer, role: "viewer" });
    await ctx.db.insert("samples", sampleRow("freeze-asset-1", "freeze"));
    await ctx.db.insert("samples", sampleRow("other-asset", "upload"));
  });

  const addTrack = (name: string, index: number, kind: string) => t.run(async (ctx) => {
    const id = await ctx.db.insert("tracks", { projectId, name, index, kind });
    await ctx.db.insert("mixerChannels", { projectId, trackId: id, volume: 0.6, muted: true, channelRole: "track", sends: [] });
    await ctx.db.insert("ownerships", { projectId, ownerUserId: owner, trackId: id });

    return id;
  });

  const addClip = (trackId: Id<"tracks">, startSec: number, historyRef: string | undefined) => t.run(async (ctx) => {
    const id = await ctx.db.insert("clips", { projectId, trackId, startSec, duration: 4, historyRef, name: "Chord", color: "clip-midi", midi: { wave: "sine", notes: [{ beat: 0, length: 2, pitch: 60 }] } });
    await ctx.db.insert("ownerships", { projectId, ownerUserId: owner, clipId: id });

    return id;
  });

  const keys = await addTrack("Keys", 0, "instrument");
  const drums = await addTrack("Drums", 1, "audio");
  const withRef = await addClip(keys, 2, "ref-a");
  const withoutRef = await addClip(keys, 10, undefined);

  await user.mutation(api.effects.serverSetTrackInstrument, { projectId, trackId: keys, instrument: { kind: "synth", instanceId: "synth-1", params: createDefaultSynthParams() } });
  await user.mutation(api.effects.serverSetProcessorParams, { projectId, trackId: keys, effect: "gate", instanceId: "gate-1", params: gate });
  await user.mutation(api.effects.serverSetProcessorParams, { projectId, trackId: drums, effect: "gate", instanceId: "gate-drums", params: gate });
  await user.mutation(api.tracks.serverSetSidechainRoute, { projectId, sourceTrackId: drums, targetTrackId: keys, effectInstanceId: "gate-1" });
  await user.mutation(api.tracks.serverSetSidechainRoute, { projectId, sourceTrackId: keys, targetTrackId: drums, effectInstanceId: "gate-drums" });

  for (const parameterId of ["gate.thresholdDb", "volume", "pan"]) {
    await user.mutation(api.automation.serverSetEnvelope, {
      projectId, targetKind: "track", trackId: keys, effectInstanceId: parameterId !== "gate.thresholdDb" ? undefined : "gate-1", parameterId, enabled: true,
      points: [{ id: "p1", timeSec: 0, value: parameterId === "gate.thresholdDb" ? -30 : 1, interpolation: "linear" }], updatedAt: 1,
    });
  }

  const fingerprints = await t.run(async (ctx) => {
    const track = await ctx.db.get(keys);

    if (!track) throw new Error("Keys is missing.");
    const { lockedInputsFingerprint, clipsFingerprint } = await readTrackFreezeFingerprints(ctx, track, render);

    return { lockedInputsFingerprint, clipsFingerprint };
  });

  const freezeId = "freeze-keys";

  if (options.frozen !== false) {
    await t.run(async (ctx) => {
      await ctx.db.insert("trackFreezes", {
        projectId, trackId: keys, freezeId, state: "frozen", startedBy: owner, createdAt: 1, renderedBpm: 120,
        renderedWith: { runtime: "browser", timeSignature: { numerator: 4, denominator: 4 }, ...render },
        segments: [{ id: "seg-1", assetKey: "freeze-asset-1", startSec: 0, durationSec: 40, sampleRate: 48_000, channelCount: 2 }],
        windows: [
          { id: "w1", segmentId: "seg-1", contentOriginFileSec: 2, bodyEndFileSec: 6, tailEndFileSec: 9 },
          { id: "w2", segmentId: "seg-1", contentOriginFileSec: 10, bodyEndFileSec: 14, tailEndFileSec: 16 },
        ],
        clipWindows: [{ clipKey: "ref-a", windowId: "w1" }, { clipKey: String(withoutRef), windowId: "w2" }],
        lockedInputsFingerprint: fingerprints.lockedInputsFingerprint, clipsFingerprintAtFreeze: fingerprints.clipsFingerprint,
      });
    });
  }

  return { t, user, editorUser: t.withIdentity({ subject: editor }), viewerUser: t.withIdentity({ subject: viewer }), keys, drums, withRef, withoutRef, freezeId };
};

type World = Awaited<ReturnType<typeof setup>>;

// The clips the client sends: what the frozen track plays at 120 bpm.
const flattenInput = async (world: World, bpm = 120) => {
  const rows = await world.t.run(async (ctx) => ({ freezes: await ctx.db.query("trackFreezes").collect(), clips: await ctx.db.query("clips").withIndex("by_track", (query) => query.eq("trackId", world.keys)).collect() }));
  const [freeze] = convexTrackFreezes(rows.freezes);

  if (!freeze) throw new Error("Keys is not frozen.");

  const clips = flattenTrackClips({
    id: String(world.keys), name: "Keys", volume: 0.6, kind: "instrument",
    clips: rows.clips.map((row) => ({ id: String(row._id), historyRef: row.historyRef, name: row.name ?? "", color: row.color ?? "", startSec: row.startSec, duration: row.duration, midi: row.midi })),
  }, freeze, bpm).map(toFlattenWireClip);

  return { projectId, trackId: String(world.keys), freezeId: world.freezeId, clips };
};

const rowsOf = (world: World) => world.t.run(async (ctx) => ({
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

const refusal = async <Result>(run: () => Promise<Result>) => {
  try {
    await run();
  } catch (error) {
    return readControlErrorV1(error);
  }

  return undefined;
};

test("refuses a track that is not frozen, a stale freeze, a viewer, another freeze id and foreign assets, and writes nothing", async () => {
  const unfrozen = await setup({ frozen: false });
  expect(await refusal(() => unfrozen.user.mutation(api.trackFreezes.flatten, { projectId, trackId: String(unfrozen.keys), freezeId: "none", clips: [] }))).toMatchObject({ code: "validation" });

  const world = await setup();
  const input = await flattenInput(world);
  const before = await rowsOf(world);

  expect(await refusal(() => world.viewerUser.mutation(api.trackFreezes.flatten, input))).toBeDefined();
  expect(await refusal(() => world.user.mutation(api.trackFreezes.flatten, { ...input, freezeId: "another" }))).toMatchObject({ code: "validation" });
  expect(await refusal(() => world.user.mutation(api.trackFreezes.flatten, { ...input, clips: input.clips.map((clip) => ({ ...clip, sourceAssetKey: "other-asset" })) }))).toMatchObject({ code: "validation" });
  expect(await rowsOf(world)).toEqual(before);

  // A locked input changes behind the freeze (written straight to the row, as an old client could).
  await world.t.run(async (ctx) => {
    const effect = await ctx.db.query("effects").withIndex("by_track", (query) => query.eq("trackId", world.keys)).first();

    if (effect) await ctx.db.patch(effect._id, { params: { changed: true } });
  });
  const staleBefore = await rowsOf(world);
  expect(await refusal(() => world.user.mutation(api.trackFreezes.flatten, input))).toMatchObject({ code: "revision-conflict" });
  expect(await rowsOf(world)).toEqual(staleBefore);
  report.push({ mode: "refusals", outcome: "not-frozen, wrong freeze, viewer, foreign asset and stale write nothing" });
});

test("replaces the clips, removes every device and keeps the mixer, volume automation and the sidechain it sources", async () => {
  const world = await setup();
  const input = await flattenInput(world);
  await world.editorUser.mutation(api.trackFreezes.flatten, input);
  const rows = await rowsOf(world);

  expect(rows.freezes).toEqual([]);
  expect(rows.tracks.find((track) => track._id === world.keys)?.kind).toBe("audio");
  expect(rows.effects.filter((row) => row.trackId === world.keys)).toEqual([]);
  expect(rows.effects.filter((row) => row.trackId === world.drums)).toHaveLength(1);
  expect(rows.automation.filter((row) => row.trackId === world.keys).map((row) => row.parameterId).sort()).toEqual(["pan", "volume"]);
  expect(rows.sidechains.map((row) => [row.sourceTrackId, row.targetTrackId])).toEqual([[world.keys, world.drums]]);
  expect(rows.mixers.find((row) => row.trackId === world.keys)).toMatchObject({ volume: 0.6, muted: true });

  const clips = rows.clips.filter((row) => row.trackId === world.keys).sort((left, right) => left.startSec - right.startSec);
  expect(clips.map((clip) => [clip.startSec, clip.duration, clip.bufferOffsetSec, clip.sourceAssetKey, clip.sourceKind, clip.midi])).toEqual(
    input.clips.map((clip) => [clip.startSec, clip.duration, clip.bufferOffsetSec, "freeze-asset-1", "recording", undefined]).sort((left, right) => Number(left[0]) - Number(right[0])),
  );
  expect(clips).toHaveLength(4);
  expect(rows.ownerships.filter((row) => row.clipId !== undefined && clips.some((clip) => clip._id === row.clipId))).toHaveLength(4);
  expect(rows.samples.find((row) => row.assetKey === "freeze-asset-1")?.sourceKind).toBe("recording");
  expect(rows.samples.find((row) => row.assetKey === "freeze-asset-1")?.name).toBe("Keys (Flattened).wav");

  // The track is an ordinary audio track now: no device is left, and devices can be added again.
  await world.editorUser.mutation(api.effects.serverSetProcessorParams, { projectId, trackId: world.keys, effect: "gate", instanceId: "gate-2", params: gate });
  report.push({ mode: "flatten", outcome: "clips, devices, automation, sidechain, mixer, asset kind as expected" });
});

test("a second Flatten is refused, and device edits on the flattened track are an ordinary track's", async () => {
  const world = await setup();
  const input = await flattenInput(world);
  await world.user.mutation(api.trackFreezes.flatten, input);
  expect(await refusal(() => world.user.mutation(api.trackFreezes.flatten, input))).toMatchObject({ code: "validation" });
  expect(await refusal(() => world.user.mutation(api.effects.serverRemoveAudioEffect, { projectId, targetType: "track", trackId: world.keys, effect: "gate", instanceId: "gate-1" }))).toBeUndefined();
  report.push({ mode: "flatten-twice", outcome: "refused" });
});

test("undo puts back clips, devices, automation, sidechain, freeze and asset kind; a replayed undo is refused; redo flattens again", async () => {
  const world = await setup();
  const input = await flattenInput(world);
  const before = await rowsOf(world);
  const { before: snapshot } = await world.user.mutation(api.trackFreezes.flatten, input);
  const after = await rowsOf(world);

  await world.user.mutation(api.trackFreezes.unflatten, { projectId, trackId: input.trackId, before: snapshot });
  const restored = await rowsOf(world);
  const ofKeys = <Row extends { trackId?: Id<"tracks"> }>(rows: Row[]) => rows.filter((row) => row.trackId === world.keys);

  const sortedRows = (rows: object[]) => rows
    .map((row) => Object.fromEntries(Object.entries(row).filter(([key]) => key !== "_id" && key !== "_creationTime" && key !== "clipId" && key !== "trackId" && key !== "revision")))
    .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));

  expect(sortedRows(ofKeys(restored.clips))).toEqual(sortedRows(ofKeys(before.clips)));
  expect(sortedRows(restored.effects)).toEqual(sortedRows(before.effects));
  expect(sortedRows(restored.automation)).toEqual(sortedRows(before.automation));
  expect(restored.sidechains.map((row) => [row.sourceTrackId, row.targetTrackId, row.effectInstanceId]).sort()).toEqual(before.sidechains.map((row) => [row.sourceTrackId, row.targetTrackId, row.effectInstanceId]).sort());
  expect(restored.tracks.find((track) => track._id === world.keys)?.kind).toBe("instrument");
  expect(restored.samples.find((row) => row.assetKey === "freeze-asset-1")?.sourceKind).toBe("freeze");
  expect(restored.ownerships.filter((row) => row.clipId !== undefined)).toHaveLength(before.ownerships.filter((row) => row.clipId !== undefined).length);

  // The freeze names the restored clips: the one with a history ref by it, the other by its new id.
  const [freeze] = restored.freezes;
  const newWithoutRef = restored.clips.find((clip) => clip.trackId === world.keys && clip.historyRef === undefined);
  expect(freeze?.clipWindows).toEqual([{ clipKey: "ref-a", windowId: "w1" }, { clipKey: String(newWithoutRef?._id), windowId: "w2" }]);
  expect(freeze?.freezeId).toBe(world.freezeId);

  expect(await refusal(() => world.user.mutation(api.trackFreezes.unflatten, { projectId, trackId: input.trackId, before: snapshot }))).toMatchObject({ code: "validation" });
  expect(await rowsOf(world)).toEqual(restored);

  // Redo is the same Flatten again and ends in the state the first one left.
  await world.user.mutation(api.trackFreezes.flatten, await flattenInput(world));
  const again = await rowsOf(world);
  expect(again.clips.filter((clip) => clip.trackId === world.keys).map((clip) => [clip.startSec, clip.duration, clip.bufferOffsetSec, clip.sourceKind])).toEqual(after.clips.filter((clip) => clip.trackId === world.keys).map((clip) => [clip.startSec, clip.duration, clip.bufferOffsetSec, clip.sourceKind]));
  expect(again.freezes).toEqual([]);
  report.push({ mode: "undo-redo", outcome: "rows restored, freeze keyed to new clip ids, replayed undo refused, redo flattens again" });
});
