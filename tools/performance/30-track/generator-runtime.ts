import { createLocalProject, deleteLocalProject } from "../../../src/lib/local-project-db"
import { createLocalAsset } from "../../../src/lib/local-assets"
import { exportDawProjectArchive, importDawProjectArchive } from "../../../src/lib/project-archive"
import { localControlCapabilitiesV2 } from "@daw-browser/control"
import { createThirtyAudioTracks, createWavFile } from "./audio-fixture"
import {
  thirtyTrackProjectName,
  thirtyTrackSampleRate,
  thirtyTrackSemanticManifest,
  thirtyTrackSourceDurationSec,
  thirtyTrackTotalClipCount,
  thirtyTrackTotalTrackCount,
} from "./spec"
import {
  assertThirtyTrackSnapshot,
  createTierTwoControlClient,
  createTierTwoControlRequest,
  tierTwoRequiredActionKinds,
} from "./tier-two"

const uploadUrl = new URLSearchParams(location.search).get("upload")

if (!uploadUrl) throw new Error("Fixture generator upload URL is missing.")

const setStage = (stage: string) => {
  Object.defineProperty(globalThis, "__thirtyTrackFixtureStage", {
    configurable: true,
    value: stage,
  })
}

const run = async () => {
  setStage("create-project")
  const project = await createLocalProject(thirtyTrackProjectName)

  try {
    setStage("create-wav")
    const source = await createWavFile()
    setStage("create-asset")

    const asset = await createLocalAsset({
      projectId: project.id,
      file: source,
      metadata: {
        sourceKind: "recording",
        durationSec: thirtyTrackSourceDurationSec,
        sampleRate: thirtyTrackSampleRate,
        channelCount: 2,
      },
    })

    setStage("bootstrap-audio-tracks")
    await createThirtyAudioTracks(project.id, asset.id)

    const control = createTierTwoControlClient(project.id)
    setStage("capabilities")

    for (const action of tierTwoRequiredActionKinds) {
      if (!localControlCapabilitiesV2.actionKinds.includes(action)) throw new Error(`Tier 2 fixture requires unsupported action ${action}.`)
    }

    setStage("snapshot-before-tier2")
    const beforeTierTwo = await control.snapshotV2()
    const request = createTierTwoControlRequest(project.id, beforeTierTwo.project.revision)
    setStage("preview-tier2")
    const preview = await control.previewV1(request)

    if (!preview.applied) throw new Error("Tier 2 control preview did not apply any changes.")

    const approvalToken = preview.approval?.required
      ? (await control.requestApprovalV1(request)).approvalToken
      : undefined

    setStage("commit-tier2")

    const commit = await control.commitV1({
      ...request,
      idempotencyKey: "fixture-30-track-v2-tier2",
      approvalToken,
    })

    if (!commit.applied) throw new Error("Tier 2 control commit did not apply any changes.")
    setStage("snapshot-after-tier2")
    const persisted = await control.snapshotV2()

    if (persisted.tracks.length !== thirtyTrackTotalTrackCount || persisted.clips.length !== thirtyTrackTotalClipCount) {
      throw new Error("Generated project does not contain exactly 31 tracks and 31 clips.")
    }

    assertThirtyTrackSnapshot(persisted)
    const semanticManifest = thirtyTrackSemanticManifest
    setStage("export")
    const archive = await exportDawProjectArchive(project.id)
    setStage("verify-import")

    const restoredProjectId = await importDawProjectArchive(new File(
      [archive],
      `${thirtyTrackSemanticManifest.fixtureVersion}.dawproject`,
      { type: "application/vnd.dawproject" },
    ))

    try {
      const restoredControl = createTierTwoControlClient(restoredProjectId)
      assertThirtyTrackSnapshot(await restoredControl.snapshotV2())
    } finally {
      await deleteLocalProject(restoredProjectId)
    }

    setStage("upload")

    const response = await fetch(uploadUrl, {
      method: "POST",
      headers: { "content-type": "application/vnd.dawproject" },
      body: archive,
    })

    if (!response.ok) throw new Error(`Fixture archive upload failed with HTTP ${response.status}.`)
    Object.defineProperty(globalThis, "__thirtyTrackFixtureResult", {
      configurable: true,
      value: {
        semanticManifest,
        projectId: project.id,
        assetId: asset.id,
        tracks: persisted.tracks.length,
        clips: persisted.clips.length,
      },
    })
  } finally {
    if (project.id) await deleteLocalProject(project.id).catch(() => undefined)
  }
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters
void run().catch((error: unknown) => {
  Object.defineProperty(globalThis, "__thirtyTrackFixtureResult", {
    configurable: true,
    value: { error: error instanceof Error ? error.message : String(error) },
  })
})
