import { expect, test } from "bun:test";
import { convexTest } from "convex-test";
import { MAX_MIDI_MAPPINGS, MAX_PROJECT_MIDI_MAPPINGS } from "@daw-browser/shared";

import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

const modules = {
  "./_generated/api.ts": () => import("./_generated/api"),
  "./control.ts": () => import("./control"),
  "./midiMappingsMigration.ts": () => import("./midiMappingsMigration"),
  "./projects.ts": () => import("./projects"),
  "./r2Deletes.ts": () => import("./r2Deletes"),
};

const owner = "owner-1";
const projectId = "project-1";

const setup = async () => {
  const t = convexTest(schema, modules);
  await t.withIdentity({ subject: owner }).mutation(api.projects.createOwnedRoom, { projectId });

  return t;
};

type Harness = Awaited<ReturnType<typeof setup>>;

const legacy = (id: string) => ({ id, source: { kind: "cc" as const, controller: 7 }, target: { parameterId: "volume" }, outputMin: 0, outputMax: 1 });

const addInstrumentTrack = (t: Harness, index: number) => t.run(async (ctx) => {
  const trackId = await ctx.db.insert("tracks", { projectId, name: `Instrument ${index}`, index });

  await ctx.db.insert("mixerChannels", { projectId, trackId, volume: 0.8, channelRole: "track", sends: [] });
  await ctx.db.insert("ownerships", { projectId, ownerUserId: owner, trackId });

  return trackId;
});

const addClip = (t: Harness, trackId: Id<"tracks">, mappings: ReturnType<typeof legacy>[]) => t.run(async (ctx) => {
  const clipId = await ctx.db.insert("clips", {
    projectId, trackId, startSec: 0, duration: 1, name: "Legacy MIDI", midi: { wave: "sine", notes: [], mappings },
  });

  await ctx.db.insert("ownerships", { projectId, ownerUserId: owner, clipId });

  return clipId;
});

const migrate = (t: Harness, subject = owner) => t.withIdentity({ subject }).mutation(api.midiMappingsMigration.migrateLegacy, { projectId });

const snapshotV2 = (t: Harness) => t.withIdentity({ subject: owner }).query(api.control.snapshotV2, { projectId });

const project = (t: Harness) => t.run(async (ctx) => await ctx.db.query("projects").withIndex("by_room", (query) => query.eq("projectId", projectId)).unique());

test("legacy-midi-mappings-migrate-once-to-project: copies clip mappings, clears the clips, advances the revision once and a retry does nothing", async () => {
  const t = await setup();
  const first = await addInstrumentTrack(t, 0);
  const second = await addInstrumentTrack(t, 1);
  await addClip(t, first, [legacy("a"), legacy("shared")]);
  await addClip(t, second, [legacy("shared")]);

  const before = await snapshotV2(t);
  expect(before.midiMappings).toEqual([]);

  expect(await migrate(t)).toEqual({ status: "migrated" });

  const after = await snapshotV2(t);
  expect(after.project.revision).toBe(before.project.revision + 1);
  expect(after.clips.flatMap((clip) => clip.midi?.mappings ?? [])).toEqual([]);
  expect(after.midiMappings.map((mapping) => mapping.id)).toEqual(["a", "shared", expect.stringMatching(/^shared~/)]);
  expect(after.midiMappings.find((mapping) => mapping.id === "a")?.target).toEqual({ trackId: String(first), parameterId: "volume" });
  expect((await project(t))?.midiMappingsMigratedAt).toBeNumber();

  expect(await migrate(t)).toEqual({ status: "already-migrated" });
  expect((await snapshotV2(t)).project.revision).toBe(after.project.revision);
});

test("a colliding maximum-length ID migrates to a valid collection the snapshot still parses", async () => {
  const t = await setup();
  const longId = "x".repeat(256);
  await addClip(t, await addInstrumentTrack(t, 0), [legacy(longId)]);
  await addClip(t, await addInstrumentTrack(t, 1), [{ ...legacy(longId), outputMax: 0.5 }]);

  expect(await migrate(t)).toEqual({ status: "migrated" });

  const after = await snapshotV2(t);
  expect(after.midiMappings).toHaveLength(2);
  expect(after.midiMappings.every((mapping) => mapping.id.length <= 256)).toBe(true);
});

test("only the project owner migrates", async () => {
  const t = await setup();
  await addClip(t, await addInstrumentTrack(t, 0), [legacy("a")]);

  expect(await migrate(t, "stranger")).toEqual({ status: "not-owner" });
  expect((await snapshotV2(t)).midiMappings).toEqual([]);
  expect((await project(t))?.midiMappingsMigratedAt).toBeUndefined();
});

test("legacy-midi-migration-retries-atomically: a failed migration changes nothing and the retry completes it", async () => {
  const t = await setup();
  const track = await addInstrumentTrack(t, 0);
  const clipCount = Math.ceil(MAX_PROJECT_MIDI_MAPPINGS / MAX_MIDI_MAPPINGS) + 1;

  const clips: Id<"clips">[] = [];

  for (let index = 0; index < clipCount; index++) {
    clips.push(await addClip(t, track, Array.from({ length: MAX_MIDI_MAPPINGS }, (_, slot) => legacy(`c${index}-${slot}`))));
  }

  const before = await snapshotV2(t);

  await expect(migrate(t)).rejects.toThrow("limit");

  const failed = await snapshotV2(t);
  expect(failed.project.revision).toBe(before.project.revision);
  expect(failed.midiMappings).toEqual([]);
  expect(failed.clips.flatMap((clip) => clip.midi?.mappings ?? [])).toHaveLength(clipCount * MAX_MIDI_MAPPINGS);
  expect((await project(t))?.midiMappingsMigratedAt).toBeUndefined();

  await t.run(async (ctx) => {
    for (const clipId of clips.slice(0, 2)) await ctx.db.delete(clipId);
  });

  expect(await migrate(t)).toEqual({ status: "migrated" });
  expect((await snapshotV2(t)).midiMappings).toHaveLength((clipCount - 2) * MAX_MIDI_MAPPINGS);
});
