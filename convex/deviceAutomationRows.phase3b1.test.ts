import { expect, test } from "bun:test";
import { convexTest } from "convex-test";
import { AUDIO_EFFECT_CONTRACTS, createDefaultArpeggiatorParams } from "@daw-browser/shared";

import { api } from "./_generated/api";
import {
  removeAudioEffectRow as writeRemoveAudioEffectRow,
  reorderAudioEffectRows as writeReorderAudioEffectRows,
  setArpeggiatorRow as writeArpeggiatorRow,
  setTrackInstrumentRow as writeTrackInstrumentRow,
  upsertTrackEffectRow as writeTrackEffectRow,
} from "./effects";
import { withProjectEdit } from "./projectRows";
import {
  deleteAutomationEnvelopeRow,
  setAutomationEnvelopeRow,
} from "./automation";
import schema from "./schema";

const modules = {
  "./_generated/api.ts": () => import("./_generated/api"),
  "./automation.ts": () => import("./automation"),
  "./effects.ts": () => import("./effects"),
  "./projects.ts": () => import("./projects"),
};

const owner = "phase-3b1-owner";
const newTest = () => convexTest(schema, modules);

type TestConvex = ReturnType<typeof newTest>;

const upsertTrackEffectRow = async (ctx: Parameters<typeof withProjectEdit>[0], input: Parameters<typeof writeTrackEffectRow>[2]) =>
  await withProjectEdit(ctx, input.projectId, (edit) => writeTrackEffectRow(ctx, edit, input));

const removeAudioEffectRow = async (ctx: Parameters<typeof withProjectEdit>[0], input: Parameters<typeof writeRemoveAudioEffectRow>[2]) =>
  await withProjectEdit(ctx, input.projectId, (edit) => writeRemoveAudioEffectRow(ctx, edit, input));

const reorderAudioEffectRows = async (ctx: Parameters<typeof withProjectEdit>[0], input: Parameters<typeof writeReorderAudioEffectRows>[2]) =>
  await withProjectEdit(ctx, input.projectId, (edit) => writeReorderAudioEffectRows(ctx, edit, input));

const setTrackInstrumentRow = async (ctx: Parameters<typeof withProjectEdit>[0], input: Parameters<typeof writeTrackInstrumentRow>[2]) =>
  await withProjectEdit(ctx, input.projectId, (edit) => writeTrackInstrumentRow(ctx, edit, input));

const setArpeggiatorRow = async (ctx: Parameters<typeof withProjectEdit>[0], input: Parameters<typeof writeArpeggiatorRow>[2]) =>
  await withProjectEdit(ctx, input.projectId, (edit) => writeArpeggiatorRow(ctx, edit, input));

const createProject = async (t: TestConvex, projectId: string) => {
  await t.withIdentity({ subject: owner }).mutation(api.projects.createOwnedRoom, { projectId });
};

const seedTrack = async (t: TestConvex, projectId: string) => await t.run(async (ctx) => {
  const trackId = await ctx.db.insert("tracks", {
    projectId,
    name: "Device row track",
    index: 0,
  });

  await ctx.db.insert("ownerships", {
    projectId,
    ownerUserId: owner,
    trackId,
  });

  return trackId;
});

const projectRevision = async (t: TestConvex, projectId: string) => await t.run(async (ctx) => (
  await ctx.db.query("projects").withIndex("by_room", (q) => q.eq("projectId", projectId)).unique()
)?.revision);

test("device row mutations stamp rows and advance the project once per edit", async () => {
  const t = newTest();
  const projectId = "phase-3b1-device-project";
  await createProject(t, projectId);
  const trackId = await seedTrack(t, projectId);
  const utilityParams = AUDIO_EFFECT_CONTRACTS.utility.createDefaultParams();
  const gateParams = AUDIO_EFFECT_CONTRACTS.gate.createDefaultParams();

  const arpeggiatorParams: Parameters<typeof writeArpeggiatorRow>[2]["params"] = {
    ...createDefaultArpeggiatorParams(),
    enabled: true,
    pattern: "up",
    rate: "1/16",
    steps: 3,
    gate: 1,
    hold: false,
  };

  const utility = await t.run(async (ctx) => await upsertTrackEffectRow(ctx, {
    projectId,
    trackId,
    type: "utility",
    instanceId: "utility-1",
    params: utilityParams,
  }));

  expect(utility).toMatchObject({ changed: true, status: "created" });

  if (utility.status === "invalid") throw new Error("Expected a written row.");

  const gate = await t.run(async (ctx) => await upsertTrackEffectRow(ctx, {
    projectId,
    trackId,
    type: "gate",
    instanceId: "gate-1",
    params: gateParams,
  }));

  expect(gate).toMatchObject({ changed: true, status: "created" });

  expect(await t.run(async (ctx) => await reorderAudioEffectRows(ctx, {
    projectId,
    targetType: "track",
    trackId,
    order: [{ id: "gate-1", kind: "gate" }, { id: "utility-1", kind: "utility" }],
  }))).toEqual({ changed: true, status: "applied", revision: 3 });

  expect(await t.run(async (ctx) => await setTrackInstrumentRow(ctx, {
    projectId,
    trackId,
    instrument: {
      kind: "synth",
      instanceId: "synth-1",
      params: { gain: 0.6 },
    },
  }))).toMatchObject({ changed: true, status: "created" });

  expect(await t.run(async (ctx) => await setArpeggiatorRow(ctx, {
    projectId,
    trackId,
    params: arpeggiatorParams,
  }))).toMatchObject({ changed: true, status: "created" });

  await t.run(async (ctx) => {
    await setAutomationEnvelopeRow(ctx, {
      projectId,
      targetKind: "track",
      trackId,
      effectInstanceId: "utility-1",
      parameterId: "utility.gainDb",
      enabled: true,
      points: [{ id: "utility-point", timeSec: 0, value: 3, interpolation: "linear" }],
    });
    await ctx.db.insert("sidechainRoutes", {
      projectId,
      sourceTrackId: trackId,
      targetTrackId: trackId,
      effectInstanceId: "utility-1",
    });
  });

  expect(await t.run(async (ctx) => await removeAudioEffectRow(ctx, {
    projectId,
    targetType: "track",
    trackId,
    effect: "utility",
    instanceId: "utility-1",
  }))).toMatchObject({ changed: true, status: "deleted", effectId: utility.effectId });
  expect(await projectRevision(t, projectId)).toBe(6);
  expect(await t.run(async (ctx) => {
    const rows = await ctx.db.query("effects").withIndex("by_track", (q) => q.eq("trackId", trackId)).collect();
    const arpeggiator = rows.find((row) => row.type === "arpeggiator");
    const gateRow = rows.find((row) => row.instanceId === "gate-1");

    const automation = await ctx.db.query("automationEnvelopes")
      .withIndex("by_project", (q) => q.eq("projectId", projectId))
      .collect();

    const sidechains = await ctx.db.query("sidechainRoutes")
      .withIndex("by_target", (q) => q.eq("targetTrackId", trackId))
      .collect();

    return {
      arpeggiatorParams: arpeggiator?.params,
      gateIndex: gateRow?.index,
      automationCount: automation.length,
      sidechainCount: sidechains.length,
    };
  })).toEqual({
    arpeggiatorParams,
    gateIndex: 0,
    automationCount: 0,
    sidechainCount: 0,
  });

  await t.withIdentity({ subject: owner }).mutation(api.effects.serverSetProcessorParams, {
    projectId,
    trackId,
    effect: "gate",
    instanceId: "gate-1",
    params: {
      ...gateParams,
      state: { ...gateParams.state, thresholdDb: -20 },
    },
  });
  expect(await projectRevision(t, projectId)).toBe(7);
});

test("retimes queued automation points from their basis tempo", async () => {
  const t = newTest();
  const projectId = "phase-3b1-tempo-basis";
  await createProject(t, projectId);
  const trackId = await seedTrack(t, projectId);

  await t.run(async (ctx) => {
    const project = await ctx.db.query("projects").withIndex("by_room", (q) => q.eq("projectId", projectId)).unique();

    if (!project) throw new Error("Expected project.");
    await ctx.db.patch(project._id, { tempoBpm: 90 });
  });

  await t.withIdentity({ subject: owner }).mutation(api.automation.serverSetEnvelope, {
    projectId,
    targetKind: "track",
    trackId: String(trackId),
    parameterId: "volume",
    enabled: true,
    points: [{ id: "point-1", timeSec: 4, value: 0.5, interpolation: "linear" }],
    updatedAt: 1,
    basisTempoBpm: 120,
  });

  const envelope = await t.run(async (ctx) => await ctx.db
    .query("automationEnvelopes")
    .withIndex("by_project_target_key", (q) => q.eq("projectId", projectId))
    .unique());

  expect(envelope?.points).toEqual([{ id: "point-1", timeSec: 4 * 120 / 90, value: 0.5, interpolation: "linear" }]);
});

test("device setters consolidate canonical, legacy, and duplicate device rows", async () => {
  const t = newTest();
  const projectId = "phase-3b1-device-duplicates";
  await createProject(t, projectId);
  const trackId = await seedTrack(t, projectId);
  await t.run(async (ctx) => {
    await ctx.db.insert("effects", {
      projectId,
      targetType: "track",
      trackId,
      index: 0,
      type: "instrument",
      instanceId: "canonical-instrument",
      params: { kind: "synth", instanceId: "canonical-instrument", params: {} },
      createdAt: 1,
    });
    await ctx.db.insert("effects", {
      projectId,
      targetType: "track",
      trackId,
      index: 1,
      type: "synth",
      instanceId: "legacy-instrument",
      params: {},
      createdAt: 1,
    });

    for (const index of [2, 3]) {
      await ctx.db.insert("effects", {
        projectId,
        targetType: "track",
        trackId,
        index,
        type: "arpeggiator",
        params: { enabled: true, pattern: "up", rate: "1/8", octaves: 1, gate: 0.8, hold: false },
        createdAt: 1,
      });
    }
  });

  const instrument = await t.run(async (ctx) => await setTrackInstrumentRow(ctx, {
    projectId,
    trackId,
    instrument: { kind: "synth", instanceId: "canonical-instrument", params: {} },
  }));

  const arpeggiator = await t.run(async (ctx) => await setArpeggiatorRow(ctx, {
    projectId,
    trackId,
    params: { enabled: true, pattern: "up", rate: "1/8", octaves: 1, gate: 0.8, hold: false },
  }));

  expect(instrument).toMatchObject({ changed: true, effectId: expect.anything() });
  expect(arpeggiator).toMatchObject({ changed: true, effectId: expect.anything() });
  expect(await t.run(async (ctx) => (await ctx.db.query("effects")
    .withIndex("by_track", (q) => q.eq("trackId", trackId))
    .collect()).map((row) => ({ type: row.type, index: row.index }))))
    .toEqual([
      { type: "instrument", index: 0 },
      { type: "arpeggiator", index: 1 },
    ]);
});

test("automation row helpers stay revision-free while owning mutations version writes", async () => {
  const t = newTest();
  const projectId = "phase-3b1-automation-project";
  await createProject(t, projectId);
  const trackId = await seedTrack(t, projectId);
  const gateParams = AUDIO_EFFECT_CONTRACTS.gate.createDefaultParams();

  await t.run(async (ctx) => await upsertTrackEffectRow(ctx, {
    projectId,
    trackId,
    type: "gate",
    instanceId: "gate-1",
    params: gateParams,
  }));

  const input = {
    projectId,
    targetKind: "track" satisfies "track",
    trackId,
    effectInstanceId: "gate-1",
    parameterId: "gate.thresholdDb",
    enabled: true,
    points: [{ id: "point-1", timeSec: 0, value: -30, interpolation: "linear" satisfies "linear" }],
  } satisfies Parameters<typeof setAutomationEnvelopeRow>[1];

  const created = await t.run(async (ctx) => await setAutomationEnvelopeRow(ctx, input));
  expect(created).toMatchObject({ changed: true, status: "created" });
  expect(created.envelopeId).toBeDefined();
  expect(await projectRevision(t, projectId)).toBe(1);

  const noop = await t.run(async (ctx) => await setAutomationEnvelopeRow(ctx, input));
  expect(noop).toEqual({ changed: false, status: "noop", envelopeId: created.envelopeId });
  expect(await projectRevision(t, projectId)).toBe(1);

  await t.withIdentity({ subject: owner }).mutation(api.automation.serverSetEnvelope, {
    ...input,
    trackId: String(trackId),
    points: [{ id: "point-1", timeSec: 0, value: -20, interpolation: "linear" }],
    updatedAt: 1,
  });
  expect(await projectRevision(t, projectId)).toBe(2);

  expect(await t.run(async (ctx) => await deleteAutomationEnvelopeRow(ctx, {
    projectId,
    targetKind: "track",
    trackId,
    effectInstanceId: "gate-1",
    parameterId: "gate.thresholdDb",
  }))).toEqual({ changed: true, status: "deleted", envelopeId: created.envelopeId });
  expect(await projectRevision(t, projectId)).toBe(2);
});

const effectRevisions = async (t: TestConvex, trackId: Parameters<typeof upsertTrackEffectRow>[1]["trackId"]) => {
  const rows = await t.run(async (ctx) => (
    await ctx.db.query("effects").withIndex("by_track", (q) => q.eq("trackId", trackId)).collect()
  ));

  return rows
    .map((row) => [row.instanceId ?? row.type, row.revision] as const)
    .sort((left, right) => left[0].localeCompare(right[0]));
};

test("a project edit stamps all effect rows and advances the project once", async () => {
  const t = newTest();
  const projectId = "phase-3b1-stamp-project";
  await createProject(t, projectId);
  const trackId = await seedTrack(t, projectId);

  const [utility, gate] = await t.run(async (ctx) => await withProjectEdit(ctx, projectId, async (edit) => [
    await writeTrackEffectRow(ctx, edit, {
      projectId, trackId, type: "utility", instanceId: "utility-1", params: AUDIO_EFFECT_CONTRACTS.utility.createDefaultParams(),
    }),
    await writeTrackEffectRow(ctx, edit, {
      projectId, trackId, type: "gate", instanceId: "gate-1", params: AUDIO_EFFECT_CONTRACTS.gate.createDefaultParams(),
    }),
  ]));

  expect(utility).toMatchObject({ changed: true, status: "created", revision: 1 });
  expect(gate).toMatchObject({ changed: true, status: "created", revision: 1 });
  expect(await projectRevision(t, projectId)).toBe(1);
  expect(await effectRevisions(t, trackId)).toEqual([["gate-1", 1], ["utility-1", 1]]);

  await t.run(async (ctx) => {
    const project = await ctx.db.query("projects").withIndex("by_room", (q) => q.eq("projectId", projectId)).unique();

    if (project) await ctx.db.patch(project._id, { revision: 5 });
  });
  expect(await t.run(async (ctx) => await upsertTrackEffectRow(ctx, {
    projectId, trackId, type: "utility", instanceId: "utility-1", params: AUDIO_EFFECT_CONTRACTS.utility.createDefaultParams(),
  }))).toMatchObject({ changed: false, status: "noop", revision: 1 });
  expect(await effectRevisions(t, trackId)).toEqual([["gate-1", 1], ["utility-1", 1]]);

  expect(await t.run(async (ctx) => await reorderAudioEffectRows(ctx, {
    projectId, targetType: "track", trackId,
    order: [{ id: "gate-1", kind: "gate" }, { id: "utility-1", kind: "utility" }],
  }))).toEqual({ changed: true, status: "applied", revision: 6 });
  expect(await effectRevisions(t, trackId)).toEqual([["gate-1", 6], ["utility-1", 6]]);
  expect(await projectRevision(t, projectId)).toBe(6);
});

test("a caller cannot supply the stamp a helper writes", async () => {
  const t = newTest();
  const projectId = "phase-3b1-writer-derives";
  await createProject(t, projectId);
  const trackId = await seedTrack(t, projectId);

  const input = {
    projectId, trackId, type: "utility" as const, instanceId: "utility-1",
    params: AUDIO_EFFECT_CONTRACTS.utility.createDefaultParams(), revision: 99,
  };

  const result = await t.run(async (ctx) => await upsertTrackEffectRow(ctx, input));
  expect(result).toMatchObject({ status: "created", revision: 1 });
  expect(await effectRevisions(t, trackId)).toEqual([["utility-1", 1]]);
});

test("an invalid instrument is typed invalid and writes nothing", async () => {
  const t = newTest();
  const projectId = "phase-3b1-invalid-typed";
  await createProject(t, projectId);
  const trackId = await seedTrack(t, projectId);
  // No instance identity: the row cannot be normalized into an instrument.
  const instrument = { kind: "synth" as const, params: {} };
  const result = await t.run(async (ctx) => await setTrackInstrumentRow(ctx, { projectId, trackId, instrument }));
  expect(result).toEqual({ changed: false, status: "invalid" });
  expect(await effectRevisions(t, trackId)).toEqual([]);
});

test("consolidating duplicate devices stamps the surviving row", async () => {
  const t = newTest();
  const projectId = "phase-3b1-consolidate-stamp";
  await createProject(t, projectId);
  const trackId = await seedTrack(t, projectId);
  const arp = { enabled: true, pattern: "up" as const, rate: "1/8" as const, octaves: 1, gate: 0.8, hold: false };
  await t.run(async (ctx) => {
    for (const index of [0, 1]) {
      await ctx.db.insert("effects", { projectId, targetType: "track", trackId, index, type: "arpeggiator", params: arp, createdAt: 1 });
    }
  });
  const result = await t.run(async (ctx) => await setArpeggiatorRow(ctx, { projectId, trackId, params: arp }));
  expect(result).toMatchObject({ changed: true, status: "updated", revision: 1 });
  expect(await effectRevisions(t, trackId)).toEqual([["arpeggiator", 1]]);
});
