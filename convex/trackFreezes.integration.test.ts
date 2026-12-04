import { afterAll, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { convexTest } from "convex-test";
import { projectSnapshotSchemaV1, projectSnapshotSchemaV2, readControlErrorV1, type ControlActionV1 } from "@daw-browser/control";
import { AUDIO_EFFECT_CONTRACTS, createDefaultSynthParams } from "@daw-browser/shared";

import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { deriveFrozenTrackClips } from "../src/lib/freeze/apply-track-freezes";
import { convexTrackFreezes } from "../src/lib/freeze/convex-track-freezes";

// Failure modes for Convex track freezes (PR 3). Written before the implementation; each test names the mode it covers.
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
const frozenMessage = /frozen/i;

type ReportEntry = { mode: string; operation: string; outcome: "accepted" | "rejected"; code?: string; message?: string };

const report: ReportEntry[] = [];

afterAll(async () => {
  const file = fileURLToPath(new URL("../acceptance-reports/track-freeze-convex/convex-guards.json", import.meta.url));
  await mkdir(fileURLToPath(new URL("../acceptance-reports/track-freeze-convex/", import.meta.url)), { recursive: true });
  await writeFile(file, `${JSON.stringify({ suite: "convex/trackFreezes.integration.test.ts", entries: report }, null, 2)}\n`);
});

const gate = AUDIO_EFFECT_CONTRACTS.gate.createDefaultParams();
const utility = AUDIO_EFFECT_CONTRACTS.utility.createDefaultParams();

const fadesWith = (fadeInSec: number) => ({ fadeInSec, fadeOutSec: 0, fadeInCurve: 0, fadeOutCurve: 0 });

const sampleRow = (assetKey: string, sourceKind: string, sizeBytes = 1) => ({
  projectId, assetKey, sourceKind, name: `${assetKey}.wav`, mimeType: "audio/wav", sizeBytes,
  contentSha256: "a".repeat(64), r2Key: `asset-namespaces/test/${assetKey}`,
  duration: 40, sampleRate: 48_000, channelCount: 2, ownerUserId: owner, createdAt: 1, updatedAt: 1,
});

type World = Awaited<ReturnType<typeof setup>>;

// A clip row that has a historyRef is keyed by it, like the client keys it (trackFreezeClipKey).
const historyRefOfA1 = "history-a1";

const setup = async (freeze: { state: "frozen" | "rendering"; leaseExpiresAt?: number } = { state: "frozen" }, options: { historyRefs?: boolean } = {}) => {
  const t = convexTest(schema, modules);
  const user = t.withIdentity({ subject: owner });
  await user.mutation(api.projects.createOwnedRoom, { projectId });

  await t.run(async (ctx) => {
    await ctx.db.insert("ownerships", { projectId, ownerUserId: editor, role: "editor" });
    await ctx.db.insert("ownerships", { projectId, ownerUserId: viewer, role: "viewer" });
    await ctx.db.insert("samples", sampleRow("asset-1", "upload"));
    await ctx.db.insert("samples", sampleRow("freeze-asset-1", "freeze"));
  });

  const addTrack = (name: string, index: number, kind: string) => t.run(async (ctx) => {
    const id = await ctx.db.insert("tracks", { projectId, name, index, kind });
    await ctx.db.insert("mixerChannels", { projectId, trackId: id, volume: 0.8, channelRole: "track", sends: [] });
    await ctx.db.insert("ownerships", { projectId, ownerUserId: owner, trackId: id });

    return id;
  });

  const addClip = (trackId: Id<"tracks">, startSec: number, kind: "audio" | "midi") => t.run(async (ctx) => {
    const id = await ctx.db.insert("clips", kind === "audio"
      ? {
        projectId, trackId, startSec, duration: 10, historyRef: options.historyRefs && startSec === 0 ? historyRefOfA1 : undefined, sourceAssetKey: "asset-1", sourceKind: "upload", sourceDurationSec: 40,
        sourceSampleRate: 48_000, sourceChannelCount: 2, fades: fadesWith(1),
      }
      : { projectId, trackId, startSec, duration: 8, midi: { wave: "sine", notes: [{ beat: 0, length: 1, pitch: 60 }] } });

    await ctx.db.insert("ownerships", { projectId, ownerUserId: owner, clipId: id });

    return id;
  });

  const audio = await addTrack("Frozen audio", 0, "audio");
  const midi = await addTrack("Frozen midi", 1, "instrument");
  const plain = await addTrack("Plain", 2, "audio");
  const source = await addTrack("Sidechain source", 3, "audio");

  const clips = {
    a1: await addClip(audio, 0, "audio"),
    a2: await addClip(audio, 20, "audio"),
    m1: await addClip(midi, 0, "midi"),
    p1: await addClip(plain, 0, "audio"),
  };

  // Devices are written through the real mutations while the track is still unfrozen.
  await user.mutation(api.effects.serverSetProcessorParams, { projectId, trackId: audio, effect: "gate", instanceId: "gate-1", params: gate });
  await user.mutation(api.effects.serverSetProcessorParams, { projectId, trackId: audio, effect: "utility", instanceId: "utility-1", params: utility });
  await user.mutation(api.automation.serverSetEnvelope, {
    projectId, targetKind: "track", trackId: audio, effectInstanceId: "gate-1", parameterId: "gate.thresholdDb", enabled: true,
    points: [{ id: "p1", timeSec: 0, value: -30, interpolation: "linear" }], updatedAt: 1,
  });
  await user.mutation(api.tracks.serverSetSidechainRoute, { projectId, sourceTrackId: source, targetTrackId: audio, effectInstanceId: "gate-1" });
  await user.mutation(api.effects.serverSetProcessorParams, { projectId, trackId: plain, effect: "gate", instanceId: "gate-plain", params: gate });
  await user.mutation(api.effects.serverSetTrackInstrument, { projectId, trackId: midi, instrument: { kind: "synth", instanceId: "synth-1", params: createDefaultSynthParams() } });
  await user.mutation(api.effects.serverSetArpeggiatorParams, {
    projectId, trackId: midi, params: { enabled: true, pattern: "up", rate: "1/8", gate: 0.5, hold: false },
  });

  const freezeRow = (trackId: Id<"tracks">, windows: Array<{ id: string; clip: Id<"clips"> }>) => ({
    projectId, trackId, freezeId: `freeze-${windows[0]?.id}`, state: freeze.state, startedBy: owner, createdAt: 1,
    leaseExpiresAt: freeze.leaseExpiresAt,
    renderedBpm: 120,
    renderedWith: { runtime: "browser" as const, timeSignature: { numerator: 4, denominator: 4 }, sampleRate: 48_000, tail: { thresholdDbfs: -60, holdSec: 0.5, maximumSec: 10 } },
    segments: [{ id: "seg-1", assetKey: "freeze-asset-1", startSec: 0, durationSec: 40, sampleRate: 48_000, channelCount: 2 as const }],
    windows: windows.map((window, index) => ({ id: window.id, segmentId: "seg-1", contentOriginFileSec: index * 20, bodyEndFileSec: index * 20 + 10, tailEndFileSec: index * 20 + 12 })),
    clipWindows: windows.map((window) => ({ clipKey: window.clip === clips.a1 && options.historyRefs ? historyRefOfA1 : String(window.clip), windowId: window.id })),
    lockedInputsFingerprint: "locked", clipsFingerprintAtFreeze: "clips",
  });

  await t.run(async (ctx) => {
    await ctx.db.insert("trackFreezes", freezeRow(audio, [{ id: "w-a1", clip: clips.a1 }, { id: "w-a2", clip: clips.a2 }]));
    await ctx.db.insert("trackFreezes", freezeRow(midi, [{ id: "w-m1", clip: clips.m1 }]));
  });

  return { t, user, editorUser: t.withIdentity({ subject: editor }), viewerUser: t.withIdentity({ subject: viewer }), audio, midi, plain, source, clips };
};

const state = (world: World) => world.t.run(async (ctx) => ({
  revision: (await ctx.db.query("projects").first())?.revision,
  effects: await ctx.db.query("effects").collect(),
  automation: await ctx.db.query("automationEnvelopes").collect(),
  sidechains: await ctx.db.query("sidechainRoutes").collect(),
  clips: await ctx.db.query("clips").collect(),
  freezes: await ctx.db.query("trackFreezes").collect(),
}));

const attempt = async <Result>(mode: string, operation: string, run: () => Promise<Result>): Promise<ReportEntry> => {
  try {
    await run();
    const entry: ReportEntry = { mode, operation, outcome: "accepted" };
    report.push(entry);

    return entry;
  } catch (error) {
    const typed = readControlErrorV1(error);
    const entry: ReportEntry = { mode, operation, outcome: "rejected", code: typed?.code, message: typed?.message ?? String(error) };
    report.push(entry);

    return entry;
  }
};

/** A refused write is a typed validation error, changes no row and does not advance the revision. */
const expectRefused = async <Result>(world: World, mode: string, operation: string, run: () => Promise<Result>) => {
  const before = await state(world);
  const entry = await attempt(mode, operation, run);

  expect(entry).toMatchObject({ outcome: "rejected", code: "validation" });
  expect(entry.message).toMatch(frozenMessage);
  expect(await state(world)).toEqual(before);
};

const expectAccepted = async <Result>(mode: string, operation: string, run: () => Promise<Result>) => {
  expect(await attempt(mode, operation, run)).toMatchObject({ outcome: "accepted" });
};

test("device-edits-refused: every device writer on a frozen track is refused and writes nothing", async () => {
  const world = await setup();
  const { user, audio, midi } = world;
  const trackId = audio;
  const flipped = { ...gate, state: { ...gate.state, flip: true } };

  await expectRefused(world, "device-edits-refused", "effects.serverSetProcessorParams change", () => user.mutation(api.effects.serverSetProcessorParams, { projectId, trackId, effect: "gate", instanceId: "gate-1", params: flipped }));
  await expectRefused(world, "device-edits-refused", "effects.serverSetProcessorParams add", () => user.mutation(api.effects.serverSetProcessorParams, { projectId, trackId, effect: "utility", instanceId: "utility-2", params: utility }));
  await expectRefused(world, "device-edits-refused", "effects.serverReorderAudioEffects", () => user.mutation(api.effects.serverReorderAudioEffects, {
    projectId, targetType: "track", trackId, order: [{ id: "utility-1", kind: "utility" }, { id: "gate-1", kind: "gate" }],
  }));
  await expectRefused(world, "device-edits-refused", "effects.serverRemoveAudioEffect", () => user.mutation(api.effects.serverRemoveAudioEffect, { projectId, targetType: "track", trackId, effect: "utility", instanceId: "utility-1" }));
  await expectRefused(world, "device-edits-refused", "effects.serverRestoreChain", () => user.mutation(api.effects.serverRestoreChain, { projectId, trackId, audioEffects: [], operationId: "restore-1" }));
  await expectRefused(world, "device-edits-refused", "effects.serverSetTrackInstrument", () => user.mutation(api.effects.serverSetTrackInstrument, { projectId, trackId: midi, instrument: { kind: "synth", instanceId: "synth-2", params: createDefaultSynthParams() } }));
  await expectRefused(world, "device-edits-refused", "effects.serverSetArpeggiatorParams", () => user.mutation(api.effects.serverSetArpeggiatorParams, {
    projectId, trackId: midi, params: { enabled: false, pattern: "up", rate: "1/8", gate: 0.5, hold: false },
  }));
  await expectRefused(world, "device-edits-refused", "effects.serverRemoveTrackInstrument", () => user.mutation(api.effects.serverRemoveTrackInstrument, { projectId, trackId: midi }));
  await expectRefused(world, "device-edits-refused", "effects.serverRemoveArpeggiator", () => user.mutation(api.effects.serverRemoveArpeggiator, { projectId, trackId: midi }));
  await expectRefused(world, "device-edits-refused", "automation.serverSetEnvelope device parameter", () => user.mutation(api.automation.serverSetEnvelope, {
    projectId, targetKind: "track", trackId, effectInstanceId: "gate-1", parameterId: "gate.thresholdDb", enabled: true,
    points: [{ id: "p1", timeSec: 0, value: -10, interpolation: "linear" }], updatedAt: 2,
  }));
  await expectRefused(world, "device-edits-refused", "automation.serverDeleteEnvelope device parameter", () => user.mutation(api.automation.serverDeleteEnvelope, {
    projectId, targetKind: "track", trackId, effectInstanceId: "gate-1", parameterId: "gate.thresholdDb",
  }));
  await expectRefused(world, "device-edits-refused", "tracks.serverRemoveSidechainRoute", () => user.mutation(api.tracks.serverRemoveSidechainRoute, { projectId, targetTrackId: trackId, effectInstanceId: "gate-1" }));
  await expectRefused(world, "device-edits-refused", "tracks.serverSetSidechainRoute onto the frozen track", () => user.mutation(api.tracks.serverSetSidechainRoute, {
    projectId, sourceTrackId: world.plain, targetTrackId: trackId, effectInstanceId: "gate-1",
  }));
});

test("mixer-edits-pass: volume, mix, routing, volume automation and names are not frozen surface", async () => {
  const { user, audio, plain } = await setup();

  await expectAccepted("mixer-edits-pass", "tracks.serverSetVolume", () => user.mutation(api.tracks.serverSetVolume, { trackId: audio, volume: 0.5 }));
  await expectAccepted("mixer-edits-pass", "tracks.serverSetMix", () => user.mutation(api.tracks.serverSetMix, { trackId: audio, muted: true, soloed: false }));
  await expectAccepted("mixer-edits-pass", "tracks.serverSetRouting", () => user.mutation(api.tracks.serverSetRouting, { trackId: audio, sends: [{ targetId: plain, amount: 0.3 }] }));
  await expectAccepted("mixer-edits-pass", "automation.serverSetEnvelope volume", () => user.mutation(api.automation.serverSetEnvelope, {
    projectId, targetKind: "track", trackId: audio, parameterId: "volume", enabled: true,
    points: [{ id: "v1", timeSec: 0, value: 0.5, interpolation: "linear" }], updatedAt: 3,
  }));
  await expectAccepted("mixer-edits-pass", "automation.serverSetEnvelope pan", () => user.mutation(api.automation.serverSetEnvelope, {
    projectId, targetKind: "track", trackId: audio, parameterId: "pan", enabled: true,
    points: [{ id: "p1", timeSec: 0, value: -0.5, interpolation: "linear" }], updatedAt: 3,
  }));
  await expectAccepted("mixer-edits-pass", "tracks.setName", () => user.mutation(api.tracks.setName, { trackId: audio, name: "Renamed" }));
  await expectAccepted("mixer-edits-pass", "tracks.serverSetColor", () => user.mutation(api.tracks.serverSetColor, { trackId: audio, color: "#aa3300" }));
  await expectAccepted("mixer-edits-pass", "sidechain sourced from a frozen track", () => user.mutation(api.tracks.serverSetSidechainRoute, {
    projectId, sourceTrackId: audio, targetTrackId: plain, effectInstanceId: "gate-plain",
  }));
});

test("clip-edits-pass: move, trim, delete, name and colour keep working on a frozen track", async () => {
  const world = await setup();
  const { user, audio, plain, clips } = world;

  await expectAccepted("clip-edits-pass", "clips.move within the track", () => user.mutation(api.clips.move, { clipId: clips.a1, startSec: 3 }));
  await expectAccepted("clip-edits-pass", "clips.serverSetTiming trim with unchanged fades", () => user.mutation(api.clips.serverSetTiming, {
    clipId: String(clips.a1), startSec: 3, duration: 6, bufferOffsetSec: 2, fades: fadesWith(1),
  }));
  await expectAccepted("clip-edits-pass", "clips.serverSetTiming trim without fades", () => user.mutation(api.clips.serverSetTiming, {
    clipId: String(clips.a2), startSec: 20, duration: 4,
  }));
  await expectAccepted("clip-edits-pass", "clips.setName", () => user.mutation(api.clips.setName, { clipId: clips.a1, name: "kick" }));
  await expectAccepted("clip-edits-pass", "clips.serverSetColor", () => user.mutation(api.clips.serverSetColor, { clipId: String(clips.a1), color: "#aa3300" }));
  await expectAccepted("clip-edits-pass", "clips.serverMoveMany out to an unfrozen track", () => user.mutation(api.clips.serverMoveMany, { moves: [{ clipId: String(clips.a2), startSec: 1, toTrackId: String(plain) }] }));

  const removed = await attempt("clip-edits-pass", "clips.serverRemoveMany", () => user.mutation(api.clips.serverRemoveMany, { projectId, clipIds: [String(clips.a1)], operationId: "delete-a1" }));
  expect(removed.outcome).toBe("accepted");

  const freezes = (await state(world)).freezes;
  expect(freezes.find((row) => row.trackId === audio)?.windows?.map((window) => window.id)).toEqual(["w-a1", "w-a2"]);
});

test("clip-settings-refused: gain, fades, warp, source, MIDI notes and fade/warp inside a timing patch", async () => {
  const world = await setup();
  const { user, clips } = world;

  await expectRefused(world, "clip-settings-refused", "clips.serverSetGain", () => user.mutation(api.clips.serverSetGain, { clipId: String(clips.a1), gain: 0.5 }));
  await expectRefused(world, "clip-settings-refused", "clips.serverSetFades", () => user.mutation(api.clips.serverSetFades, { clipId: String(clips.a1), fades: fadesWith(3) }));
  await expectRefused(world, "clip-settings-refused", "clips.serverSetAudioWarp", () => user.mutation(api.clips.serverSetAudioWarp, { clipId: String(clips.a1), audioWarp: { enabled: true, sourceBpm: 100, mode: "stretch" } }));
  await expectRefused(world, "clip-settings-refused", "clips.serverSetTiming carrying a fade change", () => user.mutation(api.clips.serverSetTiming, {
    clipId: String(clips.a1), startSec: 0, duration: 10, fades: fadesWith(4),
  }));
  await expectRefused(world, "clip-settings-refused", "clips.serverSetTimingAndAudioWarp carrying a warp change", () => user.mutation(api.clips.serverSetTimingAndAudioWarp, {
    clipId: String(clips.a1), startSec: 0, duration: 10, audioWarp: { enabled: true, sourceBpm: 90, mode: "stretch" },
  }));
  await expectRefused(world, "clip-settings-refused", "clips.serverSetMidi", () => user.mutation(api.clips.serverSetMidi, {
    projectId, clipId: String(clips.m1), midi: { wave: "sine", notes: [{ beat: 1, length: 1, pitch: 62 }] }, operationId: "midi-1",
  }));
  await expectRefused(world, "clip-settings-refused", "clips.serverSetMidiAndTiming", () => user.mutation(api.clips.serverSetMidiAndTiming, {
    projectId, clipId: String(clips.m1), startSec: 0, duration: 8, midi: { wave: "sine", notes: [] }, operationId: "midi-2",
  }));
});

test("moves-between-tracks: a clip may leave a frozen track, none may enter one, and a refused batch moves nothing", async () => {
  const world = await setup();
  const { user, audio, plain, clips } = world;

  await expectRefused(world, "moves-between-tracks", "clips.serverMoveMany into the frozen track", () => user.mutation(api.clips.serverMoveMany, { moves: [{ clipId: String(clips.p1), startSec: 40, toTrackId: String(audio) }] }));
  await expectRefused(world, "moves-between-tracks", "clips.serverMoveMany batch with one refused move", () => user.mutation(api.clips.serverMoveMany, {
    moves: [{ clipId: String(clips.a1), startSec: 5 }, { clipId: String(clips.p1), startSec: 40, toTrackId: String(audio) }],
  }));
  await expectAccepted("moves-between-tracks", "clips.moveMany out of the frozen track", () => user.mutation(api.clips.moveMany, { moves: [{ clipId: clips.a1, startSec: 0, toTrackId: plain }] }));
});

test("windowless-create-refused: split and duplicate copy a window, anything else is refused", async () => {
  const world = await setup();
  const { user, audio, clips } = world;

  const clip = {
    projectId, trackId: String(audio), startSec: 40, duration: 4, assetKey: "asset-1", sourceKind: "upload", durationSec: 40, sampleRate: 48_000, channelCount: 2,
  };

  await expectRefused(world, "windowless-create-refused", "clips.serverCreate without a window source", () => user.mutation(api.clips.serverCreate, { ...clip, operationId: "create-1" }));
  await expectRefused(world, "windowless-create-refused", "clips.serverCreate with an unknown window source", () => user.mutation(api.clips.serverCreate, { ...clip, freezeSourceClipKey: "not-a-clip", operationId: "create-2" }));
  await expectRefused(world, "windowless-create-refused", "clips.serverCreateMany with one windowless item", () => user.mutation(api.clips.serverCreateMany, {
    items: [{ ...clip, freezeSourceClipKey: String(clips.a1) }, clip], operationId: "create-3",
  }));
  await expectRefused(world, "windowless-create-refused", "clips.serverCreate a foreign clip (source key from another track)", () => user.mutation(api.clips.serverCreate, { ...clip, freezeSourceClipKey: String(clips.p1), operationId: "create-4" }));

  const split = await user.mutation(api.clips.serverCreateMany, {
    items: [{ ...clip, startSec: 0, duration: 5, freezeSourceClipKey: String(clips.a1) }, { ...clip, startSec: 5, duration: 5, freezeSourceClipKey: String(clips.a1) }],
    operationId: "create-split",
  });

  report.push({ mode: "windowless-create-refused", operation: "clips.serverCreateMany split pair with window source", outcome: "accepted" });
  expect(split).toHaveLength(2);

  const freeze = (await state(world)).freezes.find((row) => row.trackId === audio);
  const created = split.flatMap((id) => id ? [String(id)] : []);

  expect(created).toHaveLength(2);
  expect(freeze?.clipWindows?.filter((entry) => created.includes(entry.clipKey)).map((entry) => entry.windowId)).toEqual(["w-a1", "w-a1"]);

  await expectAccepted("windowless-create-refused", "clips.serverCreate on an unfrozen track is unaffected", () => user.mutation(api.clips.serverCreate, { ...clip, trackId: String(world.plain), operationId: "create-5" }));
  await expectRefused(world, "windowless-create-refused", "clips.restoreLegacyHistory", () => user.mutation(api.clips.restoreLegacyHistory, {
    projectId, trackId: String(audio), startSec: 50, duration: 2, operationId: "legacy-1",
  }));
});

test("delete-restore-keeps-window: undoing a clip delete on a frozen track maps the restored clip to its window", async () => {
  const world = await setup();
  const { user, audio, clips } = world;

  const removed = await user.mutation(api.clips.removeMany, { projectId, clipIds: [clips.a1], operationId: "delete-restore" });
  const recovery = removed.recoveries[0];

  if (!recovery) throw new Error("Expected a recovery.");
  const restored = await user.mutation(api.clips.restoreDeleted, { recoveryId: String(recovery.recoveryId) });

  expect(restored.status).toBe("applied");
  report.push({ mode: "delete-restore-keeps-window", operation: "clips.restoreDeleted on a frozen track", outcome: "accepted" });

  const freeze = (await state(world)).freezes.find((row) => row.trackId === audio);
  const restoredKey = restored.status === "applied" ? restored.clipId : "";

  expect(freeze?.clipWindows?.find((entry) => entry.clipKey === restoredKey)?.windowId).toBe("w-a1");
});

test("rendering-lease: a live lease refuses device and clip edits from everyone, mixer edits pass, an expired lease blocks nothing", async () => {
  const live = await setup({ state: "rendering", leaseExpiresAt: Date.now() + 15 * 60_000 });

  await expectRefused(live, "rendering-lease", "device edit while rendering", () => live.editorUser.mutation(api.effects.serverRemoveAudioEffect, { projectId, targetType: "track", trackId: live.audio, effect: "utility", instanceId: "utility-1" }));
  await expectRefused(live, "rendering-lease", "clip move while rendering", () => live.editorUser.mutation(api.clips.move, { clipId: live.clips.a1, startSec: 3 }));
  await expectRefused(live, "rendering-lease", "clip delete while rendering", () => live.editorUser.mutation(api.clips.serverRemoveMany, { projectId, clipIds: [String(live.clips.a1)], operationId: "delete-rendering" }));
  await expectAccepted("rendering-lease", "mixer edit while rendering", () => live.editorUser.mutation(api.tracks.serverSetVolume, { trackId: live.audio, volume: 0.4 }));

  const expired = await setup({ state: "rendering", leaseExpiresAt: Date.now() - 1 });

  await expectAccepted("rendering-lease", "device edit after the lease expired", () => expired.user.mutation(api.effects.serverRemoveAudioEffect, { projectId, targetType: "track", trackId: expired.audio, effect: "utility", instanceId: "utility-1" }));
  await expectAccepted("rendering-lease", "clip move after the lease expired", () => expired.user.mutation(api.clips.move, { clipId: expired.clips.a1, startSec: 3 }));
});

test("control-path: control commits obey the same guards", async () => {
  const world = await setup();
  const { user, audio, clips } = world;
  let key = 0;

  const commit = (actions: ControlActionV1[]) => user.mutation(api.control.commitV1, {
    request: { version: "v1", projectId, idempotencyKey: `freeze-control-${key++}`, actions },
  });

  const track = { source: "persisted" as const, id: String(audio) };
  const clip = (id: Id<"clips">) => ({ source: "persisted" as const, id: String(id) });

  await expectAccepted("control-path", "clip.move on a frozen track", () => commit([{ kind: "clip.move", clip: clip(clips.a1), track, startSec: 2 }]));
  await expectRefused(world, "control-path", "clip.fades.set on a frozen track", () => commit([{ kind: "clip.fades.set", clip: clip(clips.a1), fades: { ...fadesWith(2), fadeInStartSec: 0, fadeOutEndSec: 0, fadeInCurvePosition: 0.5, fadeOutCurvePosition: 0.5 } }]));
  await expectRefused(world, "control-path", "clip.audio.create without a window", () => commit([{ kind: "clip.audio.create", track, asset: { source: "persisted", id: "asset-1" }, startSec: 40, duration: 2 }]));
  await expectRefused(world, "control-path", "arpeggiator.set", () => commit([{ kind: "arpeggiator.set", target: { kind: "track", track: { source: "persisted", id: String(world.midi) } }, params: { enabled: true, pattern: "down", rate: "1/8", gate: 0.5, hold: false } }]));

  const range = await attempt("control-path", "timeline.range.delete through the middle of a clip", async () => {
    const actions: ControlActionV1[] = [{ kind: "timeline.range.delete", tracks: [track], startSec: 4, endSec: 6 }];
    const approval = await user.mutation(api.control.requestApprovalV1, { request: { version: "v1", projectId, actions } });

    return user.mutation(api.control.commitV1, { request: { version: "v1", projectId, idempotencyKey: "freeze-range-delete", actions, approvalToken: approval.approvalToken } });
  });

  expect(range).toMatchObject({ outcome: "accepted" });

  const freeze = (await state(world)).freezes.find((row) => row.trackId === audio);
  const a1 = (await state(world)).clips.filter((row) => row.trackId === audio);

  expect(a1.length).toBeGreaterThanOrEqual(3);
  expect(a1.every((row) => freeze?.clipWindows?.some((entry) => entry.clipKey === String(row._id)))).toBe(true);
});

test("unfreeze-roles: viewers cannot unfreeze, editors can, and device edits work again afterwards", async () => {
  const world = await setup();
  const { audio, viewerUser, editorUser, user } = world;
  const before = await state(world);

  const refused = await attempt("unfreeze-roles", "trackFreezes.unfreeze as viewer", () => viewerUser.mutation(api.trackFreezes.unfreeze, { projectId, trackId: String(audio) }));
  expect(refused.outcome).toBe("rejected");
  expect(await state(world)).toEqual(before);

  await expectAccepted("unfreeze-roles", "trackFreezes.unfreeze as editor", () => editorUser.mutation(api.trackFreezes.unfreeze, { projectId, trackId: String(audio) }));

  const after = await state(world);
  expect(after.freezes.map((row) => row.trackId)).not.toContain(audio);
  expect(after.revision).toBe((before.revision ?? 0) + 1);

  await expectAccepted("unfreeze-roles", "device edit after unfreeze", () => user.mutation(api.effects.serverRemoveAudioEffect, { projectId, targetType: "track", trackId: audio, effect: "utility", instanceId: "utility-1" }));
  expect(await editorUser.mutation(api.trackFreezes.unfreeze, { projectId, trackId: String(audio) })).toEqual({ unfrozen: false });
});

test("asset-references: a freeze segment keeps its asset alive until the freeze is gone", async () => {
  const world = await setup();
  const { user, audio } = world;
  const before = await state(world);

  const refused = await attempt("asset-references", "assets.deleteAsset of a freeze segment asset", () => user.mutation(api.assets.deleteAsset, { projectId, assetKey: "freeze-asset-1" }));
  expect(refused).toMatchObject({ outcome: "rejected", code: "validation" });
  expect(await world.t.run((ctx) => ctx.db.query("samples").collect())).toHaveLength(2);
  expect(await state(world)).toEqual(before);

  await user.mutation(api.trackFreezes.unfreeze, { projectId, trackId: String(audio) });
  await user.mutation(api.trackFreezes.unfreeze, { projectId, trackId: String(world.midi) });
  await world.t.run(async (ctx) => {
    const project = await ctx.db.query("projects").first();
    const sample = await ctx.db.query("samples").withIndex("by_room_assetKey", (q) => q.eq("projectId", projectId).eq("assetKey", "freeze-asset-1")).unique();

    if (project && sample) await ctx.db.patch(sample._id, { r2Key: `asset-namespaces/${project.storageNamespace}/freeze-asset-1/object` });
  });
  await expectAccepted("asset-references", "assets.deleteAsset after the freezes are gone", () => user.mutation(api.assets.deleteAsset, { projectId, assetKey: "freeze-asset-1" }));
});

test("cascade: deleting a track or the project removes its freeze row", async () => {
  const world = await setup();
  const { user, plain, audio } = world;

  expect((await user.mutation(api.tracks.remove, { trackId: audio })).status).toBe("deleted");
  report.push({ mode: "cascade", operation: "tracks.remove of a frozen track", outcome: "accepted" });
  expect((await state(world)).freezes.map((row) => row.trackId)).toEqual([world.midi]);
  expect(await world.t.run((ctx) => ctx.db.query("samples").collect())).toHaveLength(2);

  await user.mutation(api.tracks.remove, { trackId: plain });
  await user.mutation(api.projects.prepareCloudRoomDeleteAsOwner, { projectId });
  await user.mutation(api.projects.finalizeCloudRoomDeleteAsOwner, { projectId });
  report.push({ mode: "cascade", operation: "projects.finalizeCloudRoomDeleteAsOwner", outcome: "accepted" });
  expect((await state(world)).freezes).toEqual([]);
  expect((await world.t.run((ctx) => ctx.db.query("r2DeleteQueue").collect())).some((row) => row.kind === "project-prefix")).toBe(true);
});

test("snapshots-and-reads: control snapshots hide freeze assets, the timeline view carries the freezes", async () => {
  const world = await setup();
  const { user, viewerUser } = world;

  await world.t.run((ctx) => ctx.db.insert("samples", sampleRow("big-upload", "upload", 12 * 1024 * 1024)));

  const v2 = projectSnapshotSchemaV2.parse(await user.query(api.control.snapshotV2, { projectId }));
  expect(v2.assets.map((asset) => asset.id).sort()).toEqual(["asset-1", "big-upload"]);

  // A V1 snapshot cannot hold an asset over the 10 MiB cap; the observed behaviour is part of the report.
  const v1 = await attempt("snapshots-and-reads", "control.snapshotV1 with a 12 MiB asset", async () => projectSnapshotSchemaV1.parse(await user.query(api.control.snapshotV1, { projectId })));
  expect(v1.outcome === "accepted" || v1.outcome === "rejected").toBe(true);

  const view = await viewerUser.query(api.timeline.fullView, { projectId });
  expect(view.trackFreezes.map((row) => row.state)).toEqual(["frozen", "frozen"]);
  report.push({ mode: "snapshots-and-reads", operation: "timeline.fullView as viewer lists trackFreezes", outcome: "accepted" });
});

test("history-ref-keys: Convex keys clip windows the way the client does, by historyRef when the row has one", async () => {
  const world = await setup({ state: "frozen" }, { historyRefs: true });
  const { user, viewerUser, audio, clips } = world;
  const keysOf = async () => (await state(world)).freezes.find((row) => row.trackId === audio)?.clipWindows ?? [];

  // The client reads the freeze off timeline.fullView and finds the window of a clip by trackFreezeClipKey.
  const view = await viewerUser.query(api.timeline.fullView, { projectId });
  const freeze = convexTrackFreezes(view.trackFreezes).find((entry) => entry.trackId === String(audio));

  const track = {
    id: String(audio), name: "Frozen audio", volume: 0.8, kind: "audio" as const,
    clips: view.clips.filter((row) => row.trackId === audio).map((row) => ({
      id: String(row._id), historyRef: row.historyRef, name: row.name ?? "clip", startSec: row.startSec, duration: row.duration, color: "#888888",
    })),
  };

  if (!freeze) throw new Error("Expected the view to carry the freeze.");
  const derived = deriveFrozenTrackClips(track, freeze, 120);
  expect(derived.find((clip) => clip.id === String(clips.a1))).toMatchObject({ startSec: 0, duration: 10, sourceAssetKey: "freeze-asset-1", historyRef: historyRefOfA1 });
  report.push({ mode: "history-ref-keys", operation: "timeline.fullView clip with a historyRef derives a body clip", outcome: "accepted" });

  // A split reads the window through the key the client sends (the historyRef) and the halves are keyed by their own row.
  const clip = { projectId, trackId: String(audio), startSec: 0, duration: 5, assetKey: "asset-1", sourceKind: "upload", durationSec: 40, sampleRate: 48_000, channelCount: 2 };

  const split = await user.mutation(api.clips.serverCreateMany, {
    items: [{ ...clip, freezeSourceClipKey: historyRefOfA1 }, { ...clip, startSec: 5, freezeSourceClipKey: historyRefOfA1 }],
    operationId: "history-split",
  });

  const created = split.flatMap((id) => id ? [String(id)] : []);
  expect((await keysOf()).filter((entry) => created.includes(entry.clipKey)).map((entry) => entry.windowId)).toEqual(["w-a1", "w-a1"]);

  // Delete then restore: the recovery carries the window found through the historyRef.
  const removed = await user.mutation(api.clips.removeMany, { projectId, clipIds: [clips.a1], operationId: "history-delete" });
  const recovery = removed.recoveries[0];

  if (!recovery) throw new Error("Expected a recovery.");
  const restored = await user.mutation(api.clips.restoreDeleted, { recoveryId: String(recovery.recoveryId) });

  expect(restored.status).toBe("applied");
  const restoredRow = await world.t.run((ctx) => ctx.db.get(restored.status === "applied" ? ctx.db.normalizeId("clips", restored.clipId) ?? clips.a1 : clips.a1));
  expect((await keysOf()).find((entry) => entry.clipKey === (restoredRow?.historyRef ?? (restored.status === "applied" ? restored.clipId : "")))?.windowId).toBe("w-a1");
  report.push({ mode: "history-ref-keys", operation: "clips.splitting, deleting and restoring a historyRef clip keep its window", outcome: "accepted" });
});

test("history-ref-keys: a control range delete copies the window of a clip that has a historyRef", async () => {
  const world = await setup({ state: "frozen" }, { historyRefs: true });
  const { user, audio } = world;
  const track = { source: "persisted" as const, id: String(audio) };
  const actions: ControlActionV1[] = [{ kind: "timeline.range.delete", tracks: [track], startSec: 4, endSec: 6 }];
  const approval = await user.mutation(api.control.requestApprovalV1, { request: { version: "v1", projectId, actions } });
  await user.mutation(api.control.commitV1, { request: { version: "v1", projectId, idempotencyKey: "history-range-delete", actions, approvalToken: approval.approvalToken } });
  report.push({ mode: "history-ref-keys", operation: "timeline.range.delete through a historyRef clip", outcome: "accepted" });

  const rows = await world.t.run((ctx) => ctx.db.query("clips").collect());
  const freeze = (await state(world)).freezes.find((row) => row.trackId === audio);

  expect(rows.filter((row) => row.trackId === audio).length).toBeGreaterThanOrEqual(3);
  expect(rows.filter((row) => row.trackId === audio).every((row) => freeze?.clipWindows?.some((entry) => entry.clipKey === (row.historyRef ?? String(row._id))))).toBe(true);
});

test("recovery-restore: a control recovery cannot put devices or windowless clips back on a frozen track", async () => {
  const world = await setup();
  const { t, user, audio, clips } = world;
  const rows = (await state(world)).freezes;
  let key = 0;

  const ref = (id: Id<"tracks"> | Id<"clips"> | Id<"effects">) => ({ source: "persisted" as const, id: String(id) });

  // Recoveries are captured while the track is not frozen, so a clip recovery carries no window.
  await t.run(async (ctx) => { for (const row of rows) await ctx.db.delete(row._id); });
  const effectId = (instanceId: string) => t.run(async (ctx) => (await ctx.db.query("effects").collect()).find((row) => row.instanceId === instanceId)?._id);
  const gateId = await effectId("gate-1");
  const utilityId = await effectId("utility-1");

  if (!gateId || !utilityId) throw new Error("Expected the gate and utility effects.");

  const destroy = async (action: ControlActionV1) => {
    const actions = [action];
    const approval = await user.mutation(api.control.requestApprovalV1, { request: { version: "v1", projectId, actions } });

    const committed = await user.mutation(api.control.commitV1, {
      request: { version: "v1", projectId, idempotencyKey: `recovery-delete-${key++}`, actions, approvalToken: approval.approvalToken },
    });

    const recovery = committed.recoveries[0];

    if (!recovery) throw new Error("Expected a recovery.");

    return recovery.id;
  };

  const restore = (id: string) => user.mutation(api.control.commitV1, {
    request: { version: "v1", projectId, idempotencyKey: `recovery-restore-${key++}`, actions: [{ kind: "recovery.restore", recovery: { id } }] },
  });

  const sidechain = await destroy({ kind: "sidechain.remove", target: ref(audio), effect: ref(gateId) });
  const envelope = await destroy({ kind: "automation.delete", target: { kind: "track", track: ref(audio) }, effect: ref(gateId), parameterId: "gate.thresholdDb" });
  const effect = await destroy({ kind: "effect.remove", target: { kind: "track", track: ref(audio) }, effect: ref(utilityId), effectKind: "utility" });
  const windowless = await destroy({ kind: "clip.delete", clip: ref(clips.a2) });

  await t.run(async (ctx) => { for (const { _id, _creationTime, ...row } of rows) await ctx.db.insert("trackFreezes", row); });

  const windowed = await destroy({ kind: "clip.delete", clip: ref(clips.a1) });

  await expectRefused(world, "recovery-restore", "recovery.restore sidechain.remove", () => restore(sidechain));
  await expectRefused(world, "recovery-restore", "recovery.restore automation.delete", () => restore(envelope));
  await expectRefused(world, "recovery-restore", "recovery.restore effect.remove", () => restore(effect));
  await expectRefused(world, "recovery-restore", "recovery.restore clip.delete without a window", () => restore(windowless));

  await expectAccepted("recovery-restore", "recovery.restore clip.delete that carries its window", () => restore(windowed));

  const after = await state(world);
  const freeze = after.freezes.find((row) => row.trackId === audio);
  const restoredA1 = after.clips.find((row) => row.trackId === audio && row.startSec === 0);

  expect(restoredA1 && freeze?.clipWindows?.find((entry) => entry.clipKey === (restoredA1.historyRef ?? String(restoredA1._id)))?.windowId).toBe("w-a1");
});
