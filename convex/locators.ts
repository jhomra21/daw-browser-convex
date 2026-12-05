import { v } from "convex/values";
import { compareProjectLocators, MAX_PROJECT_LOCATORS, projectLocatorSchema, type ProjectLocator } from "@daw-browser/shared";
import type { Doc } from "./_generated/dataModel";
import { mutation, type DatabaseReader, type DatabaseWriter } from "./_generated/server";
import { fail } from "./errors";
import { requireAuthenticatedUserId } from "./identity";
import { requireProjectRole } from "./projectAccess";
import { editProject } from "./projectRows";

const toLocator = (row: Doc<"locators">): ProjectLocator => (
  row.name === undefined ? { id: row.locatorId, timeSec: row.timeSec } : { id: row.locatorId, timeSec: row.timeSec, name: row.name }
);

export const listProjectLocators = async (ctx: { db: DatabaseReader }, projectId: string) => {
  const rows = await ctx.db.query("locators").withIndex("by_project", (query) => query.eq("projectId", projectId))
    .take(MAX_PROJECT_LOCATORS + 1);

  if (rows.length > MAX_PROJECT_LOCATORS) fail("limit-exceeded", "Project locator limit exceeded.");

  return rows.map(toLocator).sort(compareProjectLocators);
};

const findLocatorRow = (ctx: { db: DatabaseReader }, projectId: string, locatorId: string) => (
  ctx.db.query("locators").withIndex("by_project_locator", (query) => query.eq("projectId", projectId).eq("locatorId", locatorId)).unique()
);

const locatorsEqual = (left: ProjectLocator, right: ProjectLocator) => (
  left.timeSec === right.timeSec && left.name === right.name
);

/** Inserts a locator, or replaces the one with the same ID. Reports whether anything changed. */
export const setLocatorRow = async (ctx: { db: DatabaseWriter }, projectId: string, locator: ProjectLocator) => {
  const existing = await findLocatorRow(ctx, projectId, locator.id);

  if (existing && locatorsEqual(toLocator(existing), locator)) return { changed: false };

  const fields = { locatorId: locator.id, timeSec: locator.timeSec, name: locator.name, updatedAt: Date.now() };

  if (existing) await ctx.db.replace(existing._id, { projectId, ...fields });
  else await ctx.db.insert("locators", { projectId, ...fields });

  return { changed: true };
};

export const removeLocatorRow = async (ctx: { db: DatabaseWriter }, projectId: string, locatorId: string) => {
  const existing = await findLocatorRow(ctx, projectId, locatorId);

  if (!existing) return { changed: false };
  await ctx.db.delete(existing._id);

  return { changed: true };
};

/** The record a `locator.remove` is about to delete, in the shape a recovery keeps it. */
export const captureLocatorRecovery = async (ctx: { db: DatabaseReader }, projectId: string, locatorId: string) => {
  const existing = await findLocatorRow(ctx, projectId, locatorId);

  return existing ? { locator: toLocator(existing) } : null;
};

const parseLocator = (locator: { id: string; timeSec: number; name: string | undefined }) => {
  const parsed = projectLocatorSchema.safeParse(locator);

  return parsed.success ? parsed.data : fail("validation", parsed.error.issues[0]?.message ?? "Invalid locator.");
};

const requireLocatorRoom = async (ctx: { db: DatabaseReader }, projectId: string) => {
  if ((await listProjectLocators(ctx, projectId)).length >= MAX_PROJECT_LOCATORS) {
    fail("limit-exceeded", `A project holds at most ${MAX_PROJECT_LOCATORS} locators.`);
  }
};

const locatorArgs = { projectId: v.string(), locatorId: v.string(), timeSec: v.number(), name: v.optional(v.string()) };

const status = (changed: boolean) => ({ status: changed ? "applied" : "noop" } satisfies { status: "applied" | "noop" });

export const add = mutation({
  args: locatorArgs,
  handler: async (ctx, { projectId, locatorId, timeSec, name }) => {
    const userId = await requireAuthenticatedUserId(ctx);
    await requireProjectRole(ctx, projectId, userId, ["owner", "editor"]);
    const locator = parseLocator({ id: locatorId, timeSec, name });

    return status((await editProject(ctx, projectId, async () => {
      if (await findLocatorRow(ctx, projectId, locator.id)) fail("validation", `Locator "${locator.id}" already exists.`);
      await requireLocatorRoom(ctx, projectId);

      return setLocatorRow(ctx, projectId, locator);
    })).changed);
  },
});

export const update = mutation({
  args: locatorArgs,
  handler: async (ctx, { projectId, locatorId, timeSec, name }) => {
    const userId = await requireAuthenticatedUserId(ctx);
    await requireProjectRole(ctx, projectId, userId, ["owner", "editor"]);
    const locator = parseLocator({ id: locatorId, timeSec, name });

    return status((await editProject(ctx, projectId, async () => {
      if (!await findLocatorRow(ctx, projectId, locator.id)) fail("not-found", `Locator "${locator.id}" was not found.`);

      return setLocatorRow(ctx, projectId, locator);
    })).changed);
  },
});

export const remove = mutation({
  args: { projectId: v.string(), locatorId: v.string() },
  handler: async (ctx, { projectId, locatorId }) => {
    const userId = await requireAuthenticatedUserId(ctx);
    await requireProjectRole(ctx, projectId, userId, ["owner", "editor"]);

    return status((await editProject(ctx, projectId, async () => {
      const result = await removeLocatorRow(ctx, projectId, locatorId);

      if (!result.changed) fail("not-found", `Locator "${locatorId}" was not found.`);

      return result;
    })).changed);
  },
});
