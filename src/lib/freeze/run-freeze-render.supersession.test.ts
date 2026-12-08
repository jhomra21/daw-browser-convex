import "fake-indexeddb/auto"
import { expect, test } from "bun:test"
import { createExportQueue } from "~/lib/export/export-queue"
import { ExportSupersededError } from "~/lib/export/export-superseded-error"
import { createTimelineExportService } from "~/lib/export/timeline-export-service"
import type { FreezeSpool } from "./freeze-output-targets"
import { FreezeRenderError, renderFreezeGroups } from "./run-freeze-render"

const spool: FreezeSpool = {
  create: async () => {
    throw new Error("no file is written when the project changed before the render")
  },
}

const track = {
  id: "track-1",
  name: "Track",
  volume: 1,
  clips: [{ id: "clip-1", name: "clip", color: "#fff", startSec: 0, duration: 1, sourceAssetKey: "asset-1" }],
}

const serviceWhoseProjectChanges = () => {
  let projectId = "project-before"

  return createTimelineExportService({
    queue: createExportQueue(() => "job-1"),
    getProjectGeneration: () => 1,
    getTracks: () => [track],
    getBpm: () => 120,
    getMasterVolume: () => 1,
    getProjectId: () => projectId,
    getUserId: () => "user-1",
    getCloudRenderRows: () => ({ effects: [], automationEnvelopes: [] }),
    getAutomationPatches: () => [],
    getEffectsExportSnapshot: () => ({
      awaitInstrumentReadiness: async () => undefined,
      snapshotEffectsProjection: () => ({ replaceAudioEffectTargets: [], upsertDeviceRows: [] }),
      snapshotSidechainRoutes: () => [],
      flushPending: async () => {
        projectId = "project-after"
      },
    }),
    getSidechainRoutes: () => [],
    loadCapturedClipBuffer: async () => ({ status: "missing" }),
  })
}

test("the export service says a project change supersedes the preparation with its own error", async () => {
  await expect(serviceWhoseProjectChanges().prepareTimelineExport({
    range: { mode: "whole" },
    formats: ["wav"],
    render: { sampleRate: 44_100, numberOfChannels: 2, normalization: { mode: "none" }, tail: { mode: "none" } },
    encoding: { bitrateByFormat: {}, wav: { codec: "pcm-s16", dither: "none" } },
  })).rejects.toBeInstanceOf(ExportSupersededError)
})

test("a freeze whose project changed while it was prepared is canceled, not failed", async () => {
  const failure = await renderFreezeGroups({
    exportService: serviceWhoseProjectChanges(),
    spool,
    track,
    mode: "freeze",
    signal: new AbortController().signal,
    onJob: () => {},
  }).then(() => undefined, (error: Error) => error)

  expect(failure).toBeInstanceOf(FreezeRenderError)
  expect(failure instanceof FreezeRenderError && failure.reason).toBe("canceled")
})
