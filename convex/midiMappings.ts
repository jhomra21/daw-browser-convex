import { hashCanonicalJsonSyncV1 } from "@daw-browser/control";
import { MAX_PROJECT_MIDI_MAPPINGS, type ProjectMidiMapping } from "@daw-browser/shared";
import type { Doc } from "./_generated/dataModel";
import type { DatabaseReader, MutationCtx } from "./_generated/server";
import { fail } from "./errors";

const toMapping = (row: Doc<"midiMappings">): ProjectMidiMapping => ({
  id: row.mappingId,
  source: row.source,
  target: row.target,
  outputMin: row.outputMin,
  outputMax: row.outputMax,
});

const mappingDigest = (mapping: ProjectMidiMapping) => hashCanonicalJsonSyncV1(JSON.parse(JSON.stringify(mapping)));

export const listProjectMidiMappings = async (ctx: { db: DatabaseReader }, projectId: string) => {
  const rows = await ctx.db.query("midiMappings").withIndex("by_project", (query) => query.eq("projectId", projectId))
    .take(MAX_PROJECT_MIDI_MAPPINGS + 1);

  if (rows.length > MAX_PROJECT_MIDI_MAPPINGS) fail("limit-exceeded", "Project MIDI mapping limit exceeded.");

  return rows.map(toMapping);
};

const findMappingRow = (ctx: { db: DatabaseReader }, projectId: string, mappingId: string) => (
  ctx.db.query("midiMappings").withIndex("by_project_mapping", (query) => query.eq("projectId", projectId).eq("mappingId", mappingId)).unique()
);

export const setMidiMappingRow = async (ctx: MutationCtx, projectId: string, mapping: ProjectMidiMapping) => {
  const existing = await findMappingRow(ctx, projectId, mapping.id);

  if (existing && mappingDigest(toMapping(existing)) === mappingDigest(mapping)) return { changed: false };

  const fields = { mappingId: mapping.id, source: mapping.source, target: mapping.target, outputMin: mapping.outputMin, outputMax: mapping.outputMax, updatedAt: Date.now() };

  if (existing) await ctx.db.patch(existing._id, fields);
  else await ctx.db.insert("midiMappings", { projectId, ...fields });

  return { changed: true };
};

export const removeMidiMappingRow = async (ctx: MutationCtx, projectId: string, mappingId: string) => {
  const existing = await findMappingRow(ctx, projectId, mappingId);

  if (!existing) return { changed: false };
  await ctx.db.delete(existing._id);

  return { changed: true };
};
