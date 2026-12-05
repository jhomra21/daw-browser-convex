import type { DatabaseReader } from "./_generated/server";
import { controlLimitsV1 } from "@daw-browser/control";
import { projectControlSnapshotV1, projectControlSnapshotV2 } from "./controlProjection";
import { listProjectTracksWithMixerChannels } from "./mixerChannels";
import { getProjectMixerSettings } from "./projectMixerSettings";
import { requireProjectRow } from "./projectRows";
import { effectParamsByInstanceId } from "@daw-browser/shared";
import { currentAutomationRows } from "./automationRowValues";
import { currentEffectRows } from "./effectRowParams";
import { listProjectLocators } from "./locators";
import { listProjectMidiMappings } from "./midiMappings";
import { frozenTrackFreezeRows, listProjectTrackFreezes } from "./trackFreezes";
import { fail } from "./errors";

type SnapshotContext = { db: DatabaseReader };

const readProjectControlSnapshot = async <Snapshot>(
  ctx: SnapshotContext,
  projectId: string,
  projectSnapshot: (input: Parameters<typeof projectControlSnapshotV1>[0]) => Snapshot,
): Promise<Snapshot> => {
  const [project, tracks, mixerSettings, clips, automationEnvelopes, effects, sidechainRoutes, assets, assetFolders, midiMappings, trackFreezes, locators] = await Promise.all([
    requireProjectRow(ctx, projectId),
    listProjectTracksWithMixerChannels(ctx, projectId),
    getProjectMixerSettings(ctx, projectId),
    ctx.db.query("clips").withIndex("by_room", (query) => query.eq("projectId", projectId)).collect(),
    ctx.db.query("automationEnvelopes").withIndex("by_project", (query) => query.eq("projectId", projectId)).collect(),
    ctx.db.query("effects").withIndex("by_room", (query) => query.eq("projectId", projectId)).collect(),
    ctx.db.query("sidechainRoutes").withIndex("by_room", (query) => query.eq("projectId", projectId)).collect(),
    ctx.db.query("samples").withIndex("by_room", (query) => query.eq("projectId", projectId))
      .filter((query) => query.neq(query.field("sourceKind"), "freeze"))
      .take(controlLimitsV1.maxAssetsPerSnapshot + 1),
    ctx.db.query("assetFolders").withIndex("by_project", (query) => query.eq("projectId", projectId))
      .take(controlLimitsV1.maxAssetFoldersPerSnapshot + 1),
    listProjectMidiMappings(ctx, projectId),
    listProjectTrackFreezes(ctx, projectId),
    listProjectLocators(ctx, projectId),
  ]);

  if (assets.length > controlLimitsV1.maxAssetsPerSnapshot || assetFolders.length > controlLimitsV1.maxAssetFoldersPerSnapshot) {
    fail("limit-exceeded", "Project asset snapshot limit exceeded.");
  }

  return projectSnapshot({
    project,
    tracks,
    clips,
    masterVolume: mixerSettings.masterVolume,
    automationEnvelopes: currentAutomationRows(automationEnvelopes, effectParamsByInstanceId(effects)),
    effects: currentEffectRows(effects),
    sidechainRoutes,
    assets,
    assetFolders,
    midiMappings,
    locators,
    trackFreezes: frozenTrackFreezeRows(trackFreezes),
  });
}

export async function readProjectControlSnapshotV1(ctx: SnapshotContext, projectId: string) {
  return readProjectControlSnapshot(ctx, projectId, projectControlSnapshotV1);
}

export async function readProjectControlSnapshotV2(ctx: SnapshotContext, projectId: string) {
  return readProjectControlSnapshot(ctx, projectId, projectControlSnapshotV2);
}
