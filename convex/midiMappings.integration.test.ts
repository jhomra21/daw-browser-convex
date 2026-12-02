import { expect, test } from "bun:test";
import { convexTest } from "convex-test";
import { projectSnapshotSchemaV1, type ControlActionV1 } from "@daw-browser/control";

import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

const modules = {
  "./_generated/api.ts": () => import("./_generated/api"),
  "./control.ts": () => import("./control"),
  "./projects.ts": () => import("./projects"),
  "./r2Deletes.ts": () => import("./r2Deletes"),
  "./tracks.ts": () => import("./tracks"),
};

const owner = "owner-1";
const projectId = "project-1";

const setup = async () => {
  const t = convexTest(schema, modules);
  await t.withIdentity({ subject: owner }).mutation(api.projects.createOwnedRoom, { projectId });

  return t;
};

type Harness = Awaited<ReturnType<typeof setup>>;

const addTrack = async (t: Harness, name: string, index: number, lockedBy?: string) => await t.run(async (ctx) => {
  const trackId = await ctx.db.insert("tracks", { projectId, name, index });

  await ctx.db.insert("mixerChannels", {
    projectId,
    trackId,
    volume: 0.8,
    channelRole: "track",
    sends: [],
    lockedBy,
    lockedAt: lockedBy ? Date.now() : undefined,
  });
  await ctx.db.insert("ownerships", { projectId, ownerUserId: owner, trackId });

  return trackId;
});

let commitCount = 0;

const commit = (t: Harness, actions: ControlActionV1[], expectedRevision?: number) => t.withIdentity({ subject: owner }).mutation(api.control.commitV1, {
  request: { version: "v1", projectId, idempotencyKey: `mapping-commit-${commitCount++}`, expectedRevision, actions },
});

const snapshotV2 = (t: Harness) => t.withIdentity({ subject: owner }).query(api.control.snapshotV2, { projectId });

const volumeMapping = (trackId: Id<"tracks">) => ({
  id: "mapping-volume",
  source: { kind: "cc" as const, controller: 7 },
  target: { kind: "track" as const, track: { source: "persisted" as const, id: String(trackId) } },
  parameterId: "volume",
  outputMin: 0,
  outputMax: 1,
});

const rows = (t: Harness) => t.run(async (ctx) => await ctx.db.query("midiMappings").collect());

test("project-mapping-actions-preview-commit-roundtrip: previews write nothing, commits store, update and remove change the table", async () => {
  const t = await setup();
  const track = await addTrack(t, "Audio", 0);
  const add: ControlActionV1 = { kind: "midi.mapping.add", mapping: volumeMapping(track) };

  const preview = await t.withIdentity({ subject: owner }).query(api.control.previewV1, {
    request: { version: "v1", projectId, actions: [add] },
  });

  expect(preview.applied).toBe(true);
  expect(await rows(t)).toEqual([]);

  const added = await commit(t, [add]);
  expect(added.applied).toBe(true);
  expect(added.revision).toBe(added.priorRevision + 1);

  const stored = { id: "mapping-volume", source: { kind: "cc" as const, controller: 7 }, target: { trackId: String(track), parameterId: "volume" }, outputMin: 0, outputMax: 1 };
  expect((await snapshotV2(t)).midiMappings).toEqual([stored]);
  expect((await rows(t))[0]?.projectId).toBe(projectId);

  const updated = await commit(t, [{ kind: "midi.mapping.update", mapping: { ...volumeMapping(track), source: { kind: "note", pitch: 36 }, outputMin: 1, outputMax: 0 } }]);
  expect(updated.applied).toBe(true);
  expect((await snapshotV2(t)).midiMappings).toEqual([{ ...stored, source: { kind: "note", pitch: 36 }, outputMin: 1, outputMax: 0 }]);
  expect(await rows(t)).toHaveLength(1);

  const unchanged = await commit(t, [{ kind: "midi.mapping.update", mapping: { ...volumeMapping(track), source: { kind: "note", pitch: 36 }, outputMin: 1, outputMax: 0 } }]);
  expect(unchanged.applied).toBe(false);

  await commit(t, [{ kind: "midi.mapping.remove", mappingId: "mapping-volume" }]);
  expect((await snapshotV2(t)).midiMappings).toEqual([]);
  expect(await rows(t)).toEqual([]);
});

test("project-mapping-snapshot-v2-and-v1-compatibility: V1 never carries mappings and V2 defaults to none", async () => {
  const t = await setup();
  const track = await addTrack(t, "Audio", 0);

  expect((await snapshotV2(t)).midiMappings).toEqual([]);
  await commit(t, [{ kind: "midi.mapping.add", mapping: volumeMapping(track) }]);

  const v1 = await t.withIdentity({ subject: owner }).query(api.control.snapshotV1, { projectId });
  expect(Object.keys(v1)).not.toContain("midiMappings");
  expect(() => projectSnapshotSchemaV1.parse(v1)).not.toThrow();
  expect((await snapshotV2(t)).midiMappings).toHaveLength(1);
});

test("rejects a duplicate mapping ID, keeps fan-in and fan-out mappings, and addresses a track created in the same request", async () => {
  const t = await setup();
  const track = await addTrack(t, "Audio", 0);

  await commit(t, [{ kind: "midi.mapping.add", mapping: volumeMapping(track) }]);
  await expect(commit(t, [{ kind: "midi.mapping.add", mapping: { ...volumeMapping(track), outputMax: 0.5 } }])).rejects.toThrow("already exists");
  expect(await rows(t)).toHaveLength(1);

  await commit(t, [
    { kind: "track.create", clientRef: "created", trackKind: "audio", name: "Created" },
    { kind: "midi.mapping.add", mapping: { ...volumeMapping(track), id: "mapping-fan-in", source: { kind: "cc", controller: 8 } } },
    { kind: "midi.mapping.add", mapping: { ...volumeMapping(track), id: "mapping-created", target: { kind: "track", track: { source: "client", clientRef: "created" } } } },
    { kind: "midi.mapping.add", mapping: { ...volumeMapping(track), id: "mapping-master", target: { kind: "master" } } },
  ]);

  const stored = await snapshotV2(t);
  const created = stored.tracks.find((entry) => entry.name === "Created");

  if (!created) throw new Error("Expected the created track.");

  expect(stored.midiMappings.map((mapping) => mapping.id)).toEqual(["mapping-created", "mapping-fan-in", "mapping-master", "mapping-volume"]);
  expect(stored.midiMappings.find((mapping) => mapping.id === "mapping-created")?.target).toEqual({ trackId: created.id, parameterId: "volume" });
  expect(stored.midiMappings.filter((mapping) => "trackId" in mapping.target && mapping.target.trackId === String(track))).toHaveLength(2);
});

test("project-mapping-update-revision-conflict-rebuild: a stale update is refused, then rebuilt from a fresh snapshot", async () => {
  const t = await setup();
  const track = await addTrack(t, "Audio", 0);

  await commit(t, [{ kind: "midi.mapping.add", mapping: volumeMapping(track) }]);
  const stale = await snapshotV2(t);
  await commit(t, [{ kind: "midi.mapping.update", mapping: { ...volumeMapping(track), outputMax: 0.5 } }]);

  const staleUpdate: ControlActionV1[] = [{ kind: "midi.mapping.update", mapping: { ...volumeMapping(track), source: { kind: "cc", controller: 11 } } }];

  await expect(commit(t, staleUpdate, stale.project.revision)).rejects.toThrow("revision");
  expect((await snapshotV2(t)).midiMappings[0]?.source).toEqual({ kind: "cc", controller: 7 });

  const fresh = await snapshotV2(t);
  await commit(t, staleUpdate, fresh.project.revision);
  expect((await snapshotV2(t)).midiMappings).toEqual([{ ...fresh.midiMappings[0], source: { kind: "cc", controller: 11 }, outputMax: 1 }]);
});

test("undo of add, update and remove replays the inverse action and restores the stored mappings", async () => {
  const t = await setup();
  const track = await addTrack(t, "Audio", 0);
  const empty = (await snapshotV2(t)).midiMappings;

  await commit(t, [{ kind: "midi.mapping.add", mapping: volumeMapping(track) }]);
  const added = (await snapshotV2(t)).midiMappings;
  await commit(t, [{ kind: "midi.mapping.remove", mappingId: "mapping-volume" }]);
  expect((await snapshotV2(t)).midiMappings).toEqual(empty);

  await commit(t, [{ kind: "midi.mapping.add", mapping: volumeMapping(track) }]);
  await commit(t, [{ kind: "midi.mapping.update", mapping: { ...volumeMapping(track), outputMax: 0.25 } }]);
  await commit(t, [{ kind: "midi.mapping.update", mapping: volumeMapping(track) }]);
  expect((await snapshotV2(t)).midiMappings).toEqual(added);

  await commit(t, [{ kind: "midi.mapping.remove", mappingId: "mapping-volume" }]);
  await commit(t, [{ kind: "midi.mapping.add", mapping: volumeMapping(track) }]);
  expect((await snapshotV2(t)).midiMappings).toEqual(added);
});

test("a track leased by another user refuses a mapping that targets it", async () => {
  const t = await setup();
  const leased = await addTrack(t, "Leased", 0, "other-user");

  await expect(commit(t, [{ kind: "midi.mapping.add", mapping: volumeMapping(leased) }])).rejects.toThrow("locked");
  expect(await rows(t)).toEqual([]);
});
