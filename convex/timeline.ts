import { query, type QueryCtx } from "./_generated/server";
import { v } from "convex/values";
import { listProjectTracksWithMixerChannels } from "./mixerChannels";
import { getProjectMixerSettings } from "./projectMixerSettings";
import { requireProjectAccess } from "./projectAccess";
import { requireAuthenticatedUserId } from "./identity";
import { requireProjectRow } from "./projectRows";
import { effectParamsByInstanceId } from "@daw-browser/shared";
import { currentAutomationRows } from "./automationRowValues";
import { currentEffectRows } from "./effectRowParams";
import { listProjectLocators } from "./locators";
import { listProjectMidiMappings } from "./midiMappings";
import { listProjectTrackFreezes } from "./trackFreezes";

const readFullTimelineView = async (
  ctx: QueryCtx,
  projectId: string,
) => {
  const userId = await requireAuthenticatedUserId(ctx);
  await requireProjectAccess(ctx, projectId, userId);

  const [tracks, mixerSettings, clips, automationEnvelopes, effects, sidechainRoutes, midiMappings, trackFreezes, locators] = await Promise.all([
    listProjectTracksWithMixerChannels(ctx, projectId),
    getProjectMixerSettings(ctx, projectId),
    ctx.db
      .query("clips")
      .withIndex("by_room", q => q.eq("projectId", projectId))
      .collect(),
    ctx.db
      .query("automationEnvelopes")
      .withIndex("by_project", q => q.eq("projectId", projectId))
      .collect(),
    ctx.db
      .query("effects")
      .withIndex("by_room", q => q.eq("projectId", projectId))
      .collect(),
    ctx.db
      .query("sidechainRoutes")
      .withIndex("by_room", q => q.eq("projectId", projectId))
      .collect(),
    listProjectMidiMappings(ctx, projectId),
    listProjectTrackFreezes(ctx, projectId),
    listProjectLocators(ctx, projectId),
  ]);

  const project = await requireProjectRow(ctx, projectId);

  return {
    project: {
      projectId: project.projectId,
      name: project.name,
      revision: project.revision,
      tempoBpm: project.tempoBpm,
      timeSignatureNumerator: project.timeSignatureNumerator,
      timeSignatureDenominator: project.timeSignatureDenominator,
      loopEnabled: project.loopEnabled,
      loopStartSec: project.loopStartSec,
      loopEndSec: project.loopEndSec,
      updatedAt: project.updatedAt,
    },
    tracks,
    clips,
    mixerSettings,
    automationEnvelopes: currentAutomationRows(automationEnvelopes, effectParamsByInstanceId(effects)),
    effects: currentEffectRows(effects),
    sidechainRoutes,
    midiMappings,
    trackFreezes,
    locators,
  };
};

export const fullView = query({
  args: { projectId: v.string() },
  handler: async (ctx, { projectId }) => await readFullTimelineView(ctx, projectId),
});

export const fullViewAuthed = query({
  args: { projectId: v.string() },
  handler: async (ctx, { projectId }) => await readFullTimelineView(ctx, projectId),
});
