import { mutation, query, type DatabaseReader, type MutationCtx } from "./_generated/server";
import { v } from "convex/values";
import { projectR2DeletePrefixes } from "@daw-browser/shared";
import { listAccessibleProjects, requireProjectRole } from "./projectAccess";
import { requireAuthenticatedUserId } from "./identity";
import { removeProjectMemberAccessAndTransferEntities } from "./projectMembership";
import { deleteProjectRows } from "./projectCascade";
import { enqueueMultipartAbortRows, enqueueR2DeleteRows } from "./r2Deletes";
import { editProject, ensureOwnedProjectRow, getProjectRow, requireProjectRow } from "./projectRows";
import { fail } from "./errors";

type RowOperationResult<State extends object> =
  | { changed: false; value: State & { status: "noop" } }
  | { changed: true; value: State & { status: "applied" } };

type ProjectTimelineSettingsInput = {
  tempoBpm?: number;
  timeSignatureNumerator?: number;
  timeSignatureDenominator?: number;
  loopEnabled?: boolean;
  loopStartSec?: number;
  loopEndSec?: number;
};

type ProjectTimelineSettingsState = {
  tempoBpm: number;
  timeSignatureNumerator: number;
  timeSignatureDenominator: number;
  loopEnabled: boolean;
  loopStartSec: number;
  loopEndSec: number;
};

const noopRowOperation = <State extends object>(state: State): RowOperationResult<State> => ({
  changed: false,
  value: { ...state, status: "noop" },
});

const appliedRowOperation = <State extends object>(state: State): RowOperationResult<State> => ({
  changed: true,
  value: { ...state, status: "applied" },
});

const statusResult = <Status extends string>(status: Status) => ({ status });

async function retainProjectMultipartAborts(ctx: MutationCtx, projectId: string, storageNamespace: string) {
  const sessions = (await ctx.db.query("assetUploadSessions")
    .withIndex("by_project_status", (q) => q.eq("projectId", projectId))
    .collect()).filter((session) => session.status === "uploading"
      || session.status === "completing"
      || session.status === "verifying"
      || session.status === "finalizing");

  await enqueueMultipartAbortRows(ctx, {
    projectId,
    storageNamespace,
    uploads: sessions.map((session) => ({
      r2Key: session.r2Key,
      multipartUploadId: session.multipartUploadId,
    })),
  });
}

async function findOwnedProject(ctx: { db: DatabaseReader }, projectId: string, userId: string) {
  const project = await getProjectRow(ctx, projectId);

  return project?.ownerUserId === userId ? project : null;
}

async function setRoomProjectDeletionPendingAt(
  ctx: MutationCtx,
  projectId: string,
  deletionPendingAt: number | undefined,
) {
  const project = await getProjectRow(ctx, projectId);

  if (project) await ctx.db.patch(project._id, { deletionPendingAt });
}

export async function setProjectNameRow(
  ctx: MutationCtx,
  projectId: string,
  name: string,
) {
  const project = await requireProjectRow(ctx, projectId);
  const trimmed = name.trim().slice(0, 120);
  const state = { name: trimmed.length ? trimmed : "Untitled" };

  if (project.name === state.name) return noopRowOperation(state);
  await ctx.db.patch(project._id, state);

  return appliedRowOperation(state);
}

export async function setProjectTimelineSettingsRow(
  ctx: MutationCtx,
  projectId: string,
  input: ProjectTimelineSettingsInput,
) {
  const project = await requireProjectRow(ctx, projectId);

  const tempoBpm = input.tempoBpm === undefined
    ? project.tempoBpm
    : Math.min(300, Math.max(30, Math.round(input.tempoBpm)));

  const timeSignatureNumerator = input.timeSignatureNumerator === undefined
    ? project.timeSignatureNumerator
    : Math.min(32, Math.max(1, Math.round(input.timeSignatureNumerator)));

  const timeSignatureDenominator = input.timeSignatureDenominator === undefined
    ? project.timeSignatureDenominator
    : input.timeSignatureDenominator;

  if (![1, 2, 4, 8, 16].includes(timeSignatureDenominator)) {
    fail("validation", "Unsupported time signature denominator.");
  }

  const loopStartSec = input.loopStartSec === undefined
    ? project.loopStartSec
    : Math.max(0, input.loopStartSec);

  const loopEndSec = input.loopEndSec === undefined
    ? project.loopEndSec
    : Math.max(loopStartSec + 0.05, input.loopEndSec);

  const state: ProjectTimelineSettingsState = {
    tempoBpm,
    timeSignatureNumerator,
    timeSignatureDenominator,
    loopEnabled: input.loopEnabled ?? project.loopEnabled,
    loopStartSec,
    loopEndSec,
  };

  const changed = (
    project.tempoBpm !== state.tempoBpm
    || project.timeSignatureNumerator !== state.timeSignatureNumerator
    || project.timeSignatureDenominator !== state.timeSignatureDenominator
    || project.loopEnabled !== state.loopEnabled
    || project.loopStartSec !== state.loopStartSec
    || project.loopEndSec !== state.loopEndSec
  );

  if (!changed) return noopRowOperation(state);
  await ctx.db.patch(project._id, state);

  return appliedRowOperation(state);
}

export const listMineDetailed = query({
  args: {},
  returns: v.array(v.object({ projectId: v.string(), name: v.string() })),
  handler: async (ctx) => {
    const userId = await requireAuthenticatedUserId(ctx);

    return listAccessibleProjects(ctx, userId);
  },
});

export const createOwnedRoom = mutation({
  args: { projectId: v.string(), name: v.optional(v.string()), importPending: v.optional(v.boolean()) },
  returns: v.object({ status: v.union(v.literal("created"), v.literal("exists")) }),
  handler: async (ctx, { projectId, name, importPending }) => {
    const userId = await requireAuthenticatedUserId(ctx);
    const existingProject = await getProjectRow(ctx, projectId);

    if (existingProject) {
      if (existingProject.deletionPendingAt !== undefined) {
        fail("validation", "Project deletion is pending.");
      }

      if (existingProject.ownerUserId === userId) {
        return statusResult("exists");
      }

      fail("validation", "Project already exists.");
    }

    const created = await ensureOwnedProjectRow(ctx, projectId, userId, name);

    if (importPending && created.status === "created") {
      await ctx.db.patch(created.project._id, { importPendingAt: Date.now() });
    }

    return { status: created.status };
  },
});

export const finishImport = mutation({
  args: { projectId: v.string() },
  returns: v.null(),
  handler: async (ctx, { projectId }) => {
    const userId = await requireAuthenticatedUserId(ctx);
    await requireProjectRole(ctx, projectId, userId, ["owner"]);
    const project = await requireProjectRow(ctx, projectId);

    if (project.importPendingAt !== undefined) await ctx.db.patch(project._id, { importPendingAt: undefined });

    return null;
  },
});

export const exists = query({
  args: { projectId: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { projectId }) => {
    const row = await getProjectRow(ctx, projectId);

    return Boolean(row);
  },
});

export const canDeleteAsOwner = query({
  args: { projectId: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { projectId }) => {
    const userId = await requireAuthenticatedUserId(ctx);

    return Boolean(await findOwnedProject(ctx, projectId, userId));
  },
});

export const prepareCloudRoomDeleteAsOwner = mutation({
  args: { projectId: v.string() },
  returns: v.object({ status: v.literal("pending") }),
  handler: async (ctx, { projectId }) => {
    const userId = await requireAuthenticatedUserId(ctx);
    const ownerProject = await findOwnedProject(ctx, projectId, userId);

    if (!ownerProject) fail("forbidden", "Only project owners can delete this project.");
    const deletionPendingAt = ownerProject.deletionPendingAt ?? Date.now();
    await setRoomProjectDeletionPendingAt(ctx, projectId, deletionPendingAt);

    return statusResult("pending");
  },
});

export const finalizeCloudRoomDeleteAsOwner = mutation({
  args: { projectId: v.string() },
  returns: v.object({ status: v.literal("deleted") }),
  handler: async (ctx, { projectId }) => {
    const userId = await requireAuthenticatedUserId(ctx);
    const ownerProject = await findOwnedProject(ctx, projectId, userId);

    if (!ownerProject) {
      return statusResult("deleted");
    }

    if (ownerProject.deletionPendingAt === undefined) {
      fail("validation", "Project deletion is not pending.");
    }

    await retainProjectMultipartAborts(ctx, projectId, ownerProject.storageNamespace);
    await deleteProjectRows(ctx, projectId);
    await enqueueR2DeleteRows(ctx, {
      projectId, storageNamespace: ownerProject.storageNamespace,
      keys: [...projectR2DeletePrefixes(projectId, ownerProject.storageNamespace)], kind: "project-prefix",
    });

    return statusResult("deleted");
  },
});

export const clearCloudRoomDeletePendingAsOwner = mutation({
  args: { projectId: v.string() },
  returns: v.object({ status: v.union(v.literal("cleared"), v.literal("skipped")) }),
  handler: async (ctx, { projectId }) => {
    const userId = await requireAuthenticatedUserId(ctx);
    const ownerProject = await findOwnedProject(ctx, projectId, userId);

    if (!ownerProject?.deletionPendingAt) {
      return statusResult("skipped");
    }

    await setRoomProjectDeletionPendingAt(ctx, projectId, undefined);

    return statusResult("cleared");
  },
});

export const leaveCloudRoomAccess = mutation({
  args: { projectId: v.string() },
  returns: v.object({ status: v.literal("left") }),
  handler: async (ctx, { projectId }) => {
    const userId = await requireAuthenticatedUserId(ctx);
    const role = await requireProjectRole(ctx, projectId, userId, ["owner", "editor", "viewer"]);

    if (role === "owner") fail("forbidden", "Project owners cannot leave without deleting or transferring the project.");
    await removeProjectMemberAccessAndTransferEntities(ctx, projectId, userId);

    return statusResult("left");
  },
});

export const setName = mutation({
  args: { projectId: v.string(), name: v.string() },
  returns: v.null(),
  handler: async (ctx, { projectId, name }) => {
    const userId = await requireAuthenticatedUserId(ctx);
    await requireProjectRole(ctx, projectId, userId, ["owner"]);
    await editProject(ctx, projectId, () => setProjectNameRow(ctx, projectId, name));

    return null;
  },
});

export const setTimelineSettings = mutation({
  args: {
    projectId: v.string(),
    tempoBpm: v.optional(v.number()),
    timeSignatureNumerator: v.optional(v.number()),
    timeSignatureDenominator: v.optional(v.number()),
    loopEnabled: v.optional(v.boolean()),
    loopStartSec: v.optional(v.number()),
    loopEndSec: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, input) => {
    const userId = await requireAuthenticatedUserId(ctx);
    const project = await findOwnedProject(ctx, input.projectId, userId);

    if (!project) fail("forbidden", "Only project owners can update project settings.");
    await editProject(ctx, input.projectId, () => setProjectTimelineSettingsRow(ctx, input.projectId, input));

    return null;
  },
});
