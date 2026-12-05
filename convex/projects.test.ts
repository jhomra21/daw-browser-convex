import { afterAll, expect, test } from "bun:test";
import { convexTest } from "convex-test";
import { readControlErrorV1 } from "@daw-browser/control";

import { api } from "./_generated/api";
import schema from "./schema";

const modules = {
  "./_generated/api.ts": () => import("./_generated/api"),
  "./projects.ts": () => import("./projects"),
};

// convexTest replaces globalThis.fetch with its own accessor and never restores it, so put the
// original descriptor back for the suites that run after this one in the same process.
const fetchDescriptor = Object.getOwnPropertyDescriptor(globalThis, "fetch");

afterAll(() => {
  if (fetchDescriptor) Object.defineProperty(globalThis, "fetch", fetchDescriptor);
  else Reflect.deleteProperty(globalThis, "fetch");
});

test("rejects a time signature denominator outside the Live set", async () => {
  const t = convexTest(schema, modules);
  const owner = t.withIdentity({ subject: "owner-denominator" });

  await owner.mutation(api.projects.createOwnedRoom, { projectId: "project-denominator" });
  await owner.mutation(api.projects.setTimelineSettings, { projectId: "project-denominator", timeSignatureDenominator: 16 });
  await expect(owner.mutation(api.projects.setTimelineSettings, {
    projectId: "project-denominator",
    timeSignatureDenominator: 32,
  })).rejects.toThrow("Unsupported time signature denominator");
});

test("creates an owned room without a name for existing callers", async () => {
  const t = convexTest(schema, modules);

  const result = await t.withIdentity({ subject: "owner-project-create" }).mutation(
    api.projects.createOwnedRoom,
    { projectId: "project-create-without-name" },
  );

  const project = await t.run(async (ctx) => (await ctx.db.query("projects").collect())
    .find((row) => row.projectId === "project-create-without-name"));

  expect(result).toEqual({ status: "created" });
  expect(project?.name).toBe("Untitled");
});

test("stores the supplied owned room name", async () => {
  const t = convexTest(schema, modules);

  await t.withIdentity({ subject: "owner-named-project-create" }).mutation(
    api.projects.createOwnedRoom,
    { projectId: "project-create-with-name", name: "Cloud" },
  );

  const project = await t.run(async (ctx) => (await ctx.db.query("projects").collect())
    .find((row) => row.projectId === "project-create-with-name"));

  expect(project?.name).toBe("Cloud");
});

test("reports an existing project owned by another user as a typed conflict", async () => {
  const t = convexTest(schema, modules);
  await t.withIdentity({ subject: "owner-existing-project" }).mutation(
    api.projects.createOwnedRoom,
    { projectId: "project-already-owned" },
  );

  const error = await t.withIdentity({ subject: "other-owner" })
    .mutation(api.projects.createOwnedRoom, { projectId: "project-already-owned" })
    .then(() => undefined, readControlErrorV1);

  expect(error).toMatchObject({ code: "validation", message: "Project already exists." });
});
