import { clipsFingerprint, lockedInputsFingerprint, type LockedInputsFingerprintInput } from "@daw-browser/control-core";
import type { AutomationEnvelope } from "@daw-browser/shared";
import type { Clip, Track } from "@daw-browser/timeline-core/types";
import type { Doc } from "./_generated/dataModel";
import type { DatabaseReader } from "./_generated/server";
import { findSampleRow } from "./sampleRows";
import { clipFreezeKey } from "./trackFreezeGuards";

const collectAssetKeys = (value: unknown, keys: Set<string>) => {
  if (Array.isArray(value)) {
    for (const entry of value) collectAssetKeys(entry, keys);
  } else if (typeof value === "object" && value !== null) {
    for (const [key, entry] of Object.entries(value)) {
      if (key === "assetKey" && typeof entry === "string" && entry) keys.add(entry);
      else collectAssetKeys(entry, keys);
    }
  }
};

const clipOf = (row: Doc<"clips">): Clip => ({
  id: String(row._id), historyRef: row.historyRef, name: row.name ?? "", color: row.color ?? "",
  startSec: row.startSec, duration: row.duration, leftPadSec: row.leftPadSec, bufferOffsetSec: row.bufferOffsetSec,
  sourceAssetKey: row.sourceAssetKey, gain: row.gain, fades: row.fades, audioWarp: row.audioWarp,
  midi: row.midi, midiOffsetBeats: row.midiOffsetBeats,
});

const envelopeOf = (row: Doc<"automationEnvelopes">): AutomationEnvelope => ({
  id: String(row._id), projectId: row.projectId, targetKey: row.targetKey, parameterId: row.parameterId, enabled: row.enabled,
  points: row.points, updatedAt: row.updatedAt,
  target: row.targetKind === "track" && row.trackId
    ? { kind: "track", trackId: String(row.trackId), effectInstanceId: row.effectInstanceId }
    : { kind: "master", effectInstanceId: row.effectInstanceId },
});

/**
 * The two fingerprints of a track, computed from its rows with the same functions the client uses.
 * A Convex project holds no VST3 and a sidechain target cannot be frozen, so neither contributes inputs.
 */
export const readTrackFreezeFingerprints = async (
  ctx: { db: DatabaseReader },
  track: Doc<"tracks">,
  render: LockedInputsFingerprintInput["render"],
) => {
  const [clipRows, effectRows, envelopeRows] = await Promise.all([
    ctx.db.query("clips").withIndex("by_track", (query) => query.eq("trackId", track._id)).collect(),
    ctx.db.query("effects").withIndex("by_track_order", (query) => query.eq("trackId", track._id)).collect(),
    ctx.db.query("automationEnvelopes").withIndex("by_project_track", (query) => query.eq("projectId", track.projectId).eq("trackId", track._id)).collect(),
  ]);

  const instances = effectRows.map((row) => ({ type: row.type, instanceId: row.instanceId, index: row.index, params: row.params, paramsVersion: row.paramsVersion }));
  const assetKeys = new Set<string>();
  collectAssetKeys(instances, assetKeys);

  const sampleAssetHashes = Object.fromEntries(await Promise.all([...assetKeys].sort().map(async (assetKey) => (
    [assetKey, (await findSampleRow(ctx, { projectId: track.projectId, assetKey }))?.contentSha256 ?? ""] as const
  ))));

  const runtimeTrack: Track = { id: String(track._id), name: track.name, volume: 1, clips: [], kind: track.kind === "instrument" ? "instrument" : "audio" };

  return {
    lockedInputsFingerprint: lockedInputsFingerprint({
      track: runtimeTrack, devices: { instances }, automationEnvelopes: envelopeRows.map(envelopeOf),
      sidechainSources: [], sampleAssetHashes, vst3: [], render,
    }),
    clipsFingerprint: clipsFingerprint(clipRows.map(clipOf)),
    clipKeys: new Set(clipRows.map(clipFreezeKey)),
  };
};
