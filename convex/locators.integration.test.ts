import { expect, test } from "bun:test";
import { convexTest } from "convex-test";
import { projectSnapshotSchemaV1, readControlErrorV1, type ControlActionV1 } from "@daw-browser/control";
import { MAX_PROJECT_LOCATORS } from "@daw-browser/shared";

import { api } from "./_generated/api";
import schema from "./schema";

const modules = {
  "./_generated/api.ts": () => import("./_generated/api"),
  "./control.ts": () => import("./control"),
  "./locators.ts": () => import("./locators"),
  "./projects.ts": () => import("./projects"),
  "./r2Deletes.ts": () => import("./r2Deletes"),
  "./timeline.ts": () => import("./timeline"),
};

const owner = "owner-1";
const editor = "editor-1";
const viewer = "viewer-1";
const stranger = "stranger-1";
const projectId = "project-1";

const setup = async () => {
  const t = convexTest(schema, modules);
  await t.withIdentity({ subject: owner }).mutation(api.projects.createOwnedRoom, { projectId });

  await t.run(async (ctx) => {
    await ctx.db.insert("ownerships", { projectId, ownerUserId: editor, role: "editor" });
    await ctx.db.insert("ownerships", { projectId, ownerUserId: viewer, role: "viewer" });
  });

  return { t, user: t.withIdentity({ subject: owner }), editorUser: t.withIdentity({ subject: editor }), viewerUser: t.withIdentity({ subject: viewer }), strangerUser: t.withIdentity({ subject: stranger }) };
};

type World = Awaited<ReturnType<typeof setup>>;

const rows = (world: World) => world.t.run((ctx) => ctx.db.query("locators").collect());
const view = (world: World) => world.user.query(api.timeline.fullView, { projectId });
const snapshotV2 = (world: World) => world.user.query(api.control.snapshotV2, { projectId });

const refused = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return readControlErrorV1(error);
  }

  return undefined;
};

let commitCount = 0;

const commit = (world: World, actions: ControlActionV1[], expectedRevision?: number) => world.user.mutation(api.control.commitV1, {
  request: { version: "v1", projectId, idempotencyKey: `locator-commit-${commitCount++}`, expectedRevision, actions },
});

test("add, update and remove store one row per locator and stamp the project revision", async () => {
  const world = await setup();
  const revision = (await view(world)).project.revision;

  expect(await world.user.mutation(api.locators.add, { projectId, locatorId: "locator-1", timeSec: 8, name: "Verse" })).toEqual({ status: "applied" });
  expect(await rows(world)).toEqual([expect.objectContaining({ projectId, locatorId: "locator-1", timeSec: 8, name: "Verse" })]);
  expect((await view(world)).project.revision).toBe(revision + 1);

  expect(await world.user.mutation(api.locators.update, { projectId, locatorId: "locator-1", timeSec: 16 })).toEqual({ status: "applied" });
  expect((await view(world)).locators).toEqual([{ id: "locator-1", timeSec: 16 }]);
  expect(await rows(world)).toHaveLength(1);

  expect(await world.user.mutation(api.locators.update, { projectId, locatorId: "locator-1", timeSec: 16 })).toEqual({ status: "noop" });
  expect((await view(world)).project.revision).toBe(revision + 2);

  expect(await world.user.mutation(api.locators.remove, { projectId, locatorId: "locator-1" })).toEqual({ status: "applied" });
  expect(await rows(world)).toEqual([]);
  expect((await view(world)).locators).toEqual([]);
});

test("typed errors: duplicate add, unknown update and remove, bad time, full project", async () => {
  const world = await setup();
  await world.user.mutation(api.locators.add, { projectId, locatorId: "locator-1", timeSec: 1 });

  expect(await refused(world.user.mutation(api.locators.add, { projectId, locatorId: "locator-1", timeSec: 2 }))).toMatchObject({ code: "validation" });
  expect(await refused(world.user.mutation(api.locators.update, { projectId, locatorId: "missing", timeSec: 2 }))).toMatchObject({ code: "not-found" });
  expect(await refused(world.user.mutation(api.locators.remove, { projectId, locatorId: "missing" }))).toMatchObject({ code: "not-found" });
  expect(await refused(world.user.mutation(api.locators.add, { projectId, locatorId: "locator-2", timeSec: -1 }))).toMatchObject({ code: "validation" });
  expect(await refused(world.user.mutation(api.locators.add, { projectId, locatorId: "locator-3", timeSec: 1, name: "" }))).toMatchObject({ code: "validation" });

  await world.t.run(async (ctx) => {
    for (let index = 0; index < MAX_PROJECT_LOCATORS - 1; index++) await ctx.db.insert("locators", { projectId, locatorId: `bulk-${index}`, timeSec: index, updatedAt: 1 });
  });

  expect(await refused(world.user.mutation(api.locators.add, { projectId, locatorId: "one-too-many", timeSec: 1 }))).toMatchObject({ code: "limit-exceeded" });
  expect(await rows(world)).toHaveLength(MAX_PROJECT_LOCATORS);
});

test("owners and editors write, viewers and strangers are refused, and every member reads", async () => {
  const world = await setup();

  await world.editorUser.mutation(api.locators.add, { projectId, locatorId: "by-editor", timeSec: 4 });
  expect(await refused(world.viewerUser.mutation(api.locators.add, { projectId, locatorId: "by-viewer", timeSec: 1 }))).toMatchObject({ code: "forbidden" });
  expect(await refused(world.viewerUser.mutation(api.locators.update, { projectId, locatorId: "by-editor", timeSec: 9 }))).toMatchObject({ code: "forbidden" });
  expect(await refused(world.viewerUser.mutation(api.locators.remove, { projectId, locatorId: "by-editor" }))).toMatchObject({ code: "forbidden" });
  expect(await refused(world.strangerUser.mutation(api.locators.add, { projectId, locatorId: "by-stranger", timeSec: 1 }))).toMatchObject({ code: "forbidden" });
  expect(await refused(world.strangerUser.query(api.timeline.fullView, { projectId }))).toMatchObject({ code: "forbidden" });

  expect((await world.viewerUser.query(api.timeline.fullView, { projectId })).locators).toEqual([{ id: "by-editor", timeSec: 4 }]);
  expect((await rows(world)).map((row) => row.locatorId)).toEqual(["by-editor"]);
});

test("the timeline view and the V2 snapshot list locators by time, then ID; the V1 snapshot is unchanged", async () => {
  const world = await setup();

  await world.user.mutation(api.locators.add, { projectId, locatorId: "b", timeSec: 10 });
  await world.user.mutation(api.locators.add, { projectId, locatorId: "a", timeSec: 10, name: "Drop" });
  await world.user.mutation(api.locators.add, { projectId, locatorId: "c", timeSec: 0 });

  const expected = [{ id: "c", timeSec: 0 }, { id: "a", timeSec: 10, name: "Drop" }, { id: "b", timeSec: 10 }];
  expect((await view(world)).locators).toEqual(expected);
  expect((await snapshotV2(world)).locators).toEqual(expected);

  const v1 = await world.user.query(api.control.snapshotV1, { projectId });
  expect(Object.keys(v1)).not.toContain("locators");
  expect(() => projectSnapshotSchemaV1.parse(v1)).not.toThrow();
});

test("locator control actions preview without writing, commit, and share rows with the mutations", async () => {
  const world = await setup();
  const add: ControlActionV1 = { kind: "locator.add", locator: { id: "locator-1", timeSec: 8, name: "Verse" } };

  const preview = await world.user.query(api.control.previewV1, { request: { version: "v1", projectId, actions: [add] } });
  expect(preview.applied).toBe(true);
  expect(preview.approval?.required).toBe(false);
  expect(await rows(world)).toEqual([]);

  const added = await commit(world, [add]);
  expect(added.applied).toBe(true);
  expect(added.revision).toBe(added.priorRevision + 1);
  expect((await snapshotV2(world)).locators).toEqual([{ id: "locator-1", timeSec: 8, name: "Verse" }]);

  await expect(commit(world, [add])).rejects.toThrow("already exists");

  const updated = await commit(world, [{ kind: "locator.update", locator: { id: "locator-1", timeSec: 9 } }]);
  expect(updated.applied).toBe(true);
  expect((await snapshotV2(world)).locators).toEqual([{ id: "locator-1", timeSec: 9 }]);
  expect((await commit(world, [{ kind: "locator.update", locator: { id: "locator-1", timeSec: 9 } }])).applied).toBe(false);

  await commit(world, [{ kind: "locator.remove", locatorId: "locator-1" }]);
  expect(await rows(world)).toEqual([]);
});

test("a viewer cannot preview or commit a locator action, and a stale revision is refused", async () => {
  const world = await setup();
  const add: ControlActionV1 = { kind: "locator.add", locator: { id: "locator-1", timeSec: 8 } };

  expect(await refused(world.viewerUser.query(api.control.previewV1, { request: { version: "v1", projectId, actions: [add] } }))).toMatchObject({ code: "forbidden" });
  expect(await refused(world.viewerUser.mutation(api.control.commitV1, { request: { version: "v1", projectId, idempotencyKey: "viewer-locator", actions: [add] } }))).toMatchObject({ code: "forbidden" });

  const stale = await snapshotV2(world);
  await commit(world, [add]);
  expect(await refused(commit(world, [{ kind: "locator.update", locator: { id: "locator-1", timeSec: 2 } }], stale.project.revision))).toMatchObject({ code: "revision-conflict" });
  expect((await snapshotV2(world)).locators).toEqual([{ id: "locator-1", timeSec: 8 }]);
});

test("locator.remove captures a recovery, locator.restore and recovery.restore put the record back once", async () => {
  const world = await setup();
  await commit(world, [{ kind: "locator.add", locator: { id: "locator-1", timeSec: 8, name: "Verse" } }]);

  const removed = await commit(world, [{ kind: "locator.remove", locatorId: "locator-1" }]);
  expect(removed.recoveries).toEqual([expect.objectContaining({ actionIndex: 0, kind: "locator.remove" })]);

  const recoveryId = removed.recoveries[0]?.id ?? "";
  expect((await commit(world, [{ kind: "recovery.restore", recovery: { id: recoveryId } }])).applied).toBe(true);
  expect((await snapshotV2(world)).locators).toEqual([{ id: "locator-1", timeSec: 8, name: "Verse" }]);
  expect(await refused(commit(world, [{ kind: "recovery.restore", recovery: { id: recoveryId } }]))).toBeDefined();

  const update = await commit(world, [{ kind: "locator.update", locator: { id: "locator-1", timeSec: 9 } }]);
  expect(update.recoveries).toEqual([]);

  await commit(world, [{ kind: "locator.remove", locatorId: "locator-1" }]);
  await commit(world, [{ kind: "locator.restore", locator: { id: "locator-1", timeSec: 8 } }]);
  expect((await snapshotV2(world)).locators).toEqual([{ id: "locator-1", timeSec: 8 }]);
  await expect(commit(world, [{ kind: "locator.restore", locator: { id: "locator-1", timeSec: 8 } }])).rejects.toThrow("already exists");
});

test("deleting the project deletes its locators and leaves other projects' alone", async () => {
  const world = await setup();
  await world.user.mutation(api.projects.createOwnedRoom, { projectId: "project-2" });
  await world.user.mutation(api.locators.add, { projectId, locatorId: "locator-1", timeSec: 1 });
  await world.user.mutation(api.locators.add, { projectId: "project-2", locatorId: "locator-1", timeSec: 1 });

  await world.user.mutation(api.projects.prepareCloudRoomDeleteAsOwner, { projectId });
  await world.user.mutation(api.projects.finalizeCloudRoomDeleteAsOwner, { projectId });

  expect((await rows(world)).map((row) => row.projectId)).toEqual(["project-2"]);
});
