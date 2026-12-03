import { expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { convexTest } from "convex-test";
import { controlCapabilitiesV1, controlCapabilitiesV2, projectSnapshotSchemaV2, type ControlActionV1 } from "@daw-browser/control";
import { createMcpTranscript } from "../packages/control-mcp/src/mcp-transcript";
import type { ControlService } from "../packages/control-mcp/src/index";

import { api } from "./_generated/api";
import schema from "./schema";
import { readTrackFreezeFingerprints } from "./trackFreezeFingerprints";

// Discover, snapshot, preview, commit and re-observe track.freeze.set and track.freeze.clear through the MCP server on a Convex project.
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
const projectId = "project-1";
const renderedWith = { runtime: "browser" as const, timeSignature: { numerator: 4, denominator: 4 }, sampleRate: 48_000, tail: { thresholdDbfs: -60, holdSec: 1, maximumSec: 10 } };
const ref = (id: string) => ({ source: "persisted" as const, id });

test("an MCP client freezes and unfreezes a Convex track", async () => {
  const t = convexTest(schema, modules);
  const user = t.withIdentity({ subject: owner });
  await user.mutation(api.projects.createOwnedRoom, { projectId });

  const { trackId, clipId, track } = await t.run(async (ctx) => {
    for (const [assetKey, sourceKind] of [["upload-1", "upload"], ["freeze-asset-1", "freeze"]]) {
      await ctx.db.insert("samples", {
        projectId, assetKey, sourceKind, name: `${assetKey}.wav`, mimeType: "audio/wav", sizeBytes: 1,
        contentSha256: "a".repeat(64), r2Key: `asset-namespaces/test/${assetKey}`, duration: 40, sampleRate: 48_000, channelCount: 2, ownerUserId: owner, createdAt: 1, updatedAt: 1,
      });
    }

    const id = await ctx.db.insert("tracks", { projectId, name: "Audio", index: 0, kind: "audio" });
    await ctx.db.insert("mixerChannels", { projectId, trackId: id, volume: 0.8, channelRole: "track", sends: [] });
    await ctx.db.insert("ownerships", { projectId, ownerUserId: owner, trackId: id });

    const clip = await ctx.db.insert("clips", {
      projectId, trackId: id, startSec: 0, duration: 10, historyRef: "history-clip-1", sourceAssetKey: "upload-1", sourceKind: "upload", sourceDurationSec: 40, sourceSampleRate: 48_000, sourceChannelCount: 2,
    });

    await ctx.db.insert("ownerships", { projectId, ownerUserId: owner, clipId: clip });
    const doc = await ctx.db.get(id);

    if (!doc) throw new Error("track missing");

    return { trackId: String(id), clipId: String(clip), track: doc };
  });

  const service: ControlService = {
    capabilities: async () => controlCapabilitiesV1,
    capabilitiesV2: async () => controlCapabilitiesV2,
    snapshot: async () => { throw new Error("V1 snapshot is not part of this transcript"); },
    snapshotV2: ({ projectId: id }) => user.query(api.control.snapshotV2, { projectId: id }),
    preview: (request) => user.query(api.control.previewV1, { request }),
    commit: (request) => user.mutation(api.control.commitV1, { request }),
    requestApproval: (request) => user.mutation(api.control.requestApprovalV1, { request }),
    history: async () => { throw new Error("history is not part of this transcript"); },
    recoveries: async () => { throw new Error("recoveries are not part of this transcript"); },
  };

  const mcp = createMcpTranscript(service);
  const capabilities = await mcp.call("control_capabilities_v2", {});
  expect(JSON.stringify(capabilities.output)).toContain("track.freeze.set");
  expect(JSON.stringify(capabilities.output)).toContain("track.freeze.clear");

  const observed = async () => projectSnapshotSchemaV2.parse((await mcp.call("control_snapshot_v2", { projectId })).output);
    const before = await observed();
  expect(before.trackFreezes).toEqual([]);

  const fingerprints = await t.run(async (ctx) => {
    const { lockedInputsFingerprint, clipsFingerprint } = await readTrackFreezeFingerprints(ctx, track, { sampleRate: renderedWith.sampleRate, tail: renderedWith.tail });

    return { lockedInputs: lockedInputsFingerprint, clips: clipsFingerprint };
  });

  const set: ControlActionV1 = {
    kind: "track.freeze.set", track: ref(trackId), freezeId: "freeze-1",
    segments: [{ id: "seg-1", asset: ref("freeze-asset-1"), startSec: 0, durationSec: 20, sampleRate: 48_000, channelCount: 2 }],
    windows: [{ id: "w1", segmentId: "seg-1", contentOriginFileSec: 2, bodyEndFileSec: 6, tailEndFileSec: 9 }],
    clipWindowIds: { [clipId]: "w1" }, renderedBpm: 120, renderedWith, fingerprints,
  };

  const setPreview = await mcp.call("control_preview", { version: "v1", projectId, expectedRevision: before.project.revision, actions: [set] });
  expect(setPreview.failed).toBe(false);
  expect(setPreview.output).toMatchObject({ applied: true, approval: { required: false } });
  expect((await mcp.call("control_commit", { version: "v1", projectId, expectedRevision: before.project.revision, idempotencyKey: "freeze-set", actions: [set] })).failed).toBe(false);
  const frozen = await observed();
  expect(frozen.trackFreezes).toHaveLength(1);
  expect(frozen.trackFreezes[0]).toMatchObject({ id: "freeze-1", trackId, segments: [{ assetId: "freeze-asset-1" }] });

  const clear: ControlActionV1 = { kind: "track.freeze.clear", track: ref(trackId) };
  expect((await mcp.call("control_preview", { version: "v1", projectId, expectedRevision: frozen.project.revision, actions: [clear] })).failed).toBe(false);
  expect((await mcp.call("control_commit", { version: "v1", projectId, expectedRevision: frozen.project.revision, idempotencyKey: "freeze-clear", actions: [clear] })).failed).toBe(false);
  expect((await observed()).trackFreezes).toEqual([]);

  const directory = fileURLToPath(new URL("../acceptance-reports/track-freeze-control/", import.meta.url));
  await mkdir(directory, { recursive: true });
  await writeFile(`${directory}mcp-convex.json`, `${JSON.stringify({ suite: "convex/trackFreezeMcp.e2e.test.ts", target: "Convex project", steps: mcp.steps }, null, 2)}\n`);
});
