import { expect, test } from "bun:test";
import { convexTest } from "convex-test";

import { api } from "./_generated/api";
import schema from "./schema";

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
  "./tracks.ts": () => import("./tracks"),
};

const projectId = "project-names";

// A client that asks for the same index twice, or for a group beside tracks it cannot see yet, still gets names no other track has.
test("tracks created without a name get names no other track in the project has", async () => {
  const t = convexTest(schema, modules);
  const user = t.withIdentity({ subject: "owner-1" });
  await user.mutation(api.projects.createOwnedRoom, { projectId });

  for (let creation = 0; creation < 4; creation += 1) await user.mutation(api.tracks.serverCreate, { projectId, index: 0 });
  await user.mutation(api.tracks.serverCreate, { projectId, channelRole: "group" });
  await user.mutation(api.tracks.serverCreate, { projectId, channelRole: "group" });
  const names = (await t.run(async (ctx) => await ctx.db.query("tracks").collect())).map((track) => track.name);

  expect(new Set(names).size).toBe(names.length);
  expect(names.filter((name) => name.startsWith("Group")).sort()).toEqual(["Group", "Group 2"]);
});
