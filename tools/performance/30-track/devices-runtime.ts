import "./deterministic-ids"
import { createLocalProject, deleteLocalProject } from "../../../src/lib/local-project-db"
import { createLocalAsset } from "../../../src/lib/local-assets"
import { exportDawProjectArchive, importDawProjectArchive } from "../../../src/lib/project-archive"
import { createThirtyAudioTracks, createWavFile } from "./audio-fixture"
import {
  assertDevicesSnapshot,
  devicesEffectPlan,
  devicesInstrumentPlan,
  devicesArchiveName,
  devicesFixtureVersion,
  devicesMidiClipDurationSec,
  devicesMidiNoteCount,
  devicesProjectName,
} from "./devices-spec"
import { thirtyTrackSampleRate, thirtyTrackSourceDurationSec } from "./spec"
import { createTierTwoControlClient } from "./tier-two"
import type { ControlPreviewRequestV1 } from "@daw-browser/control"

const uploadUrl = new URLSearchParams(location.search).get("upload")

if (!uploadUrl) throw new Error("Fixture generator upload URL is missing.")

const setStage = (stage: string) => {
  Object.defineProperty(globalThis, "__thirtyTrackFixtureStage", { configurable: true, value: stage })
}

const createRequest = (projectId: string, expectedRevision: number, audioTrackIds: readonly string[]): ControlPreviewRequestV1 => ({
  version: "v1",
  projectId,
  expectedRevision,
  actions: [
    ...devicesInstrumentPlan.flatMap((plan, index) => {
      const trackRef = { source: "client" as const, clientRef: `devices-track-${plan.instrumentKind}` }

      return [
        { kind: "track.create" as const, clientRef: trackRef.clientRef, name: plan.name, index: audioTrackIds.length + index, trackKind: "instrument" as const },
        {
          kind: "clip.midi.create" as const,
          clientRef: `devices-clip-${plan.instrumentKind}`,
          track: trackRef,
          name: `${plan.name} Clip`,
          startSec: 0,
          duration: devicesMidiClipDurationSec,
          wave: "sawtooth" as const,
          notes: Array.from({ length: devicesMidiNoteCount }, (_, beat) => ({
            id: `devices-note-${plan.instrumentKind}-${String(beat).padStart(2, "0")}`,
            beat,
            length: 0.75,
            pitch: plan.pitches[beat % plan.pitches.length] ?? 60,
            velocity: 0.5,
          })),
        },
        { kind: "instrument.set" as const, target: { kind: "track" as const, track: trackRef }, instrumentKind: plan.instrumentKind },
      ]
    }),
    ...devicesEffectPlan.flatMap((plan) => plan.trackIndexes.map((trackIndex) => ({
      kind: "effect.upsert" as const,
      clientRef: `devices-${plan.effectKind}-${trackIndex}`,
      target: { kind: "track" as const, track: { source: "persisted" as const, id: audioTrackIds[trackIndex] ?? "" } },
      effectKind: plan.effectKind,
    }))),
  ],
})

const run = async () => {
  setStage("create-project")
  const project = await createLocalProject(devicesProjectName)

  try {
    setStage("create-wav")
    const source = await createWavFile()
    setStage("create-asset")

    const asset = await createLocalAsset({
      projectId: project.id,
      file: source,
      metadata: { sourceKind: "recording", durationSec: thirtyTrackSourceDurationSec, sampleRate: thirtyTrackSampleRate, channelCount: 2 },
    })

    setStage("bootstrap-audio-tracks")
    const audio = await createThirtyAudioTracks(project.id, asset.id)
    const control = createTierTwoControlClient(project.id)
    setStage("snapshot-before-devices")
    const before = await control.snapshotV2()

    const audioTrackIds = [...audio.tracks].sort((left, right) => left.index - right.index).map((track) => track.id)
    const request = createRequest(project.id, before.project.revision, audioTrackIds)
    setStage("preview-devices")
    const preview = await control.previewV1(request)

    if (!preview.applied) throw new Error("Devices control preview did not apply any changes.")
    const approvalToken = preview.approval?.required ? (await control.requestApprovalV1(request)).approvalToken : undefined
    setStage("commit-devices")
    const commit = await control.commitV1({ ...request, idempotencyKey: `fixture-${devicesFixtureVersion}`, approvalToken })

    if (!commit.applied) throw new Error("Devices control commit did not apply any changes.")
    const persisted = await control.snapshotV2()
    assertDevicesSnapshot(persisted)

    setStage("export")
    const archive = await exportDawProjectArchive(project.id)
    setStage("verify-import")
    const restoredProjectId = await importDawProjectArchive(new File([archive], devicesArchiveName, { type: "application/vnd.dawproject" }))

    try {
      assertDevicesSnapshot(await createTierTwoControlClient(restoredProjectId).snapshotV2())
    } finally {
      await deleteLocalProject(restoredProjectId)
    }

    setStage("upload")
    const response = await fetch(uploadUrl, { method: "POST", headers: { "content-type": "application/vnd.dawproject" }, body: archive })

    if (!response.ok) throw new Error(`Fixture archive upload failed with HTTP ${response.status}.`)
    Object.defineProperty(globalThis, "__thirtyTrackFixtureResult", {
      configurable: true,
      value: { tracks: persisted.tracks.length, clips: persisted.clips.length, processors: persisted.processors.length },
    })
  } finally {
    await deleteLocalProject(project.id).catch(() => undefined)
  }
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters
void run().catch((error: unknown) => {
  Object.defineProperty(globalThis, "__thirtyTrackFixtureResult", {
    configurable: true,
    value: { error: error instanceof Error ? error.message : String(error) },
  })
})
