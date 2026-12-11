import { expect, test } from "bun:test";
import { convexTest } from "convex-test";
import { TRACK_COLOR_PALETTE } from "@daw-browser/shared";

import { api } from "./_generated/api";
import schema from "./schema";

const modules = {
  "./_generated/api.ts": () => import("./_generated/api"),
  "./assets.ts": () => import("./assets"),
  "./resumableAssetUploads.ts": () => import("./resumableAssetUploads"),
  "./control.ts": () => import("./control"),
  "./projects.ts": () => import("./projects"),
  "./r2Deletes.ts": () => import("./r2Deletes"),
  "./tracks.ts": () => import("./tracks"),
};

const owner = "owner-1";
const projectId = "project-1";

test("control track.create gives each new track the next palette color and keeps an explicit one", async () => {
  const t = convexTest(schema, modules);
  await t.withIdentity({ subject: owner }).mutation(api.projects.createOwnedRoom, { projectId });

  await t.withIdentity({ subject: owner }).mutation(api.control.commitV1, {
    request: {
      version: "v1",
      projectId,
      idempotencyKey: "colored-tracks",
      actions: [
        { kind: "track.create", clientRef: "a", trackKind: "audio" },
        { kind: "track.create", clientRef: "b", trackKind: "instrument" },
        { kind: "track.create", clientRef: "custom", trackKind: "audio", color: "#123456" },
        { kind: "track.create", clientRef: "ret", trackKind: "audio", channelRole: "return" },
      ],
    },
  });

  const tracks = await t.run((ctx) => ctx.db.query("tracks").collect());

  expect(tracks.sort((left, right) => left.index - right.index).map((track) => track.color)).toEqual([
    TRACK_COLOR_PALETTE[0],
    TRACK_COLOR_PALETTE[1],
    "#123456",
    TRACK_COLOR_PALETTE[2],
  ]);
});

test("a client that sends its own color or none through tracks.serverCreate is unchanged", async () => {
  const t = convexTest(schema, modules);
  await t.withIdentity({ subject: owner }).mutation(api.projects.createOwnedRoom, { projectId });
  const asOwner = t.withIdentity({ subject: owner });

  await asOwner.mutation(api.tracks.serverCreate, { projectId, color: "#abcdef" });
  await asOwner.mutation(api.tracks.serverCreate, { projectId });

  const tracks = await t.run((ctx) => ctx.db.query("tracks").collect());

  expect(tracks.sort((left, right) => left.index - right.index).map((track) => track.color)).toEqual(["#abcdef", undefined]);
});
