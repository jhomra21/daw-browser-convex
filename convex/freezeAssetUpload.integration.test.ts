import { expect, test } from "bun:test";
import { convexTest } from "convex-test";
import { readControlErrorV1 } from "@daw-browser/control";
import { api } from "./_generated/api";
import schema from "./schema";

// Failure modes for uploading a 'freeze' asset through the resumable protocol (PR 4). Written before the implementation.
const projectId = "project-freeze-upload";
const owner = "freeze-uploader";
const digest = "c".repeat(64);
const partBytes = 8 * 1024 * 1024;

const user = { subject: owner, tokenIdentifier: "token-freeze-upload" };
const worker = { subject: "maintenance-worker", dawWorker: true, tokenIdentifier: "worker-freeze-upload" };

const modules = {
  "./_generated/api.ts": () => import("./_generated/api"),
  "./projects.ts": () => import("./projects"),
  "./resumableAssetUploads.ts": () => import("./resumableAssetUploads"),
  "./r2Deletes.ts": () => import("./r2Deletes"),
};

const setup = async () => {
  const t = convexTest(schema, modules);
  await t.withIdentity({ subject: owner }).mutation(api.projects.createOwnedRoom, { projectId });

  return t;
};

type Harness = Awaited<ReturnType<typeof setup>>;

const start = (t: Harness, key: string, extra: { assetKind?: "freeze"; transport?: "resumable" } = { transport: "resumable" }) => t.withIdentity(user).mutation(api.resumableAssetUploads.beginUpload, {
  projectId, idempotencyKey: key, contentSha256: digest, name: "Freeze.wav", mimeType: "audio/wav", sizeBytes: partBytes, ...extra,
});

const refusal = async <Result>(run: () => Promise<Result>) => {
  try {
    await run();
  } catch (error) {
    return readControlErrorV1(error) ?? { code: "untyped", message: String(error) };
  }

  return undefined;
};

const finalize = async (t: Harness, key: string, assetKey: string, sessionId: string) => {
  await t.withIdentity(user).mutation(api.resumableAssetUploads.attachMultipartUpload, { projectId, idempotencyKey: key, contentSha256: digest, multipartUploadId: `multipart-${key}` });
  await t.run(async (ctx) => {
    const session = await ctx.db.query("assetUploadSessions").withIndex("by_session", (query) => query.eq("sessionId", sessionId)).unique();

    if (session) await ctx.db.patch(session._id, { status: "finalizing", completionToken: `token-${key}` });
  });

  return await t.withIdentity(worker).mutation(api.resumableAssetUploads.finalizeUpload, {
    projectId, assetKey, sessionId, multipartUploadId: `multipart-${key}`, completionToken: `token-${key}`, contentSha256: digest,
    durationSec: 1, sampleRate: 48_000, channelCount: 2,
  });
};

const sampleKinds = (t: Harness) => t.run(async (ctx) => (await ctx.db.query("samples").collect()).map((row) => [row.assetKey, row.sourceKind]));

test("freeze-kind-survives-finalize: an upload started with assetKind freeze is stored as a freeze asset", async () => {
  const t = await setup();
  const begun = await start(t, "freeze-key-0001", { transport: "resumable", assetKind: "freeze" });
  const receipt = await t.run((ctx) => ctx.db.query("assetUploadReceipts").first());

  expect(receipt?.assetKind).toBe("freeze");
  await finalize(t, "freeze-key-0001", begun.assetKey, begun.sessionId ?? "");
  expect(await sampleKinds(t)).toEqual([[begun.assetKey, "freeze"]]);
});

test("plain-uploads-stay-uploads: no assetKind still finalizes as an upload", async () => {
  const t = await setup();
  const begun = await start(t, "plain-key-00001");
  await finalize(t, "plain-key-00001", begun.assetKey, begun.sessionId ?? "");

  expect(await sampleKinds(t)).toEqual([[begun.assetKey, "upload"]]);
});

test("kind-is-part-of-the-request: replaying an idempotency key with another kind conflicts", async () => {
  const t = await setup();
  await start(t, "kind-key-000001", { transport: "resumable", assetKind: "freeze" });

  expect(await refusal(() => start(t, "kind-key-000001"))).toMatchObject({ code: "idempotency-conflict" });
});

test("freeze-assets-are-resumable-only: the multipart transport cannot create one", async () => {
  const t = await setup();

  expect(await refusal(() => t.withIdentity(user).mutation(api.resumableAssetUploads.beginUpload, {
    projectId, idempotencyKey: "multipart-key-01", contentSha256: digest, name: "Freeze.wav", mimeType: "audio/wav", sizeBytes: 12,
    durationSec: 1, sampleRate: 48_000, channelCount: 2, assetKind: "freeze",
  }))).toMatchObject({ code: "invalid-request" });
});

test("per-actor-cap-refuses-the-fifth-session-cleanly: a typed limit error the client queues behind", async () => {
  const t = await setup();

  for (let index = 1; index <= 4; index += 1) await start(t, `cap-key-${index}0000`, { transport: "resumable", assetKind: "freeze" });

  expect(await refusal(() => start(t, "cap-key-500000", { transport: "resumable", assetKind: "freeze" }))).toMatchObject({ code: "limit-exceeded", message: expect.stringMatching(/User resumable upload quota/) });
});

test("project-asset-cap-refuses-cleanly: 1,000 assets block the next freeze upload with a typed limit error", async () => {
  const t = await setup();
  const namespace = await t.run(async (ctx) => (await ctx.db.query("projects").first())?.storageNamespace ?? "");

  await t.run(async (ctx) => {
    for (let index = 0; index < 1_000; index += 1) {
      await ctx.db.insert("samples", {
        projectId, assetKey: `filler-${index}`, sourceKind: "upload", name: "f.wav", mimeType: "audio/wav", sizeBytes: 1, contentSha256: digest,
        r2Key: `asset-namespaces/${namespace}/filler-${index}`, ownerUserId: owner, createdAt: 1, updatedAt: 1,
      });
    }
  });

  expect(await refusal(() => start(t, "asset-cap-key-01", { transport: "resumable", assetKind: "freeze" }))).toMatchObject({ code: "limit-exceeded", message: expect.stringMatching(/asset limit/i) });
  expect(await t.run((ctx) => ctx.db.query("assetUploadReceipts").collect())).toEqual([]);
});
