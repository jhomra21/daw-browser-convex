import { expect, test } from "bun:test";
import { convexTest } from "convex-test";

import { api } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import schema from "./schema";

const modules = {
  "./_generated/api.ts": () => import("./_generated/api"),
  "./control.ts": () => import("./control"),
  "./projects.ts": () => import("./projects"),
};

const owner = "owner-1";
const projectId = "project-1";

const commit = (actions: unknown[], idempotencyKey: string, approvalToken?: string) => ({
  request: { version: "v1" as const, projectId, idempotencyKey, actions, approvalToken },
});

// Off-grid seconds, as a dragged selection gives, so the drift check has to survive a tempo change without exact round trips.
const range = { startSec: 1.1234567891, endSec: 2.7182818285 };

// A MIDI clip and an unwarped audio clip, each cut by a range delete at 120 BPM, with a whole clip inside the range and
// an automation lane that loses a point. Returns the recovery of that delete.
const rangeDeleteAt120 = async (audioSource: Partial<Doc<"clips">> = {}) => {
  const t = convexTest(schema, modules);
  const user = t.withIdentity({ subject: owner });
  await user.mutation(api.projects.createOwnedRoom, { projectId });

  const ids = await t.run(async (ctx) => {
    const project = await ctx.db.query("projects").withIndex("by_room", (q) => q.eq("projectId", projectId)).unique();

    if (!project) throw new Error("Expected project.");
    await ctx.db.patch(project._id, { tempoBpm: 120 });

    const addTrack = async (kind: "instrument" | "audio", index: number) => {
      const trackId = await ctx.db.insert("tracks", { projectId, name: kind, index, kind });
      await ctx.db.insert("mixerChannels", { projectId, trackId, volume: 0.8, channelRole: "track", sends: [] });
      await ctx.db.insert("ownerships", { projectId, ownerUserId: owner, trackId });

      return trackId;
    };

    const midiTrack = await addTrack("instrument", 0);
    const audioTrack = await addTrack("audio", 1);

    const addClip = async (trackId: typeof midiTrack, name: string, startSec: number, duration: number, midi?: { wave: "sine"; notes: [{ beat: number; length: number; pitch: number }] }) => {
      const clipId = await ctx.db.insert("clips", { projectId, trackId, name, startSec, duration, midi, bufferOffsetSec: 0, midiOffsetBeats: 0, ...(midi ? undefined : audioSource) });
      await ctx.db.insert("ownerships", { projectId, ownerUserId: owner, clipId });

      return String(clipId);
    };

    const notes: [{ beat: number; length: number; pitch: number }] = [{ beat: 0, length: 1, pitch: 60 }];

    const clips = {
      midiSplit: await addClip(midiTrack, "midi-split", 0, 4, { wave: "sine", notes }),
      midiInside: await addClip(midiTrack, "midi-inside", 1.25, 0.5, { wave: "sine", notes }),
      audioSplit: await addClip(audioTrack, "audio-split", 0, 4),
      audioInside: await addClip(audioTrack, "audio-inside", 1.25, 0.5),
    };

    await ctx.db.insert("automationEnvelopes", {
      projectId,
      targetKind: "track",
      trackId: midiTrack,
      targetKey: `track:${midiTrack}:volume`,
      parameterId: "volume",
      enabled: true,
      points: [
        { id: "a", timeSec: 0, value: 0, interpolation: "linear" },
        { id: "b", timeSec: 2, value: 1, interpolation: "linear" },
        { id: "c", timeSec: 4, value: 0, interpolation: "linear" },
      ],
      updatedAt: 1,
    });

    return { clips, tracks: [String(midiTrack), String(audioTrack)] };
  });

  const action = { kind: "timeline.range.delete", tracks: ids.tracks.map((id) => ({ source: "persisted", id })), ...range };
  const approval = await user.mutation(api.control.requestApprovalV1, { request: { version: "v1", projectId, actions: [action] } });
  const deleted = await user.mutation(api.control.commitV1, commit([action], "range-delete", approval.approvalToken));
  const recovery = deleted.recoveries.find((entry) => entry.kind === "timeline.range.delete");

  if (!recovery) throw new Error("Expected range recovery.");

  const changeTempo = async (tempoBpm: number) => {
    await user.mutation(api.control.commitV1, commit([{ kind: "project.settings.set", tempoBpm }], `tempo-${tempoBpm}`));
  };

  const restore = async () => await user.mutation(api.control.commitV1, commit([{ kind: "recovery.restore", recovery: { id: recovery.id } }], "range-restore"));

  return { t, ids, changeTempo, restore };
};

const clipRows = async (t: Awaited<ReturnType<typeof rangeDeleteAt120>>["t"]) => await t.run(async (ctx) => (
  (await ctx.db.query("clips").collect())
    .map((clip) => ({ name: clip.name, startSec: clip.startSec, duration: clip.duration }))
    .sort((a, b) => String(a.name).localeCompare(String(b.name)))
));

const atBeat = (seconds: number) => expect.closeTo(seconds * 120 / 90, 9);

test("range delete undo with no tempo change puts everything back", async () => {
  const { t, restore } = await rangeDeleteAt120();

  await restore();
  expect(await clipRows(t)).toEqual([
    { name: "audio-inside", startSec: 1.25, duration: 0.5 },
    { name: "audio-split", startSec: 0, duration: 4 },
    { name: "midi-inside", startSec: 1.25, duration: 0.5 },
    { name: "midi-split", startSec: 0, duration: 4 },
  ]);
});

test("range delete undo restores a built-in sample clip, which has no project asset row", async () => {
  const { t, restore } = await rangeDeleteAt120({
    sourceAssetKey: "asset:default:default/Kick.wav",
    sourceKind: "url",
    sourceDurationSec: 0.4,
    sourceSampleRate: 48_000,
    sourceChannelCount: 2,
    sampleUrl: "/api/default-sample?key=default%2FKick.wav",
  });

  await restore();
  expect((await clipRows(t)).map((clip) => clip.name)).toEqual(["audio-inside", "audio-split", "midi-inside", "midi-split"]);
});

test("range delete undo after a tempo change restores the clips on the beats they had; unwarped audio keeps its length", async () => {
  const { t, changeTempo, restore } = await rangeDeleteAt120();

  await changeTempo(90);
  await restore();
  expect(await clipRows(t)).toEqual([
    { name: "audio-inside", startSec: atBeat(1.25), duration: 0.5 },
    { name: "audio-split", startSec: 0, duration: 4 },
    { name: "midi-inside", startSec: atBeat(1.25), duration: atBeat(0.5) },
    { name: "midi-split", startSec: 0, duration: atBeat(4) },
  ]);
  expect((await t.run(async (ctx) => await ctx.db.query("automationEnvelopes").unique()))?.points.map((point) => point.timeSec)).toEqual([
    0, atBeat(2), atBeat(4),
  ]);
});

test("range delete undo after a tempo change and a collaborator's edit is still refused as drifted", async () => {
  const { t, ids, changeTempo, restore } = await rangeDeleteAt120();

  await changeTempo(90);
  await t.run(async (ctx) => {
    const id = ctx.db.normalizeId("clips", ids.clips.audioSplit);

    if (!id) throw new Error("Expected clip.");
    await ctx.db.patch(id, { startSec: 0.5 });
  });
  await expect(restore()).rejects.toThrow("Recovery state has drifted.");
  expect((await clipRows(t)).map((clip) => clip.name)).not.toContain("audio-inside");
});
