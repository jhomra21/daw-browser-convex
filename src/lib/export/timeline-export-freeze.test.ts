import "fake-indexeddb/auto"
import { expect, test } from "bun:test"
import { AUDIO_EFFECT_CONTRACTS } from "@daw-browser/shared"
import type { ExportOutcome } from "~/lib/export/export-job-types"
import { createExportQueue } from "~/lib/export/export-queue"
import type { ExportRenderStateSnapshot } from "~/lib/desired-playback-state"
import { createTimelineExportService, type TimelineExportInput } from "~/lib/export/timeline-export-service"
import type { runTimelineExport } from "~/lib/export/run-export-job"
import { deriveFrozenTrackClips } from "~/lib/freeze/apply-track-freezes"
import { makeFreeze, makeMidiClip, makeTrack, RENDERED_BPM } from "~/lib/freeze/freeze-test-fixtures"
import type { RuntimeTrack } from "~/lib/timeline-runtime-types"

const settings: TimelineExportInput = {
  range: { mode: "whole" },
  formats: ["wav"],
  render: { sampleRate: 44_100, numberOfChannels: 2, normalization: { mode: "none" }, tail: { mode: "none" } },
  encoding: { bitrateByFormat: {}, wav: { codec: "pcm-s16", dither: "none" } },
}

const outputTargets = {
  async createMixdownTarget(): Promise<never> { throw new Error("unexpected output target") },
  async createStemTarget(): Promise<never> { throw new Error("unexpected stem target") },
}

const sentinel = (): ExportRenderStateSnapshot => ({
  fx: { masterFxInstances: [], masterVolume: 1, trackFx: {} },
  automationEnvelopes: [],
})

// The request the export service hands the renderer for these tracks, and the render state the effects panel hydrated.
const exportRequest = async (tracks: RuntimeTrack[], hydrated: ExportRenderStateSnapshot) => {
  let request: Parameters<typeof runTimelineExport>[0] | undefined
  const queue = createExportQueue(() => "job-freeze-once")
  const utility = AUDIO_EFFECT_CONTRACTS.utility.createDefaultParams()

  const service = createTimelineExportService({
    queue,
    getProjectGeneration: () => 1,
    getTracks: () => tracks,
    getBpm: () => RENDERED_BPM,
    getMasterVolume: () => 1,
    getProjectId: () => "cloud-project",
    getUserId: () => "user-1",
    getCloudRenderRows: () => ({ effects: [], automationEnvelopes: [] }),
    getAutomationPatches: () => [],
    getEffectsExportSnapshot: () => ({
      awaitInstrumentReadiness: async () => undefined,
      snapshotEffectsProjection: () => ({
        replaceAudioEffectTargets: [{ targetId: "t1", rows: [{ targetId: "t1", effect: "utility", instanceId: "u1", index: 0, params: utility }] }],
        upsertDeviceRows: [],
      }),
      snapshotSidechainRoutes: () => [],
      hydrateInstrumentBuffers: () => hydrated,
      flushPending: async () => {},
    }),
    getSidechainRoutes: () => [],
    loadCapturedClipBuffer: async () => ({ status: "missing" }),
    runTimelineExport: async (input): Promise<ExportOutcome> => {
      request = input

      return { type: "success", outputs: [] }
    },
  })

  await (await service.submitTimelineExport(settings, outputTargets)).completion
  queue.dispose()

  if (!request) throw new Error("The export never reached the renderer.")

  return request
}

const withoutFreeze = ({ freeze: _freeze, ...track }: RuntimeTrack) => track

const frozenTrack = (): RuntimeTrack => ({ ...makeTrack("t1", [makeMidiClip("c1", 2, 4)]), freeze: makeFreeze() })

test("a frozen track is substituted once in the export: its clips are the derived clips and its devices are gone", async () => {
  const hydrated = {
    ...sentinel(),
    fx: { ...sentinel().fx, trackFx: { t1: { instances: [], masterVolume: 1 } } },
  }

  const request = await exportRequest([frozenTrack()], hydrated)
  const [track] = request.getTracks()
  const expected = deriveFrozenTrackClips(frozenTrack(), makeFreeze(), RENDERED_BPM)

  // A second substitution would find no window for the derived clips and leave the track empty.
  expect(expected.map((clip) => clip.id)).toEqual(["c1", "c1:freeze-tail"])
  expect(track?.clips).toEqual(expected)
  expect(track?.kind).toBe("audio")
  expect(request.renderStateSnapshot?.fx.trackFx).toEqual({})
})

test("exporting a frozen project equals exporting the project of its derived clips", async () => {
  const frozen = await exportRequest([frozenTrack()], sentinel())

  const derived = await exportRequest([
    { ...makeTrack("t1", deriveFrozenTrackClips(frozenTrack(), makeFreeze(), RENDERED_BPM)), kind: "audio" },
  ], sentinel())

  expect(frozen.getTracks().map(withoutFreeze)).toEqual(derived.getTracks().map(withoutFreeze))
  expect(frozen.renderStateSnapshot?.automationEnvelopes).toEqual(derived.renderStateSnapshot?.automationEnvelopes)
})

test("an export with no frozen track keeps the hydrated render state object", async () => {
  const hydrated = sentinel()
  const request = await exportRequest([makeTrack("t1", [makeMidiClip("c1", 2, 4)])], hydrated)

  expect(request.renderStateSnapshot).toBe(hydrated)
  expect(request.getTracks()[0]?.clips.map((clip) => clip.id)).toEqual(["c1"])
})
