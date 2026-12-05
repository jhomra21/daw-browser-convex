import { expect, test } from "bun:test";
import { convexTest } from "convex-test";
import { PROJECT_MANIFEST_SCHEMA_VERSION, type ProjectManifest } from "@daw-browser/shared";
import { api } from "./_generated/api";
import schema from "./schema";

const owner = "backup-owner";
const projectId = "backup-project";

const manifest: ProjectManifest = {
  schemaVersion: PROJECT_MANIFEST_SCHEMA_VERSION,
  projectId,
  name: "Backup",
  mode: "backup",
  updatedAt: 1,
  entityCount: 1,
  assetCount: 0,
  entities: [{ kind: "track", id: "track-1", value: { name: "Track" }, updatedAt: 1 }],
  assets: [],
  projectState: [],
  syncState: [],
  externalPluginArtifacts: [],
};

const modules = {
  "./_generated/api.ts": () => import("./_generated/api"),
  "./cloudBackups.ts": () => import("./cloudBackups"),
  "./projects.ts": () => import("./projects"),
};

const setup = async () => {
  const t = convexTest(schema, modules);
  await t.withIdentity({ subject: owner }).mutation(api.projects.createOwnedRoom, { projectId });

  return t;
};

test("backup upsert reports invalid pending delete keys as validation errors", async () => {
  const t = await setup();
  await expect(t.withIdentity({ subject: owner }).mutation(api.cloudBackups.upsertLatest, {
    projectId,
    manifest,
    conflictAction: "overwrite",
    pendingDeletedCloudKeys: ["not-a-backup-key"],
  })).rejects.toThrow('"code":"validation","message":"Invalid R2 delete key."');
});

test("backup conflict checking reports mismatched entity counts as validation errors", async () => {
  const t = await setup();
  await expect(t.withIdentity({ subject: owner }).query(api.cloudBackups.checkConflict, {
    projectId,
    manifest: { ...manifest, entityCount: 2 },
  })).rejects.toThrow('"code":"validation","message":"Project manifest entity count does not match entities."');
});
