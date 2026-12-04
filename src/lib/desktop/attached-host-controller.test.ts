import "fake-indexeddb/auto"
import { afterEach, expect, test } from "bun:test"
import { AudioEngine } from "@daw-browser/audio-engine/audio-engine"
import {
  controlApprovalResultSchemaV1,
  projectSnapshotSchemaV1,
} from "@daw-browser/control"
import { desktopDiagnosticsSchemaV1, desktopDiagnosticsSchemaV2, desktopJsonValueSchema, parseDesktopResult, type DesktopOperationMapV1 } from "@daw-browser/desktop-protocol"
import { resetRecordingDiagnostics, updateRecordingDiagnostics } from "~/lib/recording/recording-diagnostics"
import { setLocalExternalProcessor } from "~/lib/external-plugins"
import { registerPendingLocalProjectWriteFlusher } from "~/lib/local-project-pending-writes"
import { subscribeToLocalProjectChanges } from "~/lib/local-project-changes"
import {
  installHermeticWindow,
  resetHermeticBrowserEnvironment,
} from "~/lib/test/hermetic-browser-environment"

import { createExportQueue } from "~/lib/export/export-queue"
import { withLocalProjectAssetLock } from "~/lib/local-project-asset-lock"
import { createLocalProject, deleteLocalProject, getLocalProject } from "~/lib/local-project-db"
import { createLocalControlService } from "~/lib/local-control/local-control-service"
import {
  createAttachedHostController,
  registerAttachedHostController,
} from "~/lib/desktop/attached-host-controller"
import { serializeNativeDiagnostics } from "~/lib/desktop/native-diagnostics-serialization"
import { createNativeVstStateCapture } from "~/lib/desktop/native-vst-state-capture"
import type { NativeVstParameterQueueResult } from "~/lib/desktop/native-vst-parameter-queue"
import { createImportJobQueue, type ImportJobQueue } from "~/lib/desktop/import-job-queue"
import type {
  PreparedTimelineExport,
  TimelineExportJobStatus,
  TimelineExportService,
} from "~/lib/export/timeline-export-service"
import type { ExportOutcome } from "~/lib/export/export-job-types"

const token = "0".repeat(64)

const exportInput = {
  mode: "mixdown",
  format: "wav",
  destination: { kind: "capability-file", token, basename: "output.wav" },
  range: { mode: "whole" },
  render: {
    sampleRate: 44_100,
    channels: 2,
    normalization: { mode: "none" },
    tail: { mode: "none" },
  },
  encoding: { wav: { codec: "pcm-s16", dither: "none" } },
  canceled: false,
}

const prepared: PreparedTimelineExport = {
  kind: "timeline",
  name: "Timeline mixdown",
  snapshot: {
    settings: {
      range: { mode: "whole" },
      formats: ["wav"],
      render: {
        sampleRate: 44_100,
        numberOfChannels: 2,
        normalization: { mode: "none" },
        tail: { mode: "none" },
      },
      encoding: {
        bitrateByFormat: {},
        wav: { codec: "pcm-s16", dither: "none" },
      },
    },
    tracks: [{
      id: "track-1",
      name: "Track",
      volume: 1,
      clips: [{
        id: "clip-1",
        name: "Clip",
        color: "#fff",
        startSec: 0,
        duration: 1,
        midi: { wave: "sine", notes: [] },
      }],
    }],
    projectGeneration: 1,
    bpm: 120,
    masterVolume: 1,
    projectId: "project-1",
    userId: "user-1",
    sidechainRoutes: [],
    renderStateSnapshot: {
      fx: { trackFx: {}, masterFxInstances: [], masterVolume: 1 },
      automationEnvelopes: [],
    },
    snapshotClips: new Map(),
  },
}

const installBridge = (terminalJobs: string[]) => {
  bridgeCleanups.add(installHermeticWindow({
      dawDesktop: {
        setRequestHandler: () => undefined,
        onPrepareToClose: () => undefined,
        readChunk: async (_requestId: string, _token: string, _offset: number, _length: number) => new Uint8Array(),
        beginWrite: async () => ({ writerId: "writer-1" }),
        writeChunk: async (_requestId: string, _writerId: string, offset: number, chunk: Uint8Array) => ({
          nextOffset: offset + chunk.byteLength,
        }),
        commit: async () => ({ basename: "output.wav", byteLength: 1, mime: "audio/wav" }),
        abort: async () => undefined,
        exportTerminal: (jobId: string) => {
          terminalJobs.push(jobId)
        },
        pluginCatalog: {
          read: async () => ({ ok: true, catalog: { version: 3, directories: [], entries: [], diagnostics: [], scannedAtMs: null } }),
          chooseDirectory: async () => ({ ok: true, canceled: true }),
          removeDirectory: async () => ({ ok: true, catalog: { version: 3, directories: [], entries: [], diagnostics: [], scannedAtMs: null } }),
          scan: async () => ({ ok: true, catalog: { version: 3, directories: [], entries: [], diagnostics: [], scannedAtMs: null } }),
          preflightInsertion: async () => ({ ok: false, code: "host-unavailable", message: "unavailable" }),
        },
      },
    }))
}

const controlActor = "local:00000000-0000-4000-8000-000000000000"

const createController = (
  projectId: () => string,
  getMountedLocalProject?: typeof getLocalProject,
  mountedProjectGeneration: () => number = () => 0,
  enqueueNativeVstParameter?: (event: { instanceId: string; id: number; value: number }) => Promise<NativeVstParameterQueueResult>,
  reconcileMountedLocalTimeline?: (guard: {
    projectId: string;
    mountedProjectGeneration: number;
    signal: AbortSignal;
  }) => Promise<void>,
  importQueue?: ImportJobQueue,
  audioEngine = new AudioEngine(),
  hasReflectableOverlays?: () => boolean,
  overrides: Partial<Parameters<typeof createAttachedHostController>[0]> = {},
) => {
  const queue = createExportQueue()

  return {
    controller: createAttachedHostController({
      hasReflectableOverlays,
      projectId,
      mountedProjectGeneration,
      isPlaying: () => false,
      isStopped: () => true,
      playheadSec: () => 0,
      tracks: () => [],
      audioEngine,
      requestPlay: async () => undefined,
      pause: async () => undefined,
      stop: async () => undefined,
      finishRecording: async () => undefined,
      exportQueue: queue,
      importQueue,
      exportService: {
        enqueueTimelineExport: async () => ({ type: "error", message: "unused", outputs: [] }),
        enqueueStemExport: async () => ({ type: "error", message: "unused", outputs: [] }),
        submitTimelineExport: async () => {
          throw new Error("unused")
        },
        submitStemExport: async () => {
          throw new Error("unused")
        },
        prepareTimelineExport: async () => {
          throw new Error("unused")
        },
        prepareStemExport: async () => {
          throw new Error("unused")
        },
        submitPreparedTimelineExport: () => {
          throw new Error("unused")
        },
        submitPreparedStemExport: () => {
          throw new Error("unused")
        },
        cancel: () => undefined,
        status: () => undefined,
      },
      importFiles: async () => ({ outcomes: [] }),
      setPlayhead: () => undefined,
      enqueueNativeVstParameter,
      reconcileMountedLocalTimeline,
      getMountedLocalProject,
      ...overrides,
    }),
    dispose: () => queue.dispose(),
  }
}

const requestControl = (
  controller: ReturnType<typeof createController>["controller"],
  operation: ControlOperation,
  input: DesktopOperationMapV1[ControlOperation]["input"],
  signal = new AbortController().signal,
  actorSubject?: string,
) => controller.request({
  id: crypto.randomUUID(),
  operation,
  input,
  signal,
  trustedActorSubject: actorSubject,
})

const registrations = new Set<() => void>()
const bridgeCleanups = new Set<() => void>()

const registerController = (controller: ReturnType<typeof createController>["controller"]) => {
  const unregister = registerAttachedHostController(controller)

  const cleanup = () => {
    unregister()
    registrations.delete(cleanup)
  }

  registrations.add(cleanup)

  return cleanup
}

afterEach(async () => {
  for (const cleanup of registrations) cleanup()

  for (const cleanup of bridgeCleanups) cleanup()
  bridgeCleanups.clear()
  await resetHermeticBrowserEnvironment()
})

type ControlOperation =
  | "control.capabilities"
  | "control.snapshot"
  | "control.preview"
  | "control.commit"
  | "control.requestApproval"
  | "control.history"
  | "control.recoveries"

test("accepted exports outlive the initiating request and remain queryable and cancelable", async () => {
  const terminalJobs: string[] = []
  installBridge(terminalJobs)
  let nextJob = 0
  let submissions = 0
  const jobs = new Map<string, TimelineExportJobStatus>()
  const completions = new Map<string, (outcome: ExportOutcome) => void>()

  const submit = () => {
    submissions += 1
    const id = `job-${++nextJob}`

    const completion = new Promise<ExportOutcome>((resolve) => {
      completions.set(id, resolve)
    })

    jobs.set(id, { id, status: "queued" })

    return { id, completion }
  }

  const service: TimelineExportService = {
    enqueueTimelineExport: async () => ({ type: "error", message: "unused", outputs: [] }),
    enqueueStemExport: async () => ({ type: "error", message: "unused", outputs: [] }),
    submitTimelineExport: async () => submit(),
    submitStemExport: async () => submit(),
    prepareTimelineExport: async () => prepared,
    prepareStemExport: async () => {
      throw new Error("unused")
    },
    submitPreparedTimelineExport: () => submit(),
    submitPreparedStemExport: () => submit(),
    cancel: (jobId) => {
      jobs.set(jobId, { id: jobId, status: "canceled", outcome: { type: "canceled", outputs: [] } })
      completions.get(jobId)?.({ type: "canceled", outputs: [] })
    },
    status: (jobId) => jobId ? jobs.get(jobId) : [...jobs.values()].at(-1),
  }

  const queue = createExportQueue()

  const controller = createAttachedHostController({
    projectId: () => "project-1",
    mountedProjectGeneration: () => 0,
    isPlaying: () => false,
    isStopped: () => true,
    playheadSec: () => 0,
    tracks: () => prepared.snapshot.tracks,
    audioEngine: new AudioEngine(),
    requestPlay: async () => undefined,
    pause: async () => undefined,
    stop: async () => undefined,
    finishRecording: async () => undefined,
    exportService: service,
    exportQueue: queue,
    importFiles: async () => ({ outcomes: [] }),
    setPlayhead: () => undefined,
  })

  const unregister = registerController(controller)

  const firstInitiator = new AbortController()

  const firstPreflight = await controller.request({
    id: "request-1",
    operation: "host.export.run",
    input: { ...exportInput, preflightOnly: true },
    signal: firstInitiator.signal,
  })

  expect(firstPreflight.error).toBeUndefined()

  const firstAccepted = await controller.request({
    id: "request-1",
    operation: "host.export.run",
    input: exportInput,
    signal: firstInitiator.signal,
  })

  expect(firstAccepted.result).toEqual({ jobId: "job-1", status: "queued" })
  firstInitiator.abort()
  expect((await controller.request({
    id: "status-1",
    operation: "host.export.status",
    input: {},
    signal: new AbortController().signal,
  })).result).toEqual({ status: "queued", job: { id: "job-1" } })

  jobs.set("job-1", {
    id: "job-1",
    status: "failed",
    outcome: {
      type: "error",
      message: "Native offline rendering failed. Native stderr: /Users/juan/secret-plugin.log",
      failureOwner: "native",
      outputs: [],
    },
  })
  completions.get("job-1")?.({
    type: "error",
    message: "Native offline rendering failed. Native stderr: /Users/juan/secret-plugin.log",
    failureOwner: "native",
    outputs: [],
  })
  await Promise.resolve()
  expect((await controller.request({
    id: "status-2",
    operation: "host.export.status",
    input: {},
    signal: new AbortController().signal,
  })).result).toEqual({
    status: "failed",
    job: {
      id: "job-1",
      outputs: [],
      errorOwner: "native",
      error: "Native offline rendering failed.",
    },
  })
  expect(terminalJobs).toEqual(["job-1"])

  const secondInitiator = new AbortController()
  await controller.request({
    id: "request-2",
    operation: "host.export.run",
    input: { ...exportInput, preflightOnly: true },
    signal: secondInitiator.signal,
  })

  const secondAccepted = await controller.request({
    id: "request-2",
    operation: "host.export.run",
    input: exportInput,
    signal: secondInitiator.signal,
  })

  expect(secondAccepted.result).toEqual({ jobId: "job-2", status: "queued" })
  secondInitiator.abort()
  expect((await controller.request({
    id: "cancel-2",
    operation: "host.export.cancel",
    input: { jobId: "job-2" },
    signal: new AbortController().signal,
  })).result).toEqual({
    status: "canceled",
    job: { id: "job-2", outputs: [] },
  })
  expect(submissions).toBe(2)

  unregister()
  queue.dispose()
})

test("returns the authoritative stopped transport state after stop settles", async () => {
  installBridge([])
  let playing = true
  let playhead = 12
  const queue = createExportQueue()

  const controller = createAttachedHostController({
    projectId: () => "project-1",
    mountedProjectGeneration: () => 0,
    isPlaying: () => playing,
    isStopped: () => !playing,
    playheadSec: () => playhead,
    tracks: () => [],
    audioEngine: new AudioEngine(),
    requestPlay: async () => undefined,
    pause: async () => undefined,
    stop: async () => {
      playing = false
      playhead = 0
    },
    finishRecording: async () => undefined,
    exportService: {
      enqueueTimelineExport: async () => ({ type: "error", message: "unused", outputs: [] }),
      enqueueStemExport: async () => ({ type: "error", message: "unused", outputs: [] }),
      submitTimelineExport: async () => { throw new Error("unused") },
      submitStemExport: async () => { throw new Error("unused") },
      prepareTimelineExport: async () => { throw new Error("unused") },
      prepareStemExport: async () => { throw new Error("unused") },
      submitPreparedTimelineExport: () => { throw new Error("unused") },
      submitPreparedStemExport: () => { throw new Error("unused") },
      cancel: () => undefined,
      status: () => undefined,
    },
    exportQueue: queue,
    importFiles: async () => ({ outcomes: [] }),
    setPlayhead: () => undefined,
  })

  const unregister = registerController(controller)

  const stop = await controller.request({
    id: "stop-1",
    operation: "transport.stop",
    input: {},
    signal: new AbortController().signal,
  })

  expect(stop.result).toEqual({ state: "stopped", playheadSec: 0 })
  expect((await controller.request({
    id: "status-1",
    operation: "transport.status",
    input: {},
    signal: new AbortController().signal,
  })).result).toEqual({ state: "stopped", playheadSec: 0 })
  unregister()
  queue.dispose()
})

test("reports stopped at a nonzero insert marker and paused only after a Pause", async () => {
  installBridge([])
  let playing = false
  let stopped = true
  const queue = createExportQueue()

  const controller = createAttachedHostController({
    projectId: () => "project-1",
    mountedProjectGeneration: () => 0,
    isPlaying: () => playing,
    isStopped: () => stopped,
    playheadSec: () => 12,
    tracks: () => [],
    audioEngine: new AudioEngine(),
    requestPlay: async () => undefined,
    pause: async () => undefined,
    stop: async () => undefined,
    finishRecording: async () => undefined,
    exportService: {
      enqueueTimelineExport: async () => ({ type: "error", message: "unused", outputs: [] }),
      enqueueStemExport: async () => ({ type: "error", message: "unused", outputs: [] }),
      submitTimelineExport: async () => { throw new Error("unused") },
      submitStemExport: async () => { throw new Error("unused") },
      prepareTimelineExport: async () => { throw new Error("unused") },
      prepareStemExport: async () => { throw new Error("unused") },
      submitPreparedTimelineExport: () => { throw new Error("unused") },
      submitPreparedStemExport: () => { throw new Error("unused") },
      cancel: () => undefined,
      status: () => undefined,
    },
    exportQueue: queue,
    importFiles: async () => ({ outcomes: [] }),
    setPlayhead: () => undefined,
  })

  const unregister = registerController(controller)
  const readStatus = async () => (await controller.request({ id: "status", operation: "transport.status", input: {}, signal: new AbortController().signal })).result

  expect(await readStatus()).toEqual({ state: "stopped", playheadSec: 12 })
  stopped = false
  expect(await readStatus()).toEqual({ state: "paused", playheadSec: 12 })
  playing = true
  expect(await readStatus()).toEqual({ state: "playing", playheadSec: 12 })
  unregister()
  queue.dispose()
})

test("imports desktop capabilities lazily in bounded ranges", async () => {
  const reads: Array<{ offset: number; length: number }> = []
  let importedFile: File | undefined
  const bytes = new Uint8Array(2 * 1024 * 1024 + 1)
  bridgeCleanups.add(installHermeticWindow({
    dawDesktop: {
      setRequestHandler: () => undefined,
      onPrepareToClose: () => undefined,
      readChunk: async (_requestId: string, _token: string, offset: number, length: number) => {
        reads.push({ offset, length })

        return bytes.slice(offset, offset + length)
      },
      beginWrite: async () => ({ writerId: "writer-1" }),
      writeChunk: async (_requestId: string, _writerId: string, offset: number, chunk: Uint8Array) => ({ nextOffset: offset + chunk.byteLength }),
      commit: async () => ({ basename: "output.wav", byteLength: 1, mime: "audio/wav" }),
      abort: async () => undefined,
      exportTerminal: () => undefined,
    },
  }))
  const queue = createExportQueue()

  const controller = createAttachedHostController({
    projectId: () => "project-1",
    mountedProjectGeneration: () => 0,
    isPlaying: () => false,
    isStopped: () => true,
    playheadSec: () => 0,
    tracks: () => [],
    audioEngine: new AudioEngine(),
    requestPlay: async () => undefined,
    pause: async () => undefined,
    stop: async () => undefined,
    finishRecording: async () => undefined,
    exportService: {
      enqueueTimelineExport: async () => ({ type: "error", message: "unused", outputs: [] }),
      enqueueStemExport: async () => ({ type: "error", message: "unused", outputs: [] }),
      submitTimelineExport: async () => { throw new Error("unused") },
      submitStemExport: async () => { throw new Error("unused") },
      prepareTimelineExport: async () => { throw new Error("unused") },
      prepareStemExport: async () => { throw new Error("unused") },
      submitPreparedTimelineExport: () => { throw new Error("unused") },
      submitPreparedStemExport: () => { throw new Error("unused") },
      cancel: () => undefined,
      status: () => undefined,
    },
    exportQueue: queue,
    importFiles: async (files) => {
      importedFile = files[0]
      expect(importedFile?.size).toBe(bytes.byteLength)
      expect(importedFile?.name).toBe("large.wav")
      expect(importedFile?.type).toBe("audio/wav")
      expect(reads).toEqual([])
      const reader = importedFile?.stream().getReader()

      if (!reader) throw new Error("Expected a capability-backed file.")
      const first = await reader.read()
      expect(first.value?.byteLength).toBe(1024 * 1024)
      expect(reads).toEqual([{ offset: 0, length: 1024 * 1024 }])
      await reader.cancel()

      return { outcomes: [{ fileName: "large.wav", status: "created", assetId: "asset-1", clipId: "clip-1" }] }
    },
    setPlayhead: () => undefined,
  })

  const unregister = registerController(controller)

  const result = await controller.request({
    id: "lazy-import",
    operation: "host.import.audio",
    input: {
      canceled: false,
      files: [{ token: "0".repeat(64), basename: "large.wav", byteLength: bytes.byteLength, mime: "audio/wav" }],
    },
    signal: new AbortController().signal,
  })

  expect(result.result).toMatchObject({ status: "queued", count: 0 })
  await Promise.resolve()
  await Promise.resolve()
  expect(importedFile).toBeDefined()
  expect(reads.every((read) => read.length <= 1024 * 1024)).toBe(true)
  unregister()
  queue.dispose()
})

test("does not start a queued import after its project binding changes", async () => {
  installBridge([])
  let projectId = "project-a"
  let projectGeneration = 1
  let nextImportId = 0
  const importQueue = createImportJobQueue(() => `import-${++nextImportId}`)
  const releaseFirst = Promise.withResolvers<void>()
  let importCalls = 0
  const queue = createExportQueue()

  const controller = createAttachedHostController({
    projectId: () => projectId,
    mountedProjectGeneration: () => projectGeneration,
    isPlaying: () => false,
    isStopped: () => true,
    playheadSec: () => 0,
    tracks: () => [],
    audioEngine: new AudioEngine(),
    requestPlay: async () => undefined,
    pause: async () => undefined,
    stop: async () => undefined,
    finishRecording: async () => undefined,
    exportService: {
      enqueueTimelineExport: async () => ({ type: "error", message: "unused", outputs: [] }),
      enqueueStemExport: async () => ({ type: "error", message: "unused", outputs: [] }),
      submitTimelineExport: async () => { throw new Error("unused") },
      submitStemExport: async () => { throw new Error("unused") },
      prepareTimelineExport: async () => { throw new Error("unused") },
      prepareStemExport: async () => { throw new Error("unused") },
      submitPreparedTimelineExport: () => { throw new Error("unused") },
      submitPreparedStemExport: () => { throw new Error("unused") },
      cancel: () => undefined,
      status: () => undefined,
    },
    exportQueue: queue,
    importQueue,
    importFiles: async (_files, signal) => {
      importCalls += 1
      await releaseFirst.promise
      signal?.throwIfAborted()

      return { outcomes: [] }
    },
    setPlayhead: () => undefined,
  })

  const unregister = registerController(controller)

  const first = await controller.request({
    id: "stale-first",
    operation: "host.import.audio",
    input: { canceled: false, files: [{ token, basename: "first.wav", byteLength: 1, mime: "audio/wav" }] },
    signal: new AbortController().signal,
  })

  const second = await controller.request({
    id: "stale-second",
    operation: "host.import.audio",
    input: { canceled: false, files: [{ token, basename: "second.wav", byteLength: 1, mime: "audio/wav" }] },
    signal: new AbortController().signal,
  })

  await Promise.resolve()
  expect(first.result).toMatchObject({ status: "queued" })
  expect(second.result).toMatchObject({ status: "queued" })
  projectId = "project-b"
  projectGeneration = 2
  releaseFirst.resolve()
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()

  expect(importCalls).toBe(1)
  expect(importQueue.status("import-1")?.status).toBe("canceled")
  expect(importQueue.status("import-2")?.status).toBe("canceled")
  unregister()
  controller.dispose()
  queue.dispose()
})

test("reports bounded import failure details without exposing source paths", async () => {
  installBridge([])
  const importQueue = createImportJobQueue(() => "failed-import")

  const submitted = importQueue.submit("samples", async () => ({
    outcomes: [{
      fileName: "/Users/Jane Doe/Private Audio/failure.wav",
      status: "failed",
      message: "Decoder failed at /Users/Jane Doe/Private Audio/failure.wav",
    }, {
      fileName: "C:\\Users\\Jane Doe\\Private Audio\\second.wav",
      status: "local-save-failed",
      message: "Could not save C:\\Users\\Jane Doe\\Private Audio\\second.wav",
    }, {
      fileName: "punctuation.wav",
      status: "failed",
      message: [
        "/Jane Doe/spaced.wav",
        "/O'Connor/apostrophe.wav",
        "/Jane, Doe/comma.wav",
        "/Jane (Studio)/parentheses.wav",
        "/Jane; Doe/semicolon.wav",
        "C:\\Jane Doe\\drive.wav",
        "C:/Jane Doe/drive-forward.wav",
        "\\\\server\\share\\unc.wav",
        "file:///Jane Doe/file-url.wav",
        "~/Jane Doe/home.wav",
        "/Users/x/a.wav.",
        "/Users/x/O'Brien (final), v2.wav",
        "and/or",
      ].join("\n"),
    }],
  }))

  await submitted.completion
  const { controller, dispose } = createController(() => "project-1", undefined, () => 0, undefined, undefined, importQueue)
  const unregister = registerController(controller)

  const response = await controller.request({
    id: "failed-import-status",
    operation: "host.import.status",
    input: {},
    signal: new AbortController().signal,
  })

  expect(response.result).toMatchObject({
    status: "failed",
    job: { id: "failed-import" },
  })
  const error = JSON.stringify(response.result)

  for (const directoryFragment of [
    "Jane Doe",
    "O'Connor",
    "Jane, Doe",
    "Jane (Studio)",
    "Jane; Doe",
    "Private Audio",
    "server",
    "share",
    "Users",
  ]) {
    expect(error).not.toContain(directoryFragment)
  }

  expect(error).toContain("failure.wav")
  expect(error).toContain("second.wav")
  expect(error).toContain("drive.wav")
  expect(error).toContain("drive-forward.wav")
  expect(error).toContain("unc.wav")
  expect(error).toContain("file-url.wav")
  expect(error).toContain("home.wav")
  expect(error).toContain("a.wav.")
  expect(error).toContain("O'Brien (final), v2.wav")
  expect(error).toContain("and/or")
  expect(error.length).toBeLessThanOrEqual(512)
  unregister()
  controller.dispose()
  dispose()
})

test("includes skipped import reasons in bounded host status", async () => {
  installBridge([])
  const importQueue = createImportJobQueue(() => "skipped-import")

  const submitted = importQueue.submit("unsupported-target.wav", async () => ({
    outcomes: [{
      fileName: "unsupported-target.wav",
      status: "skipped",
      message: "The requested track cannot receive audio clips.",
    }],
  }))

  await submitted.completion
  const { controller, dispose } = createController(() => "project-1", undefined, () => 0, undefined, undefined, importQueue)
  const unregister = registerController(controller)

  const response = await controller.request({
    id: "skipped-import-status",
    operation: "host.import.status",
    input: {},
    signal: new AbortController().signal,
  })

  expect(response.result).toMatchObject({
    status: "failed",
    job: { error: "1 files failed or skipped: unsupported-target.wav (The requested track cannot receive audio clips.)" },
  })
  unregister()
  controller.dispose()
  dispose()
})

test("sanitizes import errors when the job has no summary", async () => {
  installBridge([])

  const importQueue: ImportJobQueue = {
    submit: () => ({ id: "unused", completion: Promise.resolve({ outcomes: [] }) }),
    cancel: () => undefined,
    cancelAll: () => undefined,
    status: () => ({
      id: "failed-import-without-summary",
      name: "samples",
      status: "failed",
      error: "Failed /Users/x/a.wav",
    }),
    dispose: () => undefined,
  }

  const { controller, dispose } = createController(() => "project-1", undefined, () => 0, undefined, undefined, importQueue)
  const unregister = registerController(controller)

  const response = await controller.request({
    id: "failed-import-without-summary-status",
    operation: "host.import.status",
    input: {},
    signal: new AbortController().signal,
  })

  expect(JSON.stringify(response.result)).toContain("Failed [path]/a.wav")
  expect(JSON.stringify(response.result)).not.toContain("/Users/x")
  unregister()
  controller.dispose()
  dispose()
})

test("cancels active import file work during project transition", async () => {
  installBridge([])
  let projectId = "project-a"
  let projectGeneration = 1
  const importQueue = createImportJobQueue(() => "active-import")
  const release = Promise.withResolvers<void>()
  let observedAbort = false
  const queue = createExportQueue()

  const controller = createAttachedHostController({
    projectId: () => projectId,
    mountedProjectGeneration: () => projectGeneration,
    isPlaying: () => false,
    isStopped: () => true,
    playheadSec: () => 0,
    tracks: () => [],
    audioEngine: new AudioEngine(),
    requestPlay: async () => undefined,
    pause: async () => undefined,
    stop: async () => undefined,
    finishRecording: async () => undefined,
    exportService: {
      enqueueTimelineExport: async () => ({ type: "error", message: "unused", outputs: [] }),
      enqueueStemExport: async () => ({ type: "error", message: "unused", outputs: [] }),
      submitTimelineExport: async () => { throw new Error("unused") },
      submitStemExport: async () => { throw new Error("unused") },
      prepareTimelineExport: async () => { throw new Error("unused") },
      prepareStemExport: async () => { throw new Error("unused") },
      submitPreparedTimelineExport: () => { throw new Error("unused") },
      submitPreparedStemExport: () => { throw new Error("unused") },
      cancel: () => undefined,
      status: () => undefined,
    },
    exportQueue: queue,
    importQueue,
    importFiles: async (_files, signal) => {
      await release.promise
      observedAbort = signal?.aborted ?? false
      signal?.throwIfAborted()

      return { outcomes: [{ fileName: "audio.wav", status: "created", assetId: "asset", clipId: "clip" }] }
    },
    setPlayhead: () => undefined,
  })

  const unregister = registerController(controller)

  const response = await controller.request({
    id: "active-import",
    operation: "host.import.audio",
    input: { canceled: false, files: [{ token, basename: "active.wav", byteLength: 1, mime: "audio/wav" }] },
    signal: new AbortController().signal,
  })

  await Promise.resolve()
  projectId = "project-b"
  projectGeneration = 2
  importQueue.cancelAll()
  release.resolve()
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()

  expect(response.result).toMatchObject({ status: "queued", jobId: "active-import" })
  expect(observedAbort).toBe(true)
  expect(importQueue.status("active-import")?.status).toBe("canceled")
  unregister()
  controller.dispose()
  queue.dispose()
})

test("attaches control only to an existing mounted local project", async () => {
  installBridge([])
  const project = await createLocalProject(`Attached control ${crypto.randomUUID()}`)
  let mountedProjectId = project.id
  const { controller, dispose } = createController(() => mountedProjectId)
  const unregister = registerController(controller)

  const capabilities = await requestControl(controller, "control.capabilities", {}, undefined, controlActor)
  expect(capabilities.result).toMatchObject({ executionTarget: "local-project" })
  const snapshot = await requestControl(controller, "control.snapshot", { projectId: project.id }, undefined, controlActor)
  expect(snapshot.result).toMatchObject({ project: { id: project.id } })

  for (const invalidMount of ["cloud-project", `project:${crypto.randomUUID()}`, ""]) {
    mountedProjectId = invalidMount
    const response = await requestControl(controller, "control.capabilities", {}, undefined, controlActor)
    expect(response.error).toEqual({
      version: "v1",
      code: "unavailable",
      message: "A mounted local project is required.",
    })
  }

  mountedProjectId = project.id
  await deleteLocalProject(project.id)
  expect((await requestControl(controller, "control.capabilities", {}, undefined, controlActor)).error).toEqual({
    version: "v1",
    code: "unavailable",
    message: "A mounted local project is required.",
  })
  mountedProjectId = ""
  expect((await requestControl(controller, "control.snapshot", { projectId: project.id }, undefined, controlActor)).error).toEqual({
    version: "v1",
    code: "unavailable",
    message: "A mounted local project is required.",
  })

  unregister()
  dispose()
})

test("rejects an unmounted local project without dispatching to it", async () => {
  installBridge([])
  const mounted = await createLocalProject(`Mounted ${crypto.randomUUID()}`)
  const other = await createLocalProject(`Other ${crypto.randomUUID()}`)
  const { controller, dispose } = createController(() => mounted.id)
  const unregister = registerController(controller)

  expect((await requestControl(controller, "control.snapshot", { projectId: other.id }, undefined, controlActor)).error).toEqual({
    version: "v1",
    code: "invalid-request",
    message: "The requested project is not mounted.",
  })

  const otherHistory = await createLocalControlService({ actor: { subject: controlActor } })
    .history({ projectId: other.id, limit: 10 })

  expect(otherHistory.entries).toEqual([])

  unregister()
  dispose()
})

test("runs the complete local control flow with the trusted actor", async () => {
  installBridge([])
  const project = await createLocalProject(`Control flow ${crypto.randomUUID()}`)
  const { controller, dispose } = createController(() => project.id)
  const unregister = registerController(controller)

  const initial = await requestControl(controller, "control.snapshot", { projectId: project.id }, undefined, controlActor)
  const snapshot = projectSnapshotSchemaV1.parse(initial.result)
  const track = snapshot.tracks[0]

  if (!track) throw new Error("Expected control snapshot track.")

  const destructive = {
    version: "v1" as const,
    projectId: project.id,
    actions: [{ kind: "track.delete" as const, track: { source: "persisted" as const, id: track.id } }],
  }

  expect((await requestControl(controller, "control.preview", {
    version: "v1",
    projectId: project.id,
    actions: [{ kind: "project.rename", name: "Preview only" }],
  }, undefined, controlActor)).result).toMatchObject({ applied: true })
  const approval = await requestControl(controller, "control.requestApproval", destructive, undefined, controlActor)
  const approvalResult = controlApprovalResultSchemaV1.parse(approval.result)
  expect((await requestControl(controller, "control.commit", {
    ...destructive,
    idempotencyKey: "attached-destructive-commit",
    approvalToken: approvalResult.approvalToken,
  }, undefined, controlActor)).result).toMatchObject({ applied: true })
  const history = await requestControl(controller, "control.history", { projectId: project.id, limit: 10 }, undefined, controlActor)
  expect(history.result).toMatchObject({ entries: [expect.objectContaining({ actorSubject: controlActor })] })
  const recoveries = await requestControl(controller, "control.recoveries", { projectId: project.id, limit: 10 }, undefined, controlActor)
  expect(recoveries.result).toMatchObject({ entries: [expect.objectContaining({ kind: "track.delete" })] })

  unregister()
  dispose()
})

test("reconciles persisted overlays before commit and adopts the applied non-replay result", async () => {
  installBridge([])
  const project = await createLocalProject(`Reconcile external commit ${crypto.randomUUID()}`)
  const service = createLocalControlService({ actor: { subject: controlActor } })
  const reconciliations: Array<{ projectId: string; mountedProjectGeneration: number; name: string | undefined }> = []

  const { controller, dispose } = createController(
    () => project.id,
    undefined,
    () => 7,
    undefined,
    async (guard) => {
      const snapshot = await service.snapshot({ projectId: guard.projectId })
      reconciliations.push({
        projectId: guard.projectId,
        mountedProjectGeneration: guard.mountedProjectGeneration,
        name: snapshot.tracks[0]?.name,
      })
    },
    undefined,
    undefined,
    () => true,
  )

  const unregister = registerController(controller)

  const input = {
    version: "v1" as const,
    projectId: project.id,
    idempotencyKey: "reconcile-track-rename",
    actions: [{ kind: "track.rename" as const, track: { source: "persisted" as const, id: (await service.snapshot({ projectId: project.id })).tracks[0]?.id ?? "" }, name: "Drums Acceptance" }],
  }

  expect((await requestControl(controller, "control.preview", {
    version: "v1",
    projectId: project.id,
    actions: input.actions,
  }, undefined, controlActor)).result).toMatchObject({ applied: true })
  expect(reconciliations).toEqual([])
  expect((await requestControl(controller, "control.snapshot", {
    projectId: project.id,
  }, undefined, controlActor)).result).toBeDefined()
  expect(reconciliations).toEqual([])

  expect((await requestControl(controller, "control.commit", input, undefined, controlActor)).result).toMatchObject({
    applied: true,
    idempotencyReplay: false,
  })
  expect(reconciliations).toEqual([{
    projectId: project.id,
    mountedProjectGeneration: 7,
    name: "Track 1",
  }, {
    projectId: project.id,
    mountedProjectGeneration: 7,
    name: "Drums Acceptance",
  }])
  expect((await requestControl(controller, "control.commit", input, undefined, controlActor)).result).toMatchObject({
    applied: true,
    idempotencyReplay: true,
  })
  expect(reconciliations).toHaveLength(3)

  expect((await requestControl(controller, "control.commit", {
    ...input,
    idempotencyKey: "reconcile-track-rename-failed",
    expectedRevision: 0,
  }, undefined, controlActor)).error).toMatchObject({ code: "revision-conflict" })
  expect(reconciliations).toHaveLength(4)

  unregister()
  dispose()
})

test("a commit reloads the mounted timeline before it only while reflected overlays are pending", async () => {
  installBridge([])
  const project = await createLocalProject(`Overlay gated reload ${crypto.randomUUID()}`)
  const initial = await createLocalControlService({ actor: { subject: controlActor } }).snapshot({ projectId: project.id })
  const track = initial.tracks[0]

  if (!track) throw new Error("Expected initial track.")
  let overlays = false
  let reconciliations = 0

  const { controller, dispose } = createController(
    () => project.id,
    undefined,
    () => 1,
    undefined,
    async () => { reconciliations += 1 },
    undefined,
    undefined,
    () => overlays,
  )

  const unregister = registerController(controller)

  const rename = (name: string) => requestControl(controller, "control.commit", {
    version: "v1",
    projectId: project.id,
    idempotencyKey: `overlay-gated-${name.replaceAll(" ", "-")}`,
    actions: [{ kind: "track.rename", track: { source: "persisted", id: track.id }, name }],
  }, undefined, controlActor)

  expect((await rename("No overlays")).result).toMatchObject({ applied: true })
  expect(reconciliations).toBe(1)
  overlays = true
  expect((await rename("With overlays")).result).toMatchObject({ applied: true })
  expect(reconciliations).toBe(3)

  unregister()
  dispose()
})

test("a pending user write is durable before a commit that skips the pre-commit reload", async () => {
  installBridge([])
  const project = await createLocalProject(`Flush before commit ${crypto.randomUUID()}`)
  const initial = await createLocalControlService({ actor: { subject: controlActor } }).snapshot({ projectId: project.id })
  const track = initial.tracks[0]

  if (!track) throw new Error("Expected initial track.")
  const order: string[] = []
  const unregisterFlusher = registerPendingLocalProjectWriteFlusher("midi", project.id, async () => { order.push("flush") })
  const unsubscribe = subscribeToLocalProjectChanges(project.id, () => { order.push("commit") })
  const { controller, dispose } = createController(() => project.id, undefined, () => 1, undefined, async () => undefined, undefined, undefined, () => false)
  const unregister = registerController(controller)

  const result = await requestControl(controller, "control.commit", {
    version: "v1",
    projectId: project.id,
    idempotencyKey: "flush-before-commit",
    actions: [{ kind: "track.rename", track: { source: "persisted", id: track.id }, name: "Flushed first" }],
  }, undefined, controlActor)

  expect(result.result).toMatchObject({ applied: true })
  expect(order.indexOf("flush")).toBeGreaterThanOrEqual(0)
  expect(order.indexOf("flush")).toBeLessThan(order.indexOf("commit"))

  unsubscribe()
  unregisterFlusher()
  unregister()
  dispose()
})

test("surfaces mounted timeline reconciliation failures after an applied commit", async () => {
  installBridge([])
  const project = await createLocalProject(`Failed reconciliation ${crypto.randomUUID()}`)
  const initial = await createLocalControlService({ actor: { subject: controlActor } }).snapshot({ projectId: project.id })
  const track = initial.tracks[0]

  if (!track) throw new Error("Expected initial track.")
  let reconciliations = 0

  const { controller, dispose } = createController(
    () => project.id,
    undefined,
    () => 1,
    undefined,
    async () => {
      if (++reconciliations === 1) throw new Error("Injected timeline reconciliation failure.")
    },
  )

  const unregister = registerController(controller)

  const result = await requestControl(controller, "control.commit", {
    version: "v1",
    projectId: project.id,
    idempotencyKey: "failed-timeline-reconciliation",
    actions: [{ kind: "track.rename", track: { source: "persisted", id: track.id }, name: "Renamed" }],
  }, undefined, controlActor)

  expect(result.error).toEqual({
    version: "v1",
    code: "internal",
    message: "The change was saved, but the open project could not refresh. Read a fresh snapshot before making another change.",
  })
  expect((await createLocalControlService({ actor: { subject: controlActor } }).snapshot({ projectId: project.id }))
    .tracks[0]?.name).toBe("Renamed")

  unregister()
  dispose()
})

test("suppresses reconciliation when native delivery changes the mounted generation", async () => {
  installBridge([])
  const project = await createLocalProject(`Stale reconciliation ${crypto.randomUUID()}`)
  const initial = await createLocalControlService({ actor: { subject: controlActor } }).snapshot({ projectId: project.id })
  const track = initial.tracks[0]

  if (!track) throw new Error("Expected default track.")
  const instanceId = "00000000-0000-4000-8000-000000000013"
  await setLocalExternalProcessor(project.id, {
    instanceId,
    targetId: track.id,
    index: 0,
    manifest: {
      identity: {
        format: "vst3",
        classId: "class-1",
        vendor: "Vendor",
        name: "Fixture",
        version: "1",
        architecture: "arm64",
        binaryFingerprint: "a".repeat(64),
      },
      role: "effect",
      audioInputs: [{ name: "Input", channels: 2, enabled: true }],
      audioOutputs: [{ name: "Output", channels: 2, enabled: true }],
      sidechainInputs: [],
      parameters: [{
        id: 1,
        title: "Gain",
        unit: "",
        minimum: 0,
        maximum: 1,
        defaultValue: 0.5,
        stepCount: 100,
        readOnly: false,
        hidden: false,
      }],
      latencyFrames: 0,
      tailFrames: 0,
      supportsBypass: true,
      supportsEditor: false,
      supportsState: true,
    },
    parameterOverrides: { "1": 0.25 },
    latencyFrames: 0,
    tailFrames: 0,
    bypassed: false,
    health: { state: "ready", updatedAt: 1 },
    updatedAt: 1,
  })
  let generation = 1
  let deliveries = 0
  let reconciliations = 0

  const { controller, dispose } = createController(
    () => project.id,
    undefined,
    () => generation,
    async () => {
      generation += 1
      deliveries += 1

      return "delivered"
    },
    async () => {
      reconciliations += 1
    },
    undefined,
    undefined,
    () => true,
  )

  const unregister = registerController(controller)

  const result = await requestControl(controller, "control.commit", {
    version: "v1",
    projectId: project.id,
    idempotencyKey: "stale-reconciliation",
    actions: [{
      kind: "external-plugin.parameters.set" as const,
      target: { kind: "track" as const, track: { source: "persisted" as const, id: track.id } },
      processor: { source: "persisted" as const, id: `external-plugin:${instanceId}` },
      changes: [{ parameterId: 1, normalizedValue: 0.75 }],
    }],
  }, undefined, controlActor)

  expect(result.result).toMatchObject({ applied: true })
  expect(deliveries).toBe(1)
  expect(reconciliations).toBe(1)

  unregister()
  dispose()
})

test("delivers committed external VST3 parameters after durable local commit", async () => {
  installBridge([])
  const project = await createLocalProject(`External control ${crypto.randomUUID()}`)
  const initial = await createLocalControlService({ actor: { subject: controlActor } }).snapshot({ projectId: project.id })
  const track = initial.tracks[0]

  if (!track) throw new Error("Expected default track.")
  const instanceId = "00000000-0000-4000-8000-000000000011"
  await setLocalExternalProcessor(project.id, {
    instanceId,
    targetId: track.id,
    index: 0,
    manifest: {
      identity: {
        format: "vst3",
        classId: "class-1",
        vendor: "Vendor",
        name: "Fixture",
        version: "1",
        architecture: "arm64",
        binaryFingerprint: "a".repeat(64),
      },
      role: "effect",
      audioInputs: [{ name: "Input", channels: 2, enabled: true }],
      audioOutputs: [{ name: "Output", channels: 2, enabled: true }],
      sidechainInputs: [],
      parameters: [{
        id: 1,
        title: "Gain",
        unit: "",
        minimum: 0,
        maximum: 1,
        defaultValue: 0.5,
        stepCount: 100,
        readOnly: false,
        hidden: false,
      }, {
        id: 2,
        title: "Mix",
        unit: "",
        minimum: 0,
        maximum: 1,
        defaultValue: 0.5,
        stepCount: 100,
        readOnly: false,
        hidden: false,
      }],
      latencyFrames: 0,
      tailFrames: 0,
      supportsBypass: true,
      supportsEditor: false,
      supportsState: true,
    },
    parameterOverrides: { "1": 0.25, "2": 0.5 },
    latencyFrames: 0,
    tailFrames: 0,
    bypassed: false,
    health: { state: "ready", updatedAt: 1 },
    updatedAt: 1,
  })
  const events: Array<{ instanceId: string; id: number; value: number }> = []
  const captures: string[] = []
  let reports = 0
  let releaseFirstDelivery: (() => void) | undefined
  let signalFirstDeliveryStarted: (() => void) | undefined

  const firstDeliveryStarted = new Promise<void>((resolve) => {
    signalFirstDeliveryStarted = resolve
  })

  const { controller, dispose } = createController(
    () => project.id,
    undefined,
    () => 0,
    async (event) => {
      events.push(event)

      if (event.id === 1) {
        signalFirstDeliveryStarted?.()
        await new Promise<void>((resolve) => {
          releaseFirstDelivery = resolve
        })
      }

      return "delivered"
    },
    undefined,
    undefined,
    undefined,
    undefined,
    { requestNativeVstStateCapture: (captured) => captures.push(captured), reportUndeliveredNativeVstParameters: () => { reports += 1 } },
  )

  const unregister = registerController(controller)

  const input = {
    version: "v1" as const,
    projectId: project.id,
    idempotencyKey: "external-parameters-commit",
    actions: [{
      kind: "external-plugin.parameters.set" as const,
      target: { kind: "track" as const, track: { source: "persisted" as const, id: track.id } },
      processor: { source: "persisted" as const, id: `external-plugin:${instanceId}` },
      changes: [
        { parameterId: 1, normalizedValue: 0.75 },
        { parameterId: 2, normalizedValue: 0.25 },
      ],
    }],
  }

  const { idempotencyKey: _idempotencyKey, ...previewInput } = input
  const preview = await requestControl(controller, "control.preview", previewInput, undefined, controlActor)
  expect(preview.result).toMatchObject({ applied: true })
  const pendingCommit = requestControl(controller, "control.commit", input, undefined, controlActor)
  await firstDeliveryStarted
  expect(events).toEqual([
    { instanceId, id: 1, value: 0.75 },
    { instanceId, id: 2, value: 0.25 },
  ])
  expect(captures).toEqual([])
  releaseFirstDelivery?.()
  expect((await pendingCommit).result).toMatchObject({ applied: true })
  expect(captures).toEqual([instanceId])
  expect(reports).toBe(0)
  expect((await requestControl(controller, "control.commit", input, undefined, controlActor)).result).toMatchObject({ idempotencyReplay: true })
  expect(events).toHaveLength(2)
  expect(captures).toEqual([instanceId])

  unregister()
  dispose()
})

// A refused delivery and a failed one are reported; one a newer value replaced is not.
const deliveryCases: [string, () => Promise<NativeVstParameterQueueResult>, number][] = [
  ["reported when the host fails the delivery", async () => { throw new Error("native host unavailable") }, 1],
  ["reported when the host refuses the delivery", async () => "rejected", 1],
  ["not reported when a newer value replaces the delivery", async () => "superseded", 0],
]

for (const [outcome, deliver, reported] of deliveryCases) {
  test(`keeps a durable external parameter commit applied and ${outcome}`, async () => {
    installBridge([])
    const project = await createLocalProject(`External control failure ${crypto.randomUUID()}`)
    const initial = await createLocalControlService({ actor: { subject: controlActor } }).snapshot({ projectId: project.id })
    const track = initial.tracks[0]

    if (!track) throw new Error("Expected default track.")
    const instanceId = "00000000-0000-4000-8000-000000000012"
    const captures: string[] = []
    let reports = 0
    await setLocalExternalProcessor(project.id, {
      instanceId,
      targetId: track.id,
      index: 0,
      manifest: {
        identity: {
          format: "vst3",
          classId: "class-1",
          vendor: "Vendor",
          name: "Fixture",
          version: "1",
          architecture: "arm64",
          binaryFingerprint: "a".repeat(64),
        },
        role: "effect",
        audioInputs: [{ name: "Input", channels: 2, enabled: true }],
        audioOutputs: [{ name: "Output", channels: 2, enabled: true }],
        sidechainInputs: [],
        parameters: [{
          id: 1,
          title: "Gain",
          unit: "",
          minimum: 0,
          maximum: 1,
          defaultValue: 0.5,
          stepCount: 100,
          readOnly: false,
          hidden: false,
        }],
        latencyFrames: 0,
        tailFrames: 0,
        supportsBypass: true,
        supportsEditor: false,
        supportsState: true,
      },
      parameterOverrides: { "1": 0.25 },
      latencyFrames: 0,
      tailFrames: 0,
      bypassed: false,
      health: { state: "ready", updatedAt: 1 },
      updatedAt: 1,
    })

    const { controller, dispose } = createController(
      () => project.id,
      undefined,
      () => 0,
      deliver,
      undefined,
      undefined,
      undefined,
      undefined,
      { requestNativeVstStateCapture: (captured) => captures.push(captured), reportUndeliveredNativeVstParameters: () => { reports += 1 } },
    )

    const unregister = registerController(controller)

    const result = await requestControl(controller, "control.commit", {
      version: "v1",
      projectId: project.id,
      idempotencyKey: "external-parameters-failure",
      actions: [{
        kind: "external-plugin.parameters.set" as const,
        target: { kind: "track" as const, track: { source: "persisted" as const, id: track.id } },
        processor: { source: "persisted" as const, id: `external-plugin:${instanceId}` },
        changes: [{ parameterId: 1, normalizedValue: 0.75 }],
      }],
    }, undefined, controlActor)

    expect(result.result).toMatchObject({ applied: true })
    expect(captures).toEqual([])
    expect(reports).toBe(reported)
    expect((await requestControl(controller, "control.snapshot", { projectId: project.id }, undefined, controlActor)).result).toMatchObject({
      processors: [expect.objectContaining({ processor: expect.objectContaining({ params: expect.objectContaining({ parameterOverrides: { "1": 0.75 } }) }) })],
    })

    unregister()
    dispose()
  })
}

const settleMicrotasks = async () => {
  for (let turn = 0; turn < 10; turn += 1) await Promise.resolve()
}

test("two requests during one in-flight state capture share a single follow-up capture", async () => {
  const started: string[] = []
  const gates: Array<() => void> = []

  const request = createNativeVstStateCapture({
    capture: async (instanceId) => {
      started.push(instanceId)
      await new Promise<void>((resolve) => gates.push(resolve))
    },
    report: () => { throw new Error("unexpected report") },
  })

  request("a")
  request("b")
  expect(started).toEqual(["a", "b"])
  request("a")
  request("a")
  expect(started).toEqual(["a", "b"])
  gates[0]?.()
  await settleMicrotasks()
  expect(started).toEqual(["a", "b", "a"])
  gates[1]?.()
  gates[2]?.()
  await settleMicrotasks()
  expect(started).toEqual(["a", "b", "a"])
  request("a")
  expect(started).toEqual(["a", "b", "a", "a"])
})

test("a refused state capture is reported and does not block the next request", async () => {
  const reported: Array<{ instanceId: string; message: string }> = []
  let refuse = true
  const started: string[] = []

  const request = createNativeVstStateCapture({
    capture: async (instanceId) => {
      started.push(instanceId)

      if (refuse) throw new Error("vstStateGet refused")
    },
    report: (instanceId, error) => reported.push({ instanceId, message: error.message }),
  })

  request("a")
  await settleMicrotasks()
  expect(reported).toEqual([{ instanceId: "a", message: "vstStateGet refused" }])
  refuse = false
  request("a")
  expect(started).toEqual(["a", "a"])
})

test("closing the window captures plug-in state before the transport stops", async () => {
  installBridge([])
  const events: string[] = []

  const { controller, dispose } = createController(
    () => "project-1",
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      captureNativeVstStates: async () => { events.push("capture") },
      stop: async () => { events.push("stop") },
    },
  )

  expect(await controller.prepareToClose()).toBe(true)
  expect(events).toEqual(["capture", "stop"])
  dispose()
})

test("a refused capture at close is reported by the close preparation failing", async () => {
  installBridge([])
  const events: string[] = []

  const { controller, dispose } = createController(
    () => "project-1",
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      captureNativeVstStates: async () => { throw new Error("vstStateGet refused") },
      stop: async () => { events.push("stop") },
    },
  )

  expect(await controller.prepareToClose()).toBe(false)
  expect(events).toEqual([])
  dispose()
})

test("preserves local control errors and fails closed without a trusted actor", async () => {
  installBridge([])
  const project = await createLocalProject(`Control errors ${crypto.randomUUID()}`)
  const { controller, dispose } = createController(() => project.id)
  const unregister = registerController(controller)

  expect((await requestControl(controller, "control.preview", {
    version: "v1",
    projectId: project.id,
    actions: [
      { kind: "recovery.restore", recovery: { id: "local-recovery:duplicate" } },
      { kind: "recovery.restore", recovery: { id: "local-recovery:duplicate" } },
    ],
  }, undefined, controlActor)).error).toMatchObject({ code: "validation", actionIndex: 1 })
  expect((await requestControl(controller, "control.snapshot", { projectId: project.id })).error).toEqual({
    version: "v1",
    code: "authorization",
    message: "A trusted local control actor is required.",
  })

  unregister()
  dispose()
})

test("cancels or rejects control requests that change mount during lookup", async () => {
  installBridge([])
  const first = await createLocalProject(`First mount ${crypto.randomUUID()}`)
  const second = await createLocalProject(`Second mount ${crypto.randomUUID()}`)
  const localProject = await getLocalProject(first.id)

  if (!localProject) throw new Error("Expected local project.")
  let mountedProjectId = first.id
  let releaseLookup: ((project: typeof localProject | undefined) => void) | undefined

  const lookup = async () => new Promise<Awaited<ReturnType<typeof getLocalProject>>>((resolve) => {
    releaseLookup = resolve
  })

  const { controller, dispose } = createController(() => mountedProjectId, lookup)
  const unregister = registerController(controller)

  const pending = requestControl(controller, "control.snapshot", { projectId: first.id }, undefined, controlActor)
  mountedProjectId = second.id
  releaseLookup?.(localProject)
  expect((await pending).error).toEqual({
    version: "v1",
    code: "unavailable",
    message: "A mounted local project is required.",
  })

  mountedProjectId = first.id
  const abortDuringLookup = new AbortController()

  const abortedPending = requestControl(
    controller,
    "control.snapshot",
    { projectId: first.id },
    abortDuringLookup.signal,
    controlActor,
  )

  abortDuringLookup.abort()
  releaseLookup?.(localProject)
  expect((await abortedPending).error?.code).toBe("cancelled")

  const abort = new AbortController()
  abort.abort()
  expect((await requestControl(controller, "control.snapshot", { projectId: second.id }, abort.signal, controlActor)).error?.code).toBe("cancelled")

  unregister()
  dispose()
})

test("does not commit after cancellation while waiting for the asset lock", async () => {
  installBridge([])
  const project = await createLocalProject(`Locked cancellation ${crypto.randomUUID()}`)

  const initial = await createLocalControlService({ actor: { subject: controlActor } })
    .snapshot({ projectId: project.id })

  let releaseLock: (() => void) | undefined
  let lockHeld: (() => void) | undefined

  const lock = withLocalProjectAssetLock(project.id, async () => {
    lockHeld?.()
    await new Promise<void>((resolve) => {
      releaseLock = resolve
    })
  })

  await new Promise<void>((resolve) => {
    lockHeld = resolve
  })
  const { controller, dispose } = createController(() => project.id)
  const unregister = registerController(controller)
  const abort = new AbortController()

  const pending = requestControl(controller, "control.commit", {
    version: "v1",
    projectId: project.id,
    idempotencyKey: "locked-cancel",
    actions: [{ kind: "project.rename", name: "Should not commit" }],
  }, abort.signal, controlActor)

  for (let index = 0; index < 10; index += 1) await Promise.resolve()
  abort.abort()
  releaseLock?.()
  await lock
  expect((await pending).error?.code).toBe("cancelled")

  const inspected = createLocalControlService({ actor: { subject: controlActor } })
  expect((await inspected.snapshot({ projectId: project.id })).project).toEqual(initial.project)
  expect((await inspected.history({ projectId: project.id, limit: 10 })).entries).toEqual([])

  unregister()
  dispose()
})

test("does not commit after a mount switch while waiting for the asset lock", async () => {
  installBridge([])
  const first = await createLocalProject(`Locked first ${crypto.randomUUID()}`)
  const second = await createLocalProject(`Locked second ${crypto.randomUUID()}`)

  const initial = await createLocalControlService({ actor: { subject: controlActor } })
    .snapshot({ projectId: first.id })

  let mountedProjectId = first.id
  let mountedProjectGeneration = 0
  let releaseLock: (() => void) | undefined
  let lockHeld: (() => void) | undefined

  const lock = withLocalProjectAssetLock(first.id, async () => {
    lockHeld?.()
    await new Promise<void>((resolve) => {
      releaseLock = resolve
    })
  })

  await new Promise<void>((resolve) => {
    lockHeld = resolve
  })

  const { controller, dispose } = createController(
    () => mountedProjectId,
    undefined,
    () => mountedProjectGeneration,
  )

  const unregister = registerController(controller)

  const pending = requestControl(controller, "control.commit", {
    version: "v1",
    projectId: first.id,
    idempotencyKey: "locked-switch",
    actions: [{ kind: "project.rename", name: "Should not commit" }],
  }, undefined, controlActor)

  for (let index = 0; index < 10; index += 1) await Promise.resolve()
  mountedProjectId = second.id
  mountedProjectGeneration += 1
  mountedProjectId = first.id
  mountedProjectGeneration += 1
  releaseLock?.()
  await lock
  expect((await pending).error).toEqual({
    version: "v1",
    code: "unavailable",
    message: "A mounted local project is required.",
  })

  const inspected = createLocalControlService({ actor: { subject: controlActor } })
  expect((await inspected.snapshot({ projectId: first.id })).project).toEqual(initial.project)
  expect((await inspected.history({ projectId: first.id, limit: 10 })).entries).toEqual([])

  unregister()
  dispose()
})

test("pre-accept cancellation does not retain prepared export state", async () => {
  installBridge([])
  let releasePreparation: (() => void) | undefined
  let submissions = 0

  const service: TimelineExportService = {
    enqueueTimelineExport: async () => ({ type: "error", message: "unused", outputs: [] }),
    enqueueStemExport: async () => ({ type: "error", message: "unused", outputs: [] }),
    submitTimelineExport: async () => {
      throw new Error("unused")
    },
    submitStemExport: async () => {
      throw new Error("unused")
    },
    prepareTimelineExport: async () => {
      await new Promise<void>((resolve) => {
        releasePreparation = resolve
      })

      return prepared
    },
    prepareStemExport: async () => {
      throw new Error("unused")
    },
    submitPreparedTimelineExport: () => {
      submissions += 1

      return { id: "unexpected", completion: Promise.resolve({ type: "success", outputs: [] }) }
    },
    submitPreparedStemExport: () => {
      throw new Error("unused")
    },
    cancel: () => undefined,
    status: () => undefined,
  }

  const queue = createExportQueue()

  const controller = createAttachedHostController({
    projectId: () => "project-1",
    mountedProjectGeneration: () => 0,
    isPlaying: () => false,
    isStopped: () => true,
    playheadSec: () => 0,
    tracks: () => prepared.snapshot.tracks,
    audioEngine: new AudioEngine(),
    requestPlay: async () => undefined,
    pause: async () => undefined,
    stop: async () => undefined,
    finishRecording: async () => undefined,
    exportService: service,
    exportQueue: queue,
    importFiles: async () => ({ outcomes: [] }),
    setPlayhead: () => undefined,
  })

  const unregister = registerController(controller)
  const initiator = new AbortController()

  const preflight = controller.request({
    id: "request-canceled",
    operation: "host.export.run",
    input: { ...exportInput, preflightOnly: true },
    signal: initiator.signal,
  })

  initiator.abort()
  releasePreparation?.()
  expect((await preflight).error?.code).toBe("cancelled")

  const final = await controller.request({
    id: "request-canceled",
    operation: "host.export.run",
    input: exportInput,
    signal: new AbortController().signal,
  })

  expect(final.error?.code).toBe("invalid-request")
  expect(submissions).toBe(0)

  unregister()
  queue.dispose()
})

test("renderer cancellation immediately deletes prepared export state before final submission", async () => {
  installBridge([])
  let submissions = 0

  const service: TimelineExportService = {
    enqueueTimelineExport: async () => ({ type: "error", message: "unused", outputs: [] }),
    enqueueStemExport: async () => ({ type: "error", message: "unused", outputs: [] }),
    submitTimelineExport: async () => { throw new Error("unused") },
    submitStemExport: async () => { throw new Error("unused") },
    prepareTimelineExport: async () => prepared,
    prepareStemExport: async () => { throw new Error("unused") },
    submitPreparedTimelineExport: () => {
      submissions += 1

      return { id: "unexpected", completion: Promise.resolve({ type: "success", outputs: [] }) }
    },
    submitPreparedStemExport: () => { throw new Error("unused") },
    cancel: () => undefined,
    status: () => undefined,
  }

  const queue = createExportQueue()

  const controller = createAttachedHostController({
    projectId: () => "project-1",
    mountedProjectGeneration: () => 0,
    isPlaying: () => false,
    isStopped: () => true,
    playheadSec: () => 0,
    tracks: () => prepared.snapshot.tracks,
    audioEngine: new AudioEngine(),
    requestPlay: async () => undefined,
    pause: async () => undefined,
    stop: async () => undefined,
    finishRecording: async () => undefined,
    exportService: service,
    exportQueue: queue,
    importFiles: async () => ({ outcomes: [] }),
    setPlayhead: () => undefined,
  })

  const unregister = registerController(controller)
  const requestId = "picker-unresolved"
  await controller.request({
    id: requestId,
    operation: "host.export.run",
    input: { ...exportInput, preflightOnly: true },
    signal: new AbortController().signal,
  })
  await controller.request({
    id: requestId,
    operation: "host.export.run",
    input: { canceled: true, mode: "mixdown" },
    signal: new AbortController().signal,
  })

  const final = await controller.request({
    id: requestId,
    operation: "host.export.run",
    input: exportInput,
    signal: new AbortController().signal,
  })

  expect(final.error?.code).toBe("invalid-request")
  expect(submissions).toBe(0)
  unregister()
  queue.dispose()
})

test("discovers only mounted VST instances and paginates safe parameter values", async () => {
  installBridge([])
  const project = await createLocalProject(`VST discovery ${crypto.randomUUID()}`)
  const other = await createLocalProject(`Other VST discovery ${crypto.randomUUID()}`)

  const processor = (instanceId: string, targetId: string, index: number) => ({
    instanceId,
    targetId,
    index,
    manifest: {
      identity: {
        format: "vst3" as const,
        classId: `class-${instanceId}`,
        vendor: "Vendor",
        name: "Fixture",
        version: "1",
        architecture: "arm64" as const,
        binaryFingerprint: "a".repeat(64),
      },
      role: "effect" as const,
      audioInputs: [{ name: "Input", channels: 2, enabled: true }],
      audioOutputs: [{ name: "Output", channels: 2, enabled: true }],
      sidechainInputs: [],
      parameters: [{
        id: 2,
        title: "Mix",
        unit: "%",
        minimum: 0,
        maximum: 2,
        defaultValue: 0.5,
        stepCount: 100,
        readOnly: false,
        hidden: true,
      }, {
        id: 1,
        title: "Gain",
        unit: "dB",
        minimum: 0,
        maximum: 2,
        defaultValue: 1.5,
        stepCount: 100,
        readOnly: false,
        hidden: false,
      }],
      latencyFrames: 0,
      tailFrames: 0,
      supportsBypass: true,
      supportsEditor: false,
      supportsState: true,
    },
    parameterOverrides: { "2": 1.5 },
    latencyFrames: 0,
    tailFrames: 0,
    bypassed: false,
    health: { state: "ready" as const, updatedAt: 1 },
    updatedAt: 1,
  })

  const firstInstance = "00000000-0000-4000-8000-000000000021"
  const secondInstance = "00000000-0000-4000-8000-000000000022"
  await setLocalExternalProcessor(project.id, processor(secondInstance, "master", 1))
  await setLocalExternalProcessor(project.id, processor(firstInstance, "track-1", 0))
  const { controller, dispose } = createController(() => project.id)
  const unregister = registerController(controller)

  const request = <Operation extends "host.vst.instances" | "host.vst.parameters">(
    operation: Operation,
    input: {
      projectId: string
      instanceId?: string
      cursor?: string
      limit?: number
    },
  ) => controller.request({
    id: crypto.randomUUID(),
    operation,
    input,
    signal: new AbortController().signal,
  })

  const instances = await request("host.vst.instances", { projectId: project.id, limit: 1 })
  expect(instances.error).toBeUndefined()
  expect(instances.result).toEqual({
    projectId: project.id,
    instances: [{
      instanceId: secondInstance,
      targetId: "master",
      stageIndex: 1,
      identity: { format: "vst3", classId: `class-${secondInstance}`, vendor: "Vendor", name: "Fixture", version: "1", architecture: "arm64" },
      role: "effect",
      bypassed: false,
      health: { state: "ready", updatedAt: 1 },
      parameterCount: 2,
      supportsEditor: false,
      supportsState: true,
    }],
    nextCursor: "1",
  })
  expect(JSON.stringify(instances.result)).not.toContain("binaryFingerprint")
  expect((await request("host.vst.instances", { projectId: project.id, cursor: "4294967296" })).error?.code).toBe("invalid-request")
  expect((await request("host.vst.parameters", { projectId: project.id, instanceId: secondInstance, cursor: "99999999999" })).error?.code).toBe("invalid-request")
  expect((await request("host.vst.instances", { projectId: project.id, cursor: "1", limit: 1 })).result).toMatchObject({
    instances: [{
      instanceId: firstInstance,
      role: "effect",
      bypassed: false,
      health: { state: "ready", updatedAt: 1 },
      parameterCount: 2,
      supportsEditor: false,
      supportsState: true,
    }],
    nextCursor: null,
  })
  expect((await request("host.vst.instances", { projectId: other.id })).error).toEqual({
    version: "v1",
    code: "invalid-request",
    message: "The requested project is not mounted.",
  })
  const parameters = await request("host.vst.parameters", { projectId: project.id, instanceId: secondInstance, limit: 1 })
  expect(parameters.result).toEqual({
    projectId: project.id,
    instanceId: secondInstance,
    parameters: [{
      id: 1,
      title: "Gain",
      unit: "dB",
      minimum: 0,
      maximum: 2,
      defaultValue: 1.5,
      stepCount: 100,
      readOnly: false,
      hidden: false,
      currentValue: 1,
    }],
    nextCursor: "1",
  })
  expect((await request("host.vst.parameters", { projectId: project.id, instanceId: secondInstance, cursor: "1", limit: 1 })).result).toMatchObject({
    parameters: [{ id: 2, currentValue: 1, hidden: true }],
    nextCursor: null,
  })
  expect((await request("host.vst.parameters", { projectId: project.id, instanceId: "00000000-0000-4000-8000-000000000099" })).error).toEqual({
    version: "v1",
    code: "invalid-request",
    message: "The requested VST instance was not found.",
  })

  unregister()
  dispose()
})


test("strict attached diagnostics preserves native-spool and interrupted; legacy transport is not mislabeled", async () => {
  bridgeCleanups.add(installHermeticWindow({}))
  const engine = new AudioEngine()
  const snapshot = engine.getRuntimeSnapshot()
  engine.getRuntimeSnapshot = () => ({ ...snapshot, state: "interrupted" })
  const f = createController(() => "cloud-project", undefined, undefined, undefined, undefined, undefined, engine)
  registerController(f.controller)
  const transports: DesktopOperationMapV1["diagnostics.snapshot.v2"]["result"]["recording"]["transport"][] = [null, "sab", "transferable", "native-spool"]

  try {
    for (const transport of transports) {
      resetRecordingDiagnostics(); updateRecordingDiagnostics({ transport })
      const reply = await f.controller.request({ id: "diagnostic-v2", operation: "diagnostics.snapshot.v2", input: {}, signal: new AbortController().signal })
      const parsed = desktopDiagnosticsSchemaV2.parse(parseDesktopResult("diagnostics.snapshot.v2", desktopJsonValueSchema.parse(reply.result)))
      expect(parsed.recording.transport).toBe(transport)
      expect(parsed.audio.state).toBe("interrupted")
      const legacy = await f.controller.request({ id: "diagnostic-v1", operation: "diagnostics.snapshot", input: {}, signal: new AbortController().signal })

      if (transport === "native-spool") {
        expect(legacy.error).toMatchObject({ code: "unavailable", message: "Native recording diagnostics require diagnostics.snapshot.v2." })
      } else {
        expect(desktopDiagnosticsSchemaV1.parse(parseDesktopResult("diagnostics.snapshot", desktopJsonValueSchema.parse(legacy.result))).recording.transport).toBe(transport)
      }
    }
  } finally { resetRecordingDiagnostics(); f.dispose() }
})

test("maps the main-process native diagnostics reply through strict diagnostics v2", async () => {
  const nativeDiagnostics = {
    transportFrame: 10n,
    realtimePerformance: {
      sampleRateHz: 48_000, framesPerCallback: 128, observationCount: 0n,
      processingP50Nanoseconds: 0n, processingP95Nanoseconds: 0n,
      processingP99Nanoseconds: 0n, processingMaximumNanoseconds: 0n, deadlineMisses: 0n,
    },
    vstWorkerPerformance: {
      activeWorkers: 0, observationCount: 0n, processingP50Nanoseconds: 0n,
      processingP95Nanoseconds: 0n, processingP99Nanoseconds: 0n,
      processingMaximumNanoseconds: 0n, deadlineMisses: 0n, watchdogMisses: 0n,
      faults: 0n, restarts: 0n,
    },
    workerAutomation: null,
    state: "running" as const,
    activeRevision: 1,
    preparedRevision: 0,
    retiredRevision: 0,
    transportEpoch: 2,
    renderEpoch: 3n,
    installedAssets: 0,
    callbacks: 1,
    rejectedBlocks: 0,
    lastRejectedReason: 0,
    lastRejectedCallback: 0n,
    lastRejectedRenderEpoch: 0n,
    lastRejectedTransportEpoch: 0,
    lastRejectedCoreResult: 0,
    lastRejectedFrameCount: 0,
    lastRejectedChannelCount: 0,
    lastRejectedProcessorEventCount: 0,
    lastRejectedInstrumentEventCount: 0,
    lastRejectedGraphRevision: 0,
  }

  const mainProcessReply = {
    ok: true,
    hello: {
      capabilities: 0, abiVersion: 1, processorContractHash: "", graphContractHash: "",
      artifactId: "", deviceState: "configured", readinessReason: "ready",
    },
    status: { running: true, generation: 7, pid: 123 },
    configurationGeneration: 1,
    diagnostics: nativeDiagnostics,
    artifactVerification: { status: "verified" },
  }

  const mapped = {
    ...desktopDiagnosticsSchemaV2.parse({
      version: "v2",
      audio: { state: "uninitialized", sampleRate: null, requestedSampleRate: null, latencyHint: null, baseLatencySec: null, outputLatencySec: null, totalOutputLatencySec: null, graphPdcLatencyFrames: null, workletFaultCount: 0, runtimeFaults: { eventCount: 0, uniqueSignatureCount: 0, byKind: { compressor: 0, "owned-processor": 0, "track-meter": 0, recorder: 0 }, last: null }, inferredApplicationStallCount: 0 },
      recording: { requestedFormat: "pcm", activeFormat: "pcm", requestedLayout: "mono", activeChannels: null, requestedSampleRate: null, activeSampleRate: null, transport: null, capturedFrames: null, overrunFrames: null, droppedFrames: null, queuedFrames: null, peakQueuedFrames: 0, writerReturnedBuffers: 0, writerOutstandingBuffers: 0, nativeReceivedBlocks: 0, nativeArrivalGapMaxMs: 0, nativeHandlerMaxMs: 0, peakWriterOutstandingBuffers: 0, writerReturnMaxMs: 0, writerReturnDeliveryMaxMs: 0, writerReturnDeliveryWorst: null, writerOldestOutstandingMs: 0, writerTiming: null, muted: false, deviceLost: false, lastFailurePresent: false, termination: null, lifecycleTransitions: [], lastNativeStatus: null },
      counts: { tracks: 0, clips: 0 },
      waveform: { available: false, reason: "not-exposed-at-controller-boundary" },
      native: {
        status: "available",
        artifactVerification: mainProcessReply.artifactVerification,
        diagnostics: serializeNativeDiagnostics(mainProcessReply.diagnostics),
      },
    }),
  }

  expect(mapped.native.status).toBe("available")
})
