import { afterAll, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { convexTest } from "convex-test";
import { readControlErrorV1, type ControlActionV1 } from "@daw-browser/control";
import { clipsFingerprint } from "@daw-browser/control-core";

import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { readTrackFreezeFingerprints } from "./trackFreezeFingerprints";

// Failure modes for the track.freeze.set and track.freeze.clear control actions on a Convex project. Written before the implementation.
const modules = {
  "./_generated/api.ts": () => import("./_generated/api"),
  "./assets.ts": () => import("./assets"),
  "./control.ts": () => import("./control"),
  "./effects.ts": () => import("./effects"),
  "./projects.ts": () => import("./projects"),
  "./r2Deletes.ts": () => import("./r2Deletes"),
  "./tracks.ts": () => import("./tracks"),
};

const owner = "owner-1";
const viewer = "viewer-1";
const projectId = "project-1";
const renderedWith = { runtime: "browser" as const, timeSignature: { numerator: 4, denominator: 4 }, sampleRate: 48_000, tail: { thresholdDbfs: -60, holdSec: 1, maximumSec: 10 } };

const report: Record<string, string> = {};

afterAll(async () => {
  const directory = fileURLToPath(new URL("../acceptance-reports/track-freeze-control/", import.meta.url));
  await mkdir(directory, { recursive: true });
  await writeFile(`${directory}convex-control.json`, `${JSON.stringify({ suite: "convex/trackFreezeControl.integration.test.ts", scenarios: report }, null, 2)}\n`);
});

const sampleRow = (assetKey: string, sourceKind: string, project = projectId) => ({
  projectId: project, assetKey, sourceKind, name: `${assetKey}.wav`, mimeType: "audio/wav", sizeBytes: 1,
  contentSha256: "a".repeat(64), r2Key: `asset-namespaces/test/${assetKey}`,
  duration: 40, sampleRate: 48_000, channelCount: 2, ownerUserId: owner, createdAt: 1, updatedAt: 1,
});

const setup = async () => {
  const t = convexTest(schema, modules);
  const user = t.withIdentity({ subject: owner });
  await user.mutation(api.projects.createOwnedRoom, { projectId });

  const ids = await t.run(async (ctx) => {
    await ctx.db.insert("ownerships", { projectId, ownerUserId: viewer, role: "viewer" });
    await ctx.db.insert("samples", sampleRow("upload-1", "upload"));
    await ctx.db.insert("samples", sampleRow("freeze-asset-1", "freeze"));
    await ctx.db.insert("samples", sampleRow("freeze-asset-2", "freeze"));
    await ctx.db.insert("samples", sampleRow("foreign-freeze", "freeze", "project-2"));

    const addTrack = async (name: string, index: number, channelRole: string) => {
      const id = await ctx.db.insert("tracks", { projectId, name, index, kind: "audio" });
      await ctx.db.insert("mixerChannels", { projectId, trackId: id, volume: 0.8, channelRole, sends: [] });
      await ctx.db.insert("ownerships", { projectId, ownerUserId: owner, trackId: id });

      return id;
    };

    const addClip = async (trackId: Id<"tracks">, startSec: number, historyRef?: string) => {
      const id = await ctx.db.insert("clips", {
        projectId, trackId, startSec, duration: 10, historyRef, sourceAssetKey: "upload-1", sourceKind: "upload", sourceDurationSec: 40, sourceSampleRate: 48_000, sourceChannelCount: 2,
      });

      await ctx.db.insert("ownerships", { projectId, ownerUserId: owner, clipId: id });

      return id;
    };

    const audio = await addTrack("Audio", 0, "track");
    const group = await addTrack("Group", 1, "group");
    const empty = await addTrack("Empty", 2, "track");
    const clip = await addClip(audio, 0, "history-clip-1");
    await addClip(group, 0);

    return { audio, group, empty, clip };
  });

  return { t, user, viewerUser: t.withIdentity({ subject: viewer }), ...ids };
};

type World = Awaited<ReturnType<typeof setup>>;

const fingerprintsOf = (world: World, trackId: Id<"tracks">) => world.t.run(async (ctx) => {
  const track = await ctx.db.get(trackId);

  if (!track) throw new Error("track missing");
  const { lockedInputsFingerprint, clipsFingerprint } = await readTrackFreezeFingerprints(ctx, track, { sampleRate: renderedWith.sampleRate, tail: renderedWith.tail });

  return { lockedInputs: lockedInputsFingerprint, clips: clipsFingerprint };
});

const ref = (id: string) => ({ source: "persisted" as const, id });

type FreezeSetAction = Extract<ControlActionV1, { kind: "track.freeze.set" }>;

const setAction = async (world: World, overrides: Partial<FreezeSetAction> = {}): Promise<FreezeSetAction> => ({
  kind: "track.freeze.set",
  track: ref(String(world.audio)),
  freezeId: "freeze-1",
  segments: [{ id: "seg-1", asset: ref("freeze-asset-1"), startSec: 0, durationSec: 20, sampleRate: 48_000, channelCount: 2 }],
  windows: [{ id: "w1", segmentId: "seg-1", contentOriginFileSec: 2, bodyEndFileSec: 6, tailEndFileSec: 9 }],
  clipWindowIds: { [String(world.clip)]: "w1" },
  renderedBpm: 120,
  renderedWith,
  fingerprints: await fingerprintsOf(world, world.audio),
  ...overrides,
});

const preview = (world: World, actions: ControlActionV1[]) => world.user.query(api.control.previewV1, { request: { version: "v1", projectId, actions } });

const commit = (world: World, actions: unknown[], idempotencyKey: string, expectedRevision?: number) => world.user.mutation(api.control.commitV1, {
  request: { version: "v1", projectId, idempotencyKey, actions, expectedRevision },
});

const refused = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return readControlErrorV1(error);
  }

  return undefined;
};

const snapshot = (world: World) => world.user.query(api.control.snapshotV2, { projectId });
const freezeRows = (world: World) => world.t.run((ctx) => ctx.db.query("trackFreezes").collect());

test("preview rejects every freeze that cannot be committed, and writes nothing", async () => {
  const world = await setup();
  const before = (await snapshot(world)).project.revision;

  const cases: Array<[string, Partial<FreezeSetAction>]> = [
    ["group-track", { track: ref(String(world.group)) }],
    ["empty-track", { track: ref(String(world.empty)) }],
    ["missing-asset", { segments: [{ id: "seg-1", asset: ref("nope"), startSec: 0, durationSec: 20, sampleRate: 48_000, channelCount: 2 }] }],
    ["non-freeze-asset", { segments: [{ id: "seg-1", asset: ref("upload-1"), startSec: 0, durationSec: 20, sampleRate: 48_000, channelCount: 2 }] }],
    ["other-project-asset", { segments: [{ id: "seg-1", asset: ref("foreign-freeze"), startSec: 0, durationSec: 20, sampleRate: 48_000, channelCount: 2 }] }],
    ["wrong-locked-fingerprint", { fingerprints: { lockedInputs: "0".repeat(64), clips: (await fingerprintsOf(world, world.audio)).clips } }],
    ["window-without-segment", { windows: [{ id: "w1", segmentId: "seg-9", contentOriginFileSec: 0, bodyEndFileSec: 1, tailEndFileSec: 2 }] }],
    ["clip-window-without-window", { clipWindowIds: { [String(world.clip)]: "w9" } }],
    ["clip-key-of-no-clip-on-track", { clipWindowIds: { "not-a-clip": "w1" } }],
  ];

  for (const [name, overrides] of cases) {
    const error = await refused(preview(world, [await setAction(world, overrides)]));
    expect(error, name).toMatchObject({ code: expect.stringMatching(/validation|not-found/) });
    report[name] = error?.code ?? "accepted";
  }

  expect(await freezeRows(world)).toEqual([]);
  expect((await snapshot(world)).project.revision).toBe(before);
});

test("a viewer cannot freeze a track", async () => {
  const world = await setup();
  const error = await refused(world.viewerUser.query(api.control.previewV1, { request: { version: "v1", projectId, actions: [await setAction(world)] } }));
  expect(error).toMatchObject({ code: "forbidden" });
  report["viewer"] = error?.code ?? "accepted";
});

test("freeze fingerprints stay equal across control tempo changes and match the client", async () => {
  const world = await setup();
  const initial = await fingerprintsOf(world, world.audio);
  await commit(world, [await setAction(world)], "freeze-at-120");

  const tempos = [{ bpm: 90, key: "tempo-90" }, { bpm: 150, key: "tempo-150" }] satisfies readonly { bpm: number; key: string }[]

  for (const { bpm, key } of tempos) {
    const action = { kind: "project.settings.set", tempoBpm: bpm } satisfies ControlActionV1;

    await preview(world, [action]);
    await commit(world, [action], key);

    const current = await world.t.run(async (ctx) => {
      const track = await ctx.db.get(world.audio);
      const clip = await ctx.db.get(world.clip);

      if (!track || !clip) throw new Error("The tempo fixture is missing.");
      const cloud = await readTrackFreezeFingerprints(ctx, track, { sampleRate: renderedWith.sampleRate, tail: renderedWith.tail });

      const client = clipsFingerprint([{
        id: String(clip._id), historyRef: clip.historyRef, name: clip.name ?? "", color: clip.color ?? "",
        startSec: clip.startSec, duration: clip.duration, leftPadSec: clip.leftPadSec, bufferOffsetSec: clip.bufferOffsetSec,
        sourceAssetKey: clip.sourceAssetKey, gain: clip.gain, fades: clip.fades, audioWarp: clip.audioWarp,
        midi: clip.midi, midiOffsetBeats: clip.midiOffsetBeats,
      }], bpm);

      return { cloud: cloud.clipsFingerprint, client };
    });

    expect(current.cloud).toBe(initial.clips);
    expect(current.cloud).toBe(current.client);
  }
});

test("commit stores one frozen row, is idempotent by key and by content, and the V2 snapshot shows it with the asset hidden", async () => {
  const world = await setup();
  const action = await setAction(world);
  const planned = await preview(world, [action]);
  expect(planned.approval?.required).toBe(false);
  expect(await freezeRows(world)).toEqual([]);

  const first = await commit(world, [action], "freeze-set-1");
  expect(first.applied).toBe(true);
  const rows = await freezeRows(world);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ state: "frozen", freezeId: "freeze-1", startedBy: owner, renderedBpm: 120, lockedInputsFingerprint: action.fingerprints.lockedInputs, clipsFingerprintAtFreeze: action.fingerprints.clips });
  expect(rows[0]?.segments).toEqual([{ id: "seg-1", assetKey: "freeze-asset-1", startSec: 0, durationSec: 20, sampleRate: 48_000, channelCount: 2 }]);
  expect(rows[0]?.clipWindows).toEqual([{ clipKey: "history-clip-1", windowId: "w1" }]);

  const replay = await commit(world, [action], "freeze-set-1");
  expect(replay).toEqual({ ...first, idempotencyReplay: true });

  const again = await commit(world, [action], "freeze-set-2");
  expect(again.applied).toBe(false);
  expect(again.revision).toBe(first.revision);

  const view = await snapshot(world);
  expect(view.trackFreezes).toEqual([{
    id: "freeze-1", trackId: String(world.audio), renderedBpm: 120, renderedWith,
    segments: [{ id: "seg-1", assetId: "freeze-asset-1", startSec: 0, durationSec: 20, sampleRate: 48_000, channelCount: 2 }],
    windows: action.windows, clipWindowIds: { [String(world.clip)]: "w1" }, fingerprints: action.fingerprints, vst3: [],
  }]);

  expect(view.assets.map((asset) => asset.id)).not.toContain("freeze-asset-1");
  expect("trackFreezes" in (await world.user.query(api.control.snapshotV1, { projectId }))).toBe(false);
  report["commit"] = "frozen row, replay by key, no-op by content";
});

test("a stale expected revision is a revision conflict and rebuilding from a fresh snapshot commits", async () => {
  const world = await setup();
  const stale = (await snapshot(world)).project.revision;
  await world.user.mutation(api.control.commitV1, { request: { version: "v1", projectId, idempotencyKey: "rename-1", actions: [{ kind: "project.rename", name: "Renamed" }] } });

  const error = await refused(commit(world, [await setAction(world)], "freeze-stale", stale));
  expect(error).toMatchObject({ code: "revision-conflict" });
  expect(await freezeRows(world)).toEqual([]);

  const fresh = (await snapshot(world)).project.revision;
  expect((await commit(world, [await setAction(world)], "freeze-fresh", fresh)).applied).toBe(true);
  report["revision-conflict"] = error?.code ?? "accepted";
});

test("a frozen track keeps obeying the guards for control edits while mixer edits and clip moves pass", async () => {
  const world = await setup();
  await commit(world, [await setAction(world)], "freeze-set-1");

  const device = await refused(commit(world, [{ kind: "effect.upsert", target: { kind: "track", track: ref(String(world.audio)) }, effectKind: "utility" }], "device-edit"));
  expect(device).toMatchObject({ code: "validation", message: expect.stringMatching(/frozen/i) });
  report["device-edit-on-frozen-track"] = device?.code ?? "accepted";

  expect((await commit(world, [{ kind: "track.mix.set", track: ref(String(world.audio)), volume: 0.5 }], "mix-edit")).applied).toBe(true);
  expect((await commit(world, [{ kind: "clip.move", clip: ref(String(world.clip)), track: ref(String(world.audio)), startSec: 3 }], "move-edit")).applied).toBe(true);
  report["mixer-and-clip-move-on-frozen-track"] = "accepted";
});

test("clear removes the record, captures it, and recovery.restore puts it back", async () => {
  const world = await setup();
  const action = await setAction(world);
  await commit(world, [action], "freeze-set-1");

  const cleared = await commit(world, [{ kind: "track.freeze.clear", track: ref(String(world.audio)) }], "freeze-clear-1");
  expect(cleared.applied).toBe(true);
  expect(await freezeRows(world)).toEqual([]);
  expect((await snapshot(world)).trackFreezes).toEqual([]);
  expect(cleared.recoveries).toEqual([expect.objectContaining({ actionIndex: 0, kind: "track.freeze.clear" })]);

  const recoveryId = cleared.recoveries[0]?.id ?? "";
  const restored = await commit(world, [{ kind: "recovery.restore", recovery: { id: recoveryId } }], "freeze-restore-1");
  expect(restored.applied).toBe(true);
  expect((await snapshot(world)).trackFreezes.map((freeze) => freeze.id)).toEqual(["freeze-1"]);
  expect((await freezeRows(world))[0]).toMatchObject({ state: "frozen", freezeId: "freeze-1" });

  const again = await refused(commit(world, [{ kind: "recovery.restore", recovery: { id: recoveryId } }], "freeze-restore-2"));
  expect(again).toBeDefined();
  report["clear-then-recovery"] = "restored";

  const noop = await commit(world, [{ kind: "track.freeze.clear", track: ref(String(world.empty)) }], "freeze-clear-none");
  expect(noop.applied).toBe(false);
  expect(noop.recoveries).toEqual([]);
});

test("set over an existing freeze captures the previous one and recovery.restore brings it back", async () => {
  const world = await setup();
  await commit(world, [await setAction(world)], "freeze-set-1");

  const second = await setAction(world, {
    freezeId: "freeze-2",
    segments: [{ id: "seg-2", asset: ref("freeze-asset-2"), startSec: 0, durationSec: 20, sampleRate: 48_000, channelCount: 2 }],
    windows: [{ id: "w2", segmentId: "seg-2", contentOriginFileSec: 2, bodyEndFileSec: 6, tailEndFileSec: 9 }],
    clipWindowIds: { [String(world.clip)]: "w2" },
  });

  const replaced = await commit(world, [second], "freeze-set-2");
  expect((await snapshot(world)).trackFreezes.map((freeze) => freeze.id)).toEqual(["freeze-2"]);
  expect(replaced.recoveries).toEqual([expect.objectContaining({ kind: "track.freeze.set" })]);

  await commit(world, [{ kind: "recovery.restore", recovery: { id: replaced.recoveries[0]?.id ?? "" } }], "freeze-restore-1");
  expect((await snapshot(world)).trackFreezes.map((freeze) => freeze.id)).toEqual(["freeze-1"]);
  report["set-then-recovery"] = "previous restored";

  const first = await commit(world, [await setAction(world, { freezeId: "freeze-3", segments: [{ id: "seg-3", asset: ref("freeze-asset-2"), startSec: 0, durationSec: 20, sampleRate: 48_000, channelCount: 2 }], windows: [{ id: "w3", segmentId: "seg-3", contentOriginFileSec: 2, bodyEndFileSec: 6, tailEndFileSec: 9 }], clipWindowIds: { [String(world.clip)]: "w3" } })], "freeze-set-3");
  await commit(world, [{ kind: "track.freeze.clear", track: ref(String(world.audio)) }], "freeze-clear-1");
  const drifted = await refused(commit(world, [{ kind: "recovery.restore", recovery: { id: first.recoveries[0]?.id ?? "" } }], "freeze-restore-drift"));
  expect(drifted).toMatchObject({ code: "validation" });
});

test("a freeze asset in a frozen record cannot be deleted through control", async () => {
  const world = await setup();
  await commit(world, [await setAction(world)], "freeze-set-1");
  const error = await refused(commit(world, [{ kind: "asset.delete", asset: ref("freeze-asset-1") }], "asset-delete-1"));
  expect(error).toBeDefined();
});
