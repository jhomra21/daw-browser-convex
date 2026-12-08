import { afterAll, expect, test } from "bun:test";
import { convexTest } from "convex-test";

import { api } from "./_generated/api";
import schema from "./schema";

const modules = {
  "./_generated/api.ts": () => import("./_generated/api"),
  "./projectAccess.ts": () => import("./projectAccess"),
  "./projects.ts": () => import("./projects"),
  "./shareInvites.ts": () => import("./shareInvites"),
};

// convexTest replaces globalThis.fetch with its own accessor and never restores it, so put the
// original descriptor back for the suites that run after this one in the same process.
const fetchDescriptor = Object.getOwnPropertyDescriptor(globalThis, "fetch");

afterAll(() => {
  if (fetchDescriptor) Object.defineProperty(globalThis, "fetch", fetchDescriptor);
  else Reflect.deleteProperty(globalThis, "fetch");
});

test("a share invite is refused while the cloud project is still being built, and allowed once the import finishes", async () => {
  const t = convexTest(schema, modules);
  const owner = t.withIdentity({ subject: "owner-import-pending" });

  await owner.mutation(api.projects.createOwnedRoom, { projectId: "moving-project", name: "Moving", importPending: true });

  const pending = await t.run(async (ctx) => (await ctx.db.query("projects").collect())
    .find((row) => row.projectId === "moving-project"));

  expect(pending?.importPendingAt).toBeTypeOf("number");
  await expect(owner.mutation(api.shareInvites.create, { projectId: "moving-project", role: "viewer" })).rejects.toThrow();
  expect(await t.run(async (ctx) => (await ctx.db.query("shareInvites").collect()).length)).toBe(0);

  await owner.mutation(api.projects.finishImport, { projectId: "moving-project" });

  const finished = await t.run(async (ctx) => (await ctx.db.query("projects").collect())
    .find((row) => row.projectId === "moving-project"));

  expect(finished?.importPendingAt).toBeUndefined();
  expect((await owner.mutation(api.shareInvites.create, { projectId: "moving-project", role: "viewer" })).token).toBeTypeOf("string");
});

test("a project created without the flag can be shared at once", async () => {
  const t = convexTest(schema, modules);
  const owner = t.withIdentity({ subject: "owner-no-import" });

  await owner.mutation(api.projects.createOwnedRoom, { projectId: "plain-project" });

  expect((await owner.mutation(api.shareInvites.create, { projectId: "plain-project", role: "viewer" })).token).toBeTypeOf("string");
});

test("a project being built does not appear in the owner's cloud project list until the import finishes", async () => {
  const t = convexTest(schema, modules);
  const owner = t.withIdentity({ subject: "owner-import-list" });

  await owner.mutation(api.projects.createOwnedRoom, { projectId: "listed-project", name: "Listed" });
  await owner.mutation(api.projects.createOwnedRoom, { projectId: "building-project", name: "Building", importPending: true });

  expect((await owner.query(api.projects.listMineDetailed, {})).map((project) => project.projectId)).toEqual(["listed-project"]);

  await owner.mutation(api.projects.finishImport, { projectId: "building-project" });

  expect((await owner.query(api.projects.listMineDetailed, {})).map((project) => project.projectId)).toEqual(["building-project", "listed-project"]);
});

test("only the owner can finish an import", async () => {
  const t = convexTest(schema, modules);

  await t.withIdentity({ subject: "owner-finish" }).mutation(api.projects.createOwnedRoom, { projectId: "guarded-project", importPending: true });

  await expect(t.withIdentity({ subject: "someone-else" }).mutation(api.projects.finishImport, { projectId: "guarded-project" })).rejects.toThrow();
});

const roleOf = (t: ReturnType<typeof convexTest>, projectId: string, userId: string) => (
  t.withIdentity({ subject: userId }).query(api.projectAccess.roleForUser, { projectId })
);

test("an editor invite makes the guest an editor, and only the owner can create it", async () => {
  const t = convexTest(schema, modules);
  const owner = t.withIdentity({ subject: "owner-editor-invite" });
  const guest = t.withIdentity({ subject: "guest-editor-invite" });

  await owner.mutation(api.projects.createOwnedRoom, { projectId: "editor-project" });
  await expect(guest.mutation(api.shareInvites.create, { projectId: "editor-project", role: "editor" })).rejects.toThrow();

  const { token } = await owner.mutation(api.shareInvites.create, { projectId: "editor-project", role: "editor" });

  expect(await guest.mutation(api.shareInvites.accept, { token })).toEqual({ projectId: "editor-project", role: "editor" });
  expect(await roleOf(t, "editor-project", "guest-editor-invite")).toBe("editor");
  expect(await owner.query(api.shareInvites.listAcceptedAccess, { projectId: "editor-project" })).toEqual([{ userId: "guest-editor-invite", role: "editor" }]);
});

test("accepting an invite again never lowers a role, and a higher invite raises a viewer", async () => {
  const t = convexTest(schema, modules);
  const owner = t.withIdentity({ subject: "owner-rank" });
  const guest = t.withIdentity({ subject: "guest-rank" });

  await owner.mutation(api.projects.createOwnedRoom, { projectId: "rank-project" });

  const viewerInvite = await owner.mutation(api.shareInvites.create, { projectId: "rank-project", role: "viewer" });
  const editorInvite = await owner.mutation(api.shareInvites.create, { projectId: "rank-project", role: "editor" });

  await guest.mutation(api.shareInvites.accept, { token: viewerInvite.token });
  expect(await roleOf(t, "rank-project", "guest-rank")).toBe("viewer");

  await guest.mutation(api.shareInvites.accept, { token: editorInvite.token });
  expect(await roleOf(t, "rank-project", "guest-rank")).toBe("editor");

  await guest.mutation(api.shareInvites.accept, { token: viewerInvite.token });
  expect(await roleOf(t, "rank-project", "guest-rank")).toBe("editor");

  await owner.mutation(api.shareInvites.accept, { token: viewerInvite.token });
  await owner.mutation(api.shareInvites.accept, { token: editorInvite.token });
  expect(await roleOf(t, "rank-project", "owner-rank")).toBe("owner");
});
