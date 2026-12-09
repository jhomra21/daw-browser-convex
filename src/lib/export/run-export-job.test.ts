import { expect, spyOn, test } from "bun:test"
import "fake-indexeddb/auto"
import { createDefaultArpeggiatorParams, createDefaultDrumRackParams, createDefaultGranularParams, createDefaultLimiterParams, createDefaultSamplerParams, createDefaultSynthParams, type SamplerZone } from "@daw-browser/shared"
import type { ExportFx } from "@daw-browser/audio-engine/export-mixdown"
import * as exportMixdown from "@daw-browser/audio-engine/export-mixdown"
import type { StreamTargetChunk } from "mediabunny"

// Both overloads of LockManager.request, since other suites in the same run (shared-outbox) call request(name, callback).
type LockCallback<Value> = (lock: { name: string } | null) => Promise<Value>

if (!globalThis.navigator?.locks) {
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      ...globalThis.navigator,
      locks: {
        request: async <Value>(
          name: string,
          ...rest: [LockCallback<Value>] | [{ ifAvailable?: boolean; mode?: 'shared' | 'exclusive' }, LockCallback<Value>]
        ) => (rest.length === 1 ? rest[0] : rest[1])({ name }),
      },
    },
  })
}

import type { SampledInstrumentBuffer } from "@daw-browser/audio-engine/sampled-instrument-region"
import { sampledInstrumentRegion, sampledInstrumentRegionBytes, sampledInstrumentRegionIdentity } from "@daw-browser/audio-engine/sampled-instrument-region"

import { createLocalProject, deleteLocalProject } from "~/lib/local-project-db"
import { listLocalExportMetadata } from "~/lib/local-export-metadata"
import { createLocalAsset, deleteLocalAsset } from "~/lib/local-assets"
import { loadInstrumentExportBuffers } from "~/lib/export/export-preparation"
import { runStemExport, runTimelineExport } from "~/lib/export/run-export-job"
import { compileExportNoteEvents } from "~/lib/export/export-note-events"
import { nativeInstrumentExportMemory } from "~/lib/export/instrument-export-memory"
import { NativeOfflineRenderError } from "~/lib/export/desktop-native-offline-pcm-renderer"
import type { ExportOutputTargetFactory } from "~/lib/export/export-output-targets"
import type { ExportEncodingSettings, ExportRenderSettings } from "~/lib/export/export-settings"
import type { RuntimeTrack } from "~/lib/timeline-runtime-types"
import { createSampledInstrumentRegionBudget } from "~/lib/sampled-instrument-region-budget"
import * as nativeOfflinePcmSpool from "~/lib/export/native-offline-pcm-spool"

const render: ExportRenderSettings = {
  sampleRate: 44_100,
  numberOfChannels: 2,
  normalization: { mode: "none" },
  tail: { mode: "none" },
}

const encoding: ExportEncodingSettings = {
  bitrateByFormat: {},
  wav: { codec: "pcm-s16", dither: "none" },
}

const renderStateSnapshot = {
  fx: { trackFx: {}, masterFxInstances: [], masterVolume: 1 },
  automationEnvelopes: [],
}

const desktopLimits: NonNullable<ExportOutputTargetFactory["resourceLimits"]> = {
  maximumFiles: 1_024,
  streaming: true,
}

const createSilentWav = (channelCount = 2, sampleRate = 48_000, frameCount = sampleRate): ArrayBuffer => {
  const bytes = new ArrayBuffer(44 + frameCount * channelCount * 2)
  const view = new DataView(bytes)

  const writeAscii = (offset: number, value: string) => {
    for (let index = 0; index < value.length; index += 1) view.setUint8(offset + index, value.charCodeAt(index))
  }

  writeAscii(0, "RIFF")
  view.setUint32(4, bytes.byteLength - 8, true)
  writeAscii(8, "WAVE")
  writeAscii(12, "fmt ")
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, channelCount, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * channelCount * 2, true)
  view.setUint16(32, channelCount * 2, true)
  view.setUint16(34, 16, true)
  writeAscii(36, "data")
  view.setUint32(40, bytes.byteLength - 44, true)

  return bytes
}

const outputTargets = (opened: () => void): ExportOutputTargetFactory => ({
  resourceLimits: desktopLimits,
  async createMixdownTarget() {
    opened()
    throw new Error("target should not open")
  },
  async createStemTarget() {
    opened()
    throw new Error("target should not open")
  },
})

const aliasLocalProject = async (source: Awaited<ReturnType<typeof createLocalProject>>, id: string) => {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("daw-browser-projects")
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })

  const transaction = db.transaction("projects", "readwrite")
  transaction.objectStore("projects").put({ ...source, id })
  await new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error)
    transaction.onabort = () => reject(transaction.error)
  })
  db.close()
}

test("unsupported portable mixdown does not hydrate whole-buffer clips", async () => {
  let targetOpened = false
  let bufferHydrated = false

  const outcome = await runTimelineExport({
    getTracks: () => [{
      id: "track-1",
      name: "Track",
      volume: 1,
      clips: [{
        id: "clip-1",
        name: "Clip",
        color: "#fff",
        startSec: 0,
        duration: 12_000,
        sampleUrl: "/sample.wav",
      }],
    }],
    bpm: 120,
    projectGeneration: 1,
    getProjectGeneration: () => 1,
    masterVolume: 1,
    range: { mode: "whole" },
    formats: ["mp3"],
    render: { ...render, sampleRate: 96_000 },
    encoding,
    projectId: "project:preflight",
    userId: "user-1",
    sidechainRoutes: [],
    loadCapturedClipBuffer: async () => {
      bufferHydrated = true
    },
    signal: new AbortController().signal,
    outputTargets: outputTargets(() => {
      targetOpened = true
    }),
    renderStateSnapshot,
  })

  expect(outcome.type).toBe("error")
  expect(targetOpened).toBeTrue()
  expect(bufferHydrated).toBeFalse()
})

test("stem export preloads local sampled instruments for a cloud-shaped local project", async () => {
  const originalStorage = Object.getOwnPropertyDescriptor(navigator, "storage")
  const originalOfflineAudioContext = Object.getOwnPropertyDescriptor(globalThis, "OfflineAudioContext")
  const originalFetch = globalThis.fetch
  const files = new Map<string, File>()

  const assets = {
    getFileHandle: async (name: string) => ({
      createWritable: async () => {
        const chunks: Uint8Array[] = []

        return {
          write: async (chunk: Uint8Array) => {
            chunks.push(chunk)
          },
          close: async () => {
            const bytes = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.byteLength, 0))
            let offset = 0

            for (const chunk of chunks) {
              bytes.set(chunk, offset)
              offset += chunk.byteLength
            }

            files.set(name, new File([bytes], name))
          },
          abort: async () => undefined,
        }
      },
      getFile: async () => {
        const file = files.get(name)

        if (!file) throw new Error(`Missing retained file ${name}`)

        return file
      },
    }),
  }

  const root = {
    getDirectoryHandle: async (name: string) => name === "assets" ? assets : root,
    // Mirrors FileSystemDirectoryHandle.resolve: [] for the same entry, null when unrelated.
    resolve: async (other: FileSystemDirectoryHandle) => other === root ? [] : null,
  }

  Object.defineProperty(navigator, "storage", {
    configurable: true,
    value: { getDirectory: async () => root },
  })
  Object.defineProperty(globalThis, "OfflineAudioContext", {
    configurable: true,
    value: TestOfflineAudioContext,
  })
  const fetchCalls: string[] = []
  TestOfflineAudioContext.decodeCalls = 0
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL, _init?: RequestInit) => {
    fetchCalls.push(String(input))
    throw new Error("cloud-shaped local stem export must not fetch")
  }, { preconnect: originalFetch.preconnect })

  const sourceProject = await createLocalProject(`Stem ${crypto.randomUUID()}`)
  const projectId = `cloud-project-${crypto.randomUUID()}`
  await aliasLocalProject(sourceProject, projectId)

  const asset = await createLocalAsset({
    projectId,
    file: new File([createSilentWav(1)], "sample.wav", { type: "audio/wav" }),
  })

  const drumRack = createDefaultDrumRackParams()
  const firstPad = drumRack.pads[0]

  if (!firstPad) throw new Error("Expected a default drum-rack pad.")

  try {
    const outcome = await runStemExport({
      getTracks: () => [{
        id: "track-stem",
        name: "Stem",
        volume: 1,
        clips: [{
          id: "clip-stem",
          name: "MIDI",
          color: "#fff",
          startSec: 0,
          duration: 1,
          midi: { wave: "sine", notes: [] },
        }],
      }],
      bpm: 120,
      projectGeneration: 1,
      getProjectGeneration: () => 1,
      masterVolume: 1,
      range: { mode: "whole" },
      formats: ["wav"],
      render,
      encoding,
      projectId,
      userId: "user-1",
      sidechainRoutes: [],
      loadCapturedClipBuffer: async () => undefined,
      signal: new AbortController().signal,
      outputTargets: {
        resourceLimits: desktopLimits,
        async createMixdownTarget() {
          throw new Error("unexpected mixdown target")
        },
        async createStemTarget() {
          return {
            openFile: async () => {
              throw new Error("render should fail before opening a stem file")
            },
          }
        },
      },
      renderStateSnapshot: {
        fx: {
          trackFx: {
            "track-stem": {
              instances: [],
              instrument: {
                kind: "drum-rack",
                instanceId: "instrument:stem",
                params: {
                  ...drumRack,
                  pads: [{
                    ...firstPad,
                    sample: {
                      assetKey: asset.id,
                      url: `local-asset:${asset.id}`,
                      sourceKind: "upload",
                      source: { durationSec: 1, sampleRate: 48_000, channelCount: 1 },
                    },
                  }, ...drumRack.pads.slice(1)],
                },
              },
            },
          },
          masterFxInstances: [],
          masterVolume: 1,
        },
        automationEnvelopes: [],
      },
      stemSelection: "all-tracks",
      stemMode: "dry-source",
    })

    expect(outcome.type).toBe("error")
    expect(fetchCalls).toEqual([])
    expect(TestOfflineAudioContext.decodeCalls).toBe(0)
  } finally {
    globalThis.fetch = originalFetch

    if (originalStorage) Object.defineProperty(navigator, "storage", originalStorage)
    else Reflect.deleteProperty(navigator, "storage")

    if (originalOfflineAudioContext) Object.defineProperty(globalThis, "OfflineAudioContext", originalOfflineAudioContext)
    else Reflect.deleteProperty(globalThis, "OfflineAudioContext")
    await deleteLocalProject(projectId)
    await deleteLocalProject(sourceProject.id)
  }
})

test("stem preflight uses the renderer stem selection before opening output", async () => {
  const tracks: RuntimeTrack[] = Array.from({ length: 1_025 }, (_, index) => ({
    id: `track-${index}`,
    name: `Track ${index}`,
    volume: 1,
    clips: [{
      id: `clip-${index}`,
      name: `Clip ${index}`,
      color: "#fff",
      startSec: 0,
      duration: 1,
      midi: { wave: "sine", notes: [] },
    }],
  }))

  let targetOpened = false

  const outcome = await runStemExport({
    getTracks: () => tracks,
    bpm: 120,
    projectGeneration: 1,
    getProjectGeneration: () => 1,
    masterVolume: 1,
    range: { mode: "whole" },
    formats: ["wav"],
    render,
    encoding,
    projectId: "project:preflight",
    userId: "user-1",
    sidechainRoutes: [],
    loadCapturedClipBuffer: async () => undefined,
    signal: new AbortController().signal,
    outputTargets: outputTargets(() => {
      targetOpened = true
    }),
    renderStateSnapshot,
    stemSelection: "all-tracks",
    stemMode: "dry-source",
  })

  expect(outcome).toEqual({
    type: "error",
    message: "Export produces more than 1024 output files.",
    outputs: [],
  })
  expect(targetOpened).toBeFalse()
})

test("instrument hydration settles as canceled when its sample fetch stalls", async () => {
  const audioContextDescriptor = Object.getOwnPropertyDescriptor(globalThis, "AudioContext")
  const fetchDescriptor = Object.getOwnPropertyDescriptor(globalThis, "fetch")
  let notifyFetchStarted: (() => void) | undefined

  const fetchStarted = new Promise<void>((resolve) => {
    notifyFetchStarted = resolve
  })

  class ExportAudioContext {
    async decodeAudioData(_data: ArrayBuffer) {
      throw new Error("stalled fetch should not decode")
    }
    async close() {}
  }

  Object.defineProperty(globalThis, "AudioContext", {
    configurable: true,
    value: ExportAudioContext,
  })
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    writable: true,
    value: async () => {
      notifyFetchStarted?.()

      return await new Promise<Response>(() => undefined)
    },
  })
  const drumRack = createDefaultDrumRackParams()
  const firstPad = drumRack.pads[0]

  if (!firstPad) throw new Error("Expected a default drum-rack pad.")
  const controller = new AbortController()

  try {
    const outcome = runTimelineExport({
      getTracks: () => [{
        id: "track-instrument",
        name: "Instrument",
        volume: 1,
        clips: [{
          id: "clip-midi",
          name: "MIDI",
          color: "#fff",
          startSec: 0,
          duration: 1,
          midi: { wave: "sine", notes: [] },
        }],
      }],
      bpm: 120,
      projectGeneration: 1,
      getProjectGeneration: () => 1,
      masterVolume: 1,
      range: { mode: "whole" },
      formats: ["wav"],
      render,
      encoding,
      projectId: "project:instrument-cancel",
      userId: "user-1",
      sidechainRoutes: [],
      loadCapturedClipBuffer: async () => undefined,
      signal: controller.signal,
      outputTargets: {
        async createMixdownTarget() {
          return {
            openFile: async () => undefined,
            saveBuffer: async () => ({ destination: "cloud", name: "unused.wav", url: "https://example.test/unused.wav" }),
          }
        },
        async createStemTarget() {
          throw new Error("unexpected stem target")
        },
      },
      renderStateSnapshot: {
        fx: {
          trackFx: {
            "track-instrument": {
              instances: [],
              instrument: {
                kind: "drum-rack",
                instanceId: "instrument:stalled",
                params: {
                  ...drumRack,
                  pads: [{
                    ...firstPad,
                    sample: {
                      assetKey: "asset:stalled",
                      url: "https://samples.example/stalled.wav",
                      sourceKind: "url",
                      source: { durationSec: 1, sampleRate: 44_100, channelCount: 1 },
                    },
                  }, ...drumRack.pads.slice(1)],
                },
              },
            },
          },
          masterFxInstances: [],
          masterVolume: 1,
        },
        automationEnvelopes: [],
      },
    })

    await fetchStarted
    controller.abort()
    expect(await outcome).toEqual({ type: "canceled", outputs: [] })
  } finally {
    if (audioContextDescriptor) Object.defineProperty(globalThis, "AudioContext", audioContextDescriptor)
    else Reflect.deleteProperty(globalThis, "AudioContext")

    if (fetchDescriptor) Object.defineProperty(globalThis, "fetch", fetchDescriptor)
    else Reflect.deleteProperty(globalThis, "fetch")
  }
})

class TestDecodedAudioBuffer implements AudioBuffer {
  readonly duration: number
  readonly length: number
  readonly numberOfChannels: number
  readonly sampleRate: number
  private readonly channels: Float32Array<ArrayBuffer>[]

  constructor(length = 48_000, sampleRate = 48_000, numberOfChannels = 2) {
    this.length = length
    this.sampleRate = sampleRate
    this.numberOfChannels = numberOfChannels
    this.duration = length / sampleRate
    this.channels = Array.from(
      { length: numberOfChannels },
      () => new Float32Array(length),
    )
  }

  copyFromChannel(destination: Float32Array, channel: number, bufferOffset = 0) {
    destination.set(this.getChannelData(channel).subarray(bufferOffset, bufferOffset + destination.length))
  }

  copyToChannel(source: Float32Array, channel: number, bufferOffset = 0) {
    this.getChannelData(channel).set(source, bufferOffset)
  }

  getChannelData(channel: number) {
    const data = this.channels[channel]

    if (!data) throw new Error("Missing channel")

    return data
  }
}

const sampled = (value: AudioBuffer): SampledInstrumentBuffer => ({ buffer: value, sourceStartFrame: 0 })

class TestOfflineAudioContext {
  static decodeCalls = 0
  readonly sampleRate: number

  constructor(_channels: number, _length: number, sampleRate: number) {
    this.sampleRate = sampleRate
  }

  createBuffer(_channels: number, _length: number, _sampleRate: number) {
    return new TestDecodedAudioBuffer()
  }

  async decodeAudioData(_data: ArrayBuffer) {
    TestOfflineAudioContext.decodeCalls += 1

    return new TestDecodedAudioBuffer()
  }
}

const createStemSpoolProbe = (events: string[]) => {
  let removed = 0
  const source = new TestDecodedAudioBuffer(4, 44_100, 2)

  const session: nativeOfflinePcmSpool.NativeOfflinePcmSpoolSession = {
    append: async () => {
      events.push("append")
    },
    finalize: async () => ({
      sessionId: "stem-probe",
      sampleRate: 44_100,
      channelCount: 2,
      totalFrames: 4,
      byteLength: 32,
      samplePeak: 0,
    }),
    replay: async function* () {
      events.push("replay")
      yield source
    },
    remove: async () => {
      removed += 1
      events.push("remove")
    },
    abort: async () => undefined,
  }

  return { session, removed: () => removed }
}

const runStemSpoolProbe = async (input: {
  events: string[]
  controller: AbortController
  failEncoding?: boolean
  cancelEncoding?: boolean
  projectName?: string
  fileNames?: string[]
}) => {
  const probe = createStemSpoolProbe(input.events)

  const createSpool = spyOn(nativeOfflinePcmSpool, "createNativeOfflinePcmSpool").mockImplementation(() => ({
    createSession: async () => probe.session,
  }))

  const renderPortable = spyOn(exportMixdown, "renderPortableMixdownChunks").mockImplementation(async (_request, onChunk) => {
    await onChunk(0, 0, {
      frameCount: 4,
      planes: [new Float32Array(4), new Float32Array(4)],
    }, 4)

    return {
      frameCount: 4,
      latencyFrames: 0,
      sampleRate: 44_100,
      numberOfChannels: 2,
      cleanup: async () => undefined,
    }
  })

  let encodes = 0

  const encode = spyOn(exportMixdown, "encodeAudioChunks").mockImplementation(async (chunks) => {
    for await (const _chunk of chunks) input.events.push(`encode-${encodes}`)
    encodes += 1

    if (input.cancelEncoding) {
      input.controller.abort()
      input.controller.signal.throwIfAborted()
    }

    if (input.failEncoding) throw new Error("encoder failed")

    return {
      blob: undefined,
      format: "wav",
      durationSec: 4 / 44_100,
      sampleRate: 44_100,
      sizeBytes: 8,
    }
  })

  try {
    const outcome = await runStemExport({
      getTracks: () => [{
        id: "track-spool",
        name: "Spool",
        volume: 1,
        clips: [{
          id: "clip-spool",
          name: "Spool clip",
          color: "#fff",
          startSec: 0,
          duration: 4 / 44_100,
          sourceAssetKey: "asset:spool",
          sourceDurationSec: 4 / 44_100,
          sourceSampleRate: 44_100,
          sourceChannelCount: 2,
        }],
      }],
      bpm: 120,
      projectGeneration: 1,
      masterVolume: 1,
      range: { mode: "whole" },
      formats: ["wav", "flac"],
      render,
      encoding,
      projectId: undefined,
      projectName: input.projectName,
      userId: undefined,
      sidechainRoutes: [],
      loadCapturedClipBuffer: async () => undefined,
      resolveAudioSource: async () => {
        throw new Error("mock portable renderer must not resolve source pages")
      },
      signal: input.controller.signal,
      outputTargets: {
        resourceLimits: desktopLimits,
        async createMixdownTarget() {
          throw new Error("unexpected mixdown target")
        },
        async createStemTarget() {
          return {
            openFile: async (name) => {
              input.fileNames?.push(name)

              return {
                name,
                target: {
                  mode: "stream",
                  writable: new WritableStream<StreamTargetChunk>(),
                },
                commit: async () => ({ byteLength: 8 }),
                abort: async () => {
                  input.events.push("abort")
                },
              }
            },
          }
        },
      },
      renderStateSnapshot,
      stemSelection: "all-tracks",
      stemMode: "dry-source",
    })

    return { outcome, removed: probe.removed() }
  } finally {
    encode.mockRestore()
    renderPortable.mockRestore()
    createSpool.mockRestore()
  }
}

test("multi-format stems replay their lazy spool before removing it after every format", async () => {
  const events: string[] = []
  const result = await runStemSpoolProbe({ events, controller: new AbortController() })

  expect(result.outcome.type).toBe("success")
  expect(events.filter((event) => event === "replay")).toHaveLength(3)
  expect(events.filter((event) => event.startsWith("encode-"))).toEqual(["encode-0", "encode-1"])
  expect(events.at(-1)).toBe("remove")
  expect(result.removed).toBe(1)
})

test("stem files are named after the project and their track", async () => {
  const fileNames: string[] = []
  const result = await runStemSpoolProbe({ events: [], controller: new AbortController(), projectName: "My Song", fileNames })

  expect(result.outcome.type).toBe("success")
  expect(fileNames).toEqual(["My Song - Spool.wav", "My Song - Spool.flac"])
})

test("a local mixdown proposes the project name and is listed in the project's export history", async () => {
  const project = await createLocalProject("My Song")
  const file = captureEncodedFile()
  let proposedName = ""
  const openedNames: string[] = []

  try {
    const outcome = await runTimelineExport({
      ...alignMixdownInput,
      nativeRendererRequired: true,
      projectId: project.id,
      projectName: "My Song",
      getTracks: () => [alignTrack("track-align")],
      renderStateSnapshot,
      createBuffer: (channels, frames, sampleRate) => new TestDecodedAudioBuffer(frames, sampleRate, channels),
      nativeOfflinePcmRenderer: async (plan) => createImpulseSpool(plan.totalFrames, IMPULSE_FRAME),
      outputTargets: {
        resourceLimits: desktopLimits,
        async createMixdownTarget(input) {
          proposedName = input.firstFileName

          return {
            openFile: async (name) => {
              openedNames.push(name)

              return {
                name,
                target: { mode: "stream", writable: new WritableStream<StreamTargetChunk>() },
                commit: async () => ({ byteLength: 8 }),
                abort: async () => undefined,
              }
            },
            saveBuffer: async () => {
              throw new Error("unexpected buffered save")
            },
          }
        },
        async createStemTarget() {
          throw new Error("unexpected stem target")
        },
      },
    })

    expect(outcome.type).toBe("success")
    expect((await listLocalExportMetadata(project.id)).map((row) => row.name)).toEqual(openedNames)
    expect(proposedName).toBe("My Song.wav")
    expect(openedNames).toEqual(["My Song.wav"])
  } finally {
    file.restore()
    await deleteLocalProject(project.id)
  }
})

test("stem encoder failure and cancellation each remove their lazy spool once", async () => {
  const modes: readonly ("failure" | "cancel")[] = ["failure", "cancel"]

  for (const mode of modes) {
    const events: string[] = []

    const result = await runStemSpoolProbe({
      events,
      controller: new AbortController(),
      failEncoding: mode === "failure",
      cancelEncoding: mode === "cancel",
    })

    expect(result.outcome.type).toBe(mode === "cancel" ? "canceled" : "error")
    expect(events.filter((event) => event === "remove")).toHaveLength(1)
    expect(events.filter((event) => event === "abort")).toHaveLength(1)
    expect(result.removed).toBe(1)
  }
})

test("instrument export preload reads local-asset bytes with the project context", async () => {
  const originalStorage = Object.getOwnPropertyDescriptor(navigator, "storage")
  const originalOfflineAudioContext = Object.getOwnPropertyDescriptor(globalThis, "OfflineAudioContext")
  const originalFetch = globalThis.fetch
  const files = new Map<string, File>()

  const assets = {
    getFileHandle: async (name: string) => ({
      createWritable: async () => {
        const chunks: Uint8Array[] = []

        return {
          write: async (chunk: Uint8Array) => {
            chunks.push(chunk)
          },
          close: async () => {
            const bytes = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.byteLength, 0))
            let offset = 0

            for (const chunk of chunks) {
              bytes.set(chunk, offset)
              offset += chunk.byteLength
            }

            files.set(name, new File([bytes], name))
          },
          abort: async () => undefined,
        }
      },
      getFile: async () => {
        const file = files.get(name)

        if (!file) throw new Error(`Missing retained file ${name}`)

        return file
      },
    }),
  }

  const root = {
    getDirectoryHandle: async (name: string) => name === "assets" ? assets : root,
    // Mirrors FileSystemDirectoryHandle.resolve: [] for the same entry, null when unrelated.
    resolve: async (other: FileSystemDirectoryHandle) => other === root ? [] : null,
  }

  Object.defineProperty(navigator, "storage", {
    configurable: true,
    value: { getDirectory: async () => root },
  })
  Object.defineProperty(globalThis, "OfflineAudioContext", {
    configurable: true,
    value: TestOfflineAudioContext,
  })
  const fetchCalls: string[] = []
  TestOfflineAudioContext.decodeCalls = 0
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL, _init?: RequestInit) => {
    fetchCalls.push(String(input))

    return new Response(createSilentWav(), { status: 200 })
  }, { preconnect: originalFetch.preconnect })

  const project = await createLocalProject(`Export ${crypto.randomUUID()}`)
  const file = new File([createSilentWav()], "sample.wav", { type: "audio/wav" })
  const asset = await createLocalAsset({ projectId: project.id, file })
  const drumRack = createDefaultDrumRackParams()
  const firstPad = drumRack.pads[0]

  if (!firstPad) throw new Error("Expected a default drum-rack pad.")
  const instrumentKind = "drum-rack" as const
  const sampleSourceKind = "upload" as const

  const fx: ExportFx = {
    trackFx: {
      "track-local": {
        instances: [],
        instrument: {
          kind: instrumentKind,
          instanceId: "instrument-local",
          params: {
            ...drumRack,
            pads: [{
              ...firstPad,
              sample: {
                assetKey: asset.id,
                url: `local-asset:${asset.id}`,
                sourceKind: sampleSourceKind,
                source: { durationSec: 1, sampleRate: 48_000, channelCount: 2 },
              },
            }, ...drumRack.pads.slice(1)],
          },
        },
      },
    },
    masterFxInstances: [],
    masterVolume: 1,
  }

  try {
    await loadInstrumentExportBuffers(fx, new AbortController().signal, undefined, project.id)
    expect(fx.trackFx?.["track-local"]?.drumRackBuffers?.get(firstPad.id)?.buffer).toBeDefined()
    expect(fetchCalls).toEqual([])
    expect(TestOfflineAudioContext.decodeCalls).toBe(0)

    const entry = fx.trackFx?.["track-local"]

    if (!entry || entry.instrument?.kind !== "drum-rack") throw new Error("Expected the local drum-rack export entry.")
    const secondPad = entry.instrument.params.pads[1]

    if (!secondPad) throw new Error("Expected a second drum-rack pad.")
    const hydratedBuffer = new TestDecodedAudioBuffer()
    entry.instrument = {
      ...entry.instrument,
      params: {
        ...entry.instrument.params,
        pads: [{
          ...entry.instrument.params.pads[0],
          sample: {
            assetKey: asset.id,
            url: `local-asset:${asset.id}`,
            sourceKind: sampleSourceKind,
            source: { durationSec: 1, sampleRate: 48_000, channelCount: 2 },
          },
        }, {
          ...secondPad,
          sample: {
            assetKey: "asset:missing",
            url: "https://samples.example/missing.wav",
            sourceKind: "url",
            source: { durationSec: 1, sampleRate: 48_000, channelCount: 2 },
          },
        }, ...entry.instrument.params.pads.slice(2)],
      },
    }
    const hydratedSample = entry.instrument.params.pads[0]?.sample

    if (!hydratedSample) throw new Error("Expected a hydrated sample.")
    entry.drumRackBuffers = new Map([[
      firstPad.id,
      {
        ...sampled(hydratedBuffer),
        sourceIdentity: sampledInstrumentRegionIdentity(
          hydratedSample,
          sampledInstrumentRegion(hydratedSample.source, 0, hydratedSample.source.durationSec),
        ),
      },
    ]])
    await deleteLocalAsset(project.id, asset.id)
    await loadInstrumentExportBuffers(fx, new AbortController().signal, undefined, project.id)
    expect(entry.drumRackBuffers?.get(firstPad.id)?.buffer).toBe(hydratedBuffer)
    expect(entry.drumRackBuffers?.get(secondPad.id)?.buffer).toBeDefined()
    expect(fetchCalls).toEqual(["https://samples.example/missing.wav"])
    expect(TestOfflineAudioContext.decodeCalls).toBe(0)

    // Other engine suites install minimal global AudioBuffer stand-ins. Native
    // descriptors need real duration/dimensions, so supply this fixture's exact
    // regional buffer instead of depending on that process-global constructor.
    const secondSample = entry.instrument.params.pads[1]?.sample

    if (!secondSample) throw new Error('Expected the second sample.')
    const nativeBuffers = new Map(entry.drumRackBuffers)
    nativeBuffers.set(secondPad.id, {
      buffer: new TestDecodedAudioBuffer(), sourceStartFrame: 0,
      sourceIdentity: sampledInstrumentRegionIdentity(secondSample, sampledInstrumentRegion(secondSample.source, 0, 1)),
    })
    entry.drumRackBuffers = nativeBuffers

    for (const mode of ['failure', 'cancel']) {
      let nativeAssetCount = 0
      const nativeBudget = createSampledInstrumentRegionBudget(16 * 1024 ** 2)
      const nativeScope = nativeBudget.createScope('native-export')
      const controller = new AbortController()

      const nativeOutcome = await runTimelineExport({
        nativeRendererRequired: true,
        getTracks: () => [{
          id: "track-local",
          name: "Local instrument",
          volume: 1,
          kind: "instrument",
          clips: [],
        }],
        bpm: 120,
        projectGeneration: 1,
        getProjectGeneration: () => 1,
        masterVolume: 1,
        range: { mode: "custom", startSec: 0, endSec: 1 },
        formats: ["wav"],
        render,
        encoding,
        projectId: project.id,
        userId: "user-1",
        sidechainRoutes: [],
        loadCapturedClipBuffer: async () => undefined,
        signal: controller.signal,
        sampledInstrumentRegionScope: nativeScope,
        outputTargets: {
          resourceLimits: desktopLimits,
          async createMixdownTarget() {
            return {
              openFile: async () => { throw new Error('Failed/canceled native rendering must not open an output file.') },
              saveBuffer: async () => { throw new Error('Failed/canceled native rendering must not save output.') },
            }
          },
          async createStemTarget() {
            throw new Error("unexpected stem target")
          },
        },
        renderStateSnapshot: {
          fx,
          automationEnvelopes: [],
        },
        nativeOfflinePcmRenderer: async (plan, signal, _progress, providePage) => {
          nativeAssetCount = plan.assets.length
          const asset = plan.mappedAssets?.[0]

          if (!asset || !providePage) throw new Error('Expected instrument-only mapped provider.')
          expect(asset.ranges).toEqual([{ startFrame: 0, frameCount: hydratedBuffer.length }])

          if (mode === 'cancel') controller.abort()
          const page = await providePage({ asset, startFrame: 0, frameCount: 16_384, signal })
          expect(page.planarPcm.byteLength).toBe(16_384 * 2 * 4)
          throw new NativeOfflineRenderError("render reached with the captured sampled buffer")
        },
      })

      expect(nativeOutcome).toEqual(mode === 'cancel' ? { type: 'canceled', outputs: [] } : {
        type: "error",
        message: "render reached with the captured sampled buffer",
        failureOwner: "native",
        outputs: [],
      })
      expect(nativeAssetCount).toBe(0)
      expect(nativeBudget.totalBytes()).toBe(0)
    }

    expect(fetchCalls).toEqual(["https://samples.example/missing.wav"])
    expect(TestOfflineAudioContext.decodeCalls).toBe(0)
  } finally {
    globalThis.fetch = originalFetch

    if (originalStorage) Object.defineProperty(navigator, "storage", originalStorage)
    else Reflect.deleteProperty(navigator, "storage")

    if (originalOfflineAudioContext) Object.defineProperty(globalThis, "OfflineAudioContext", originalOfflineAudioContext)
    else Reflect.deleteProperty(globalThis, "OfflineAudioContext")
    await deleteLocalProject(project.id)
  }
})

test("instrument export reuses leased buffers at the exact cap and reserves only missing regions", async () => {
  const source = { durationSec: 1, sampleRate: 48_000, channelCount: 2 }

  const firstSample = {
    assetKey: "asset:leased",
    url: "https://samples.example/leased.wav",
    sourceKind: "url" as const,
    source,
  }

  const secondSample = {
    assetKey: "asset:missing",
    url: "https://samples.example/missing.wav",
    sourceKind: "url" as const,
    source,
  }

  const firstZone = {
    id: "zone-leased",
    sample: firstSample,
    keyLow: 0,
    keyHigh: 127,
    velocityLow: 1,
    velocityHigh: 127,
    rootNote: 60,
    tuneCents: 0,
    gain: 1,
    pan: 0,
    roundRobinGroup: 0,
    roundRobinIndex: 0,
    playbackMode: "one-shot" as const,
    startSec: 0,
    crossfadeSec: 0,
    chokeGroup: 0, envelopeMode: 'gate' as const,
  }

  const secondZone = { ...firstZone, id: "zone-missing", sample: secondSample }

  const bytes = sampledInstrumentRegionBytes(
    sampledInstrumentRegion(source, 0, source.durationSec),
    source.channelCount,
  )

  const leasedBuffer = new TestDecodedAudioBuffer(48_000, 48_000, 2)

  const identity = sampledInstrumentRegionIdentity(
    firstSample,
    sampledInstrumentRegion(source, 0, source.durationSec),
  )

  const exactCapBudget = createSampledInstrumentRegionBudget(bytes)
  const exactCapScope = exactCapBudget.createScope("exact-cap")
  const leased = exactCapScope.lease([{ key: identity, buffer: leasedBuffer, bytes }])

  const exactCapFx: ExportFx = {
    trackFx: {
      "track-exact-cap": {
        instances: [],
        instrument: {
          kind: "sampler",
          instanceId: "sampler-exact-cap",
          params: { ...createDefaultSamplerParams(), zones: [firstZone] },
        },
        samplerBuffers: new Map([[
          firstZone.id,
          { buffer: leasedBuffer, sourceStartFrame: 0, sourceIdentity: identity },
        ]]),
      },
    },
    masterFxInstances: [],
    masterVolume: 1,
  }

  await loadInstrumentExportBuffers(
    exactCapFx,
    new AbortController().signal,
    undefined,
    undefined,
    exactCapScope,
  )
  expect(exactCapBudget.totalBytes()).toBe(bytes)
  expect(exactCapFx.trackFx?.["track-exact-cap"]?.samplerBuffers?.get(firstZone.id)?.buffer).toBe(leasedBuffer)
  leased.release()
  exactCapScope.release()
  expect(exactCapBudget.totalBytes()).toBe(0)

  const originalFetch = globalThis.fetch
  const offlineAudioContextDescriptor = Object.getOwnPropertyDescriptor(globalThis, "OfflineAudioContext")
  const fetchDescriptor = Object.getOwnPropertyDescriptor(globalThis, "fetch")
  const mixedBudget = createSampledInstrumentRegionBudget(bytes * 2)
  const mixedScope = mixedBudget.createScope("mixed")
  const mixedLease = mixedScope.lease([{ key: identity, buffer: leasedBuffer, bytes }])

  const mixedFx: ExportFx = {
    trackFx: {
      "track-mixed": {
        instances: [],
        instrument: {
          kind: "sampler",
          instanceId: "sampler-mixed",
          params: { ...createDefaultSamplerParams(), zones: [firstZone, secondZone] },
        },
        samplerBuffers: new Map([[
          firstZone.id,
          { buffer: leasedBuffer, sourceStartFrame: 0, sourceIdentity: identity },
        ]]),
      },
    },
    masterFxInstances: [],
    masterVolume: 1,
  }

  Object.defineProperty(globalThis, "OfflineAudioContext", {
    configurable: true,
    value: TestOfflineAudioContext,
  })
  globalThis.fetch = Object.assign(async () => new Response(createSilentWav(2, 48_000)), {
    preconnect: originalFetch.preconnect,
  })

  try {
    await loadInstrumentExportBuffers(
      mixedFx,
      new AbortController().signal,
      undefined,
      undefined,
      mixedScope,
    )
    expect(mixedBudget.totalBytes()).toBe(bytes * 2)
    expect(mixedFx.trackFx?.["track-mixed"]?.samplerBuffers?.get(firstZone.id)?.buffer).toBe(leasedBuffer)
    expect(mixedFx.trackFx?.["track-mixed"]?.samplerBuffers?.get(secondZone.id)?.buffer).toBeDefined()
  } finally {
    mixedLease.release()
    mixedScope.release()

    if (offlineAudioContextDescriptor) Object.defineProperty(globalThis, "OfflineAudioContext", offlineAudioContextDescriptor)
    else Reflect.deleteProperty(globalThis, "OfflineAudioContext")

    if (fetchDescriptor) Object.defineProperty(globalThis, "fetch", fetchDescriptor)
    else Reflect.deleteProperty(globalThis, "fetch")
  }

  expect(mixedBudget.totalBytes()).toBe(0)
})

test("granular export charges its decoded buffer and worklet PCM mirror at the exact cap", async () => {
  const source = { durationSec: 1, sampleRate: 48_000, channelCount: 2 }

  const sample = {
    assetKey: "asset:granular-exact",
    url: "https://samples.example/granular-exact.wav",
    sourceKind: "url" as const,
    source,
  }

  const zone = {
    id: "zone-granular-exact",
    sample,
    keyLow: 0,
    keyHigh: 127,
    velocityLow: 1,
    velocityHigh: 127,
    rootNote: 60,
    tuneCents: 0,
    gain: 1,
    pan: 0,
    roundRobinGroup: 0,
    roundRobinIndex: 0,
    playbackMode: "one-shot" as const,
    startSec: 0,
    crossfadeSec: 0,
    chokeGroup: 0, envelopeMode: 'gate' as const,
  }

  const buffer = new TestDecodedAudioBuffer(48_000, 48_000, 2)
  const region = sampledInstrumentRegion(source, 0, source.durationSec)
  const decodedBytes = sampledInstrumentRegionBytes(region, source.channelCount)
  const identity = sampledInstrumentRegionIdentity(sample, region)
  const budget = createSampledInstrumentRegionBudget(decodedBytes * 2)
  const scope = budget.createScope("granular-exact")

  const fx: ExportFx = {
    trackFx: {
      "track-granular-exact": {
        instances: [],
        instrument: {
          kind: "granular",
          instanceId: "granular-exact",
          params: { ...createDefaultGranularParams(), zone },
        },
        granularBuffer: { assetKey: identity, buffer, sourceStartFrame: 0, sourceIdentity: identity },
      },
    },
    masterFxInstances: [],
    masterVolume: 1,
  }

  try {
    await loadInstrumentExportBuffers(fx, new AbortController().signal, undefined, undefined, scope)
    expect(budget.totalBytes()).toBe(decodedBytes * 2)
  } finally {
    scope.release()
  }

  expect(budget.totalBytes()).toBe(0)
})

test("native export accounts shared live PCM plus distinct offline mappings and preserves live leases on pressure", async () => {
  const buffer = new TestDecodedAudioBuffer(8 * 48_000)

  const sample: SamplerZone['sample'] = {
    assetKey: 'native-overlap', url: 'https://example.test/native.wav', sourceKind: 'url',
    source: { durationSec: 8, sampleRate: 48_000, channelCount: 2 },
  }

  const zone: SamplerZone = {
    id: 'zone', sample, keyLow: 0, keyHigh: 127, velocityLow: 1, velocityHigh: 127, rootNote: 60,
    tuneCents: 0, gain: 1, pan: 0, roundRobinGroup: 0, roundRobinIndex: 0,
    playbackMode: 'one-shot', startSec: 0, crossfadeSec: 0, chokeGroup: 0, envelopeMode: 'gate' as const,
  }

  const identity = sampledInstrumentRegionIdentity(sample, sampledInstrumentRegion(sample.source, 0, 8))
  const bytes = buffer.length * 2 * 4
  const liveMapping = bytes
  const exportCharges: number[] = []

  const runExport = async (capacity: number) => {
    exportCharges.length = 0
    const budget = createSampledInstrumentRegionBudget(capacity)
    const live = budget.createScope('live')
    live.lease([{ key: identity, buffer, bytes }], true)
    live.set('native-live', liveMapping, () => { throw new Error('Audible mapping was evicted.') })
    const scope = budget.createScope('export')

    // The export's mapping and staging charges are read off the scope it allocates through.
    const recordingScope = {
      ...scope,
      set: (key: string, charge: number, onEvict: () => void, physical?: AudioBuffer) => {
        if (key.startsWith('native-export-')) exportCharges.push(charge)
        scope.set(key, charge, onEvict, physical)
      },
    }

    const fx: ExportFx = {
      masterFxInstances: [], masterVolume: 1,
      trackFx: { instrument: {
        instances: [], instrument: { kind: 'granular', instanceId: 'granular', params: { ...createDefaultGranularParams(), zone } },
        granularBuffer: { assetKey: identity, buffer, sourceStartFrame: 0, sourceIdentity: identity },
      } },
    }

    let failure: unknown
    let held: number | undefined

    try {
      await loadInstrumentExportBuffers(fx, new AbortController().signal, undefined, undefined, recordingScope, nativeInstrumentExportMemory)
      held = budget.totalBytes()
    } catch (error) {
      failure = error
    } finally {
      scope.release()
    }

    const afterExport = budget.totalBytes()
    const liveStillLeased = live.isLeased(buffer)
    live.release()

    return { failure, held, afterExport, liveStillLeased, afterLive: budget.totalBytes() }
  }

  const measured = await runExport(1024 ** 4)
  const exportCharge = exportCharges.reduce((sum, charge) => sum + charge, 0)
  expect(exportCharges.length).toBeGreaterThan(1)
  expect(measured.held).toBe(bytes + liveMapping + exportCharge)
  const capacity = bytes + liveMapping + exportCharge
  const exact = await runExport(capacity)
  expect(exact).toMatchObject({ failure: undefined, held: capacity, afterExport: bytes + liveMapping, liveStillLeased: true, afterLive: 0 })
  const pressured = await runExport(capacity - 1)
  expect(pressured.failure).toBeInstanceOf(Error)
  expect(String(pressured.failure)).toContain('Not enough sample memory to export')
  expect(pressured).toMatchObject({ held: undefined, afterExport: bytes + liveMapping, liveStillLeased: true, afterLive: 0 })
})

test("shared sampler and granular export consumers charge one physical region at the granular weight", async () => {
  const source = { durationSec: 1, sampleRate: 48_000, channelCount: 2 }

  const sample = {
    assetKey: "asset:shared-granular",
    url: "https://samples.example/shared-granular.wav",
    sourceKind: "url" as const,
    source,
  }

  const zone = {
    id: "zone-shared-granular",
    sample,
    keyLow: 0,
    keyHigh: 127,
    velocityLow: 1,
    velocityHigh: 127,
    rootNote: 60,
    tuneCents: 0,
    gain: 1,
    pan: 0,
    roundRobinGroup: 0,
    roundRobinIndex: 0,
    playbackMode: "one-shot" as const,
    startSec: 0,
    crossfadeSec: 0,
    chokeGroup: 0, envelopeMode: 'gate' as const,
  }

  const buffer = new TestDecodedAudioBuffer(48_000, 48_000, 2)
  const region = sampledInstrumentRegion(source, 0, source.durationSec)
  const decodedBytes = sampledInstrumentRegionBytes(region, source.channelCount)
  const identity = sampledInstrumentRegionIdentity(sample, region)
  const budget = createSampledInstrumentRegionBudget(decodedBytes * 2)
  const scope = budget.createScope("shared-granular")

  const fx: ExportFx = {
    trackFx: {
      "track-shared-sampler": {
        instances: [],
        instrument: {
          kind: "sampler",
          instanceId: "sampler-shared",
          params: { ...createDefaultSamplerParams(), zones: [zone] },
        },
        samplerBuffers: new Map([[zone.id, { buffer, sourceStartFrame: 0, sourceIdentity: identity }]]),
      },
      "track-shared-granular": {
        instances: [],
        instrument: {
          kind: "granular",
          instanceId: "granular-shared",
          params: { ...createDefaultGranularParams(), zone },
        },
        granularBuffer: { assetKey: identity, buffer, sourceStartFrame: 0, sourceIdentity: identity },
      },
    },
    masterFxInstances: [],
    masterVolume: 1,
  }

  try {
    await loadInstrumentExportBuffers(fx, new AbortController().signal, undefined, undefined, scope)
    expect(budget.totalBytes()).toBe(decodedBytes * 2)
    expect(fx.trackFx?.["track-shared-sampler"]?.samplerBuffers?.get(zone.id)?.buffer).toBe(buffer)
    expect(fx.trackFx?.["track-shared-granular"]?.granularBuffer?.buffer).toBe(buffer)
  } finally {
    scope.release()
  }

  expect(budget.totalBytes()).toBe(0)
})

test("native export prepares Stretch after hydration as a mapped artifact", async () => {
  const originalAudioBuffer = Object.getOwnPropertyDescriptor(globalThis, "AudioBuffer")

  let preparedAsset: {
    sampleRateHz: number
    frameCount: number
    preparedStretchArtifactId: string | undefined
  } | undefined

  const source = new TestDecodedAudioBuffer()

  try {
    const outcome = await runTimelineExport({
      nativeRendererRequired: true,
      getTracks: () => [{
        id: "track-stretch",
        name: "Stretch",
        volume: 1,
        clips: [{
          id: "clip-stretch",
          name: "Stretch clip",
          color: "#fff",
          startSec: 0,
          duration: 1,
          sourceAssetKey: "asset:stretch",
          audioWarp: { enabled: true, mode: "stretch", sourceBpm: 120 },
          buffer: source,
        }],
      }],
      bpm: 120,
      projectGeneration: 7,
      getProjectGeneration: () => 7,
      masterVolume: 1,
      range: { mode: "whole" },
      formats: ["wav"],
      render,
      encoding,
      projectId: undefined,
      userId: undefined,
      sidechainRoutes: [],
      loadCapturedClipBuffer: async () => undefined,
      signal: new AbortController().signal,
      outputTargets: {
        resourceLimits: desktopLimits,
        async createMixdownTarget() {
          return {
            openFile: async () => undefined,
            saveBuffer: async () => ({ destination: "local", name: "unused.wav" }),
          }
        },
        async createStemTarget() {
          throw new Error("unexpected stem target")
        },
      },
      renderStateSnapshot,
      createBuffer: (channels, frames, sampleRate) => new TestDecodedAudioBuffer(frames, sampleRate, channels),
      nativeOfflinePcmRenderer: async (plan) => {
        const asset = plan.mappedAssets?.[0]

        if (asset) {
          preparedAsset = {
            sampleRateHz: asset.sampleRateHz,
            frameCount: asset.frameCount,
            preparedStretchArtifactId: asset.preparedStretchArtifactId,
          }
        }

        throw new NativeOfflineRenderError("stop after native Stretch planning")
      },
    })

    expect(outcome).toEqual({
      type: "error",
      message: "stop after native Stretch planning",
      failureOwner: "native",
      outputs: [],
    })
    expect(preparedAsset?.sampleRateHz).toBe(source.sampleRate)
    expect(preparedAsset?.frameCount).toBe(source.length)
    expect(preparedAsset?.preparedStretchArtifactId).toBeTruthy()
  } finally {
    if (originalAudioBuffer) Object.defineProperty(globalThis, "AudioBuffer", originalAudioBuffer)
    else Reflect.deleteProperty(globalThis, "AudioBuffer")
  }
})

test("native Stretch preparation hydrates first and surfaces structured diagnostics", async () => {
  const source = new TestDecodedAudioBuffer(48_000, 48_000, 3)

  const clip: RuntimeTrack["clips"][number] = {
    id: "clip-stretch-diagnostic",
    name: "Stretch clip",
    color: "#fff",
    startSec: 0,
    duration: 1,
    sourceAssetKey: "asset:stretch",
    audioWarp: { enabled: true, mode: "stretch", sourceBpm: 120 },
  }

  let hydrated = false
  let opened = false

  const outcome = await runTimelineExport({
    nativeRendererRequired: true,
    getTracks: () => [{
      id: "track-stretch-diagnostic",
      name: "Stretch",
      volume: 1,
      clips: [clip],
    }],
    bpm: 120,
    projectGeneration: 7,
    getProjectGeneration: () => 7,
    masterVolume: 1,
    range: { mode: "whole" },
    formats: ["wav"],
    render,
    encoding,
    projectId: undefined,
    userId: undefined,
    sidechainRoutes: [],
    loadCapturedClipBuffer: async (capturedClip) => {
      capturedClip.buffer = source
      hydrated = true
    },
    signal: new AbortController().signal,
    outputTargets: {
      resourceLimits: desktopLimits,
      async createMixdownTarget() {
        opened = true

        return {
          openFile: async () => undefined,
          saveBuffer: async () => ({ destination: "local", name: "unused.wav" }),
        }
      },
      async createStemTarget() {
        throw new Error("unexpected stem target")
      },
    },
    renderStateSnapshot,
    createBuffer: (channels, frames, sampleRate) => new TestDecodedAudioBuffer(frames, sampleRate, channels),
    nativeOfflinePcmRenderer: async () => {
      throw new Error("native renderer should not run")
    },
  })

  expect(hydrated).toBe(true)
  expect(opened).toBe(false)
  expect(outcome).toMatchObject({
    type: "error",
    message: "clip-stretch-diagnostic: only mono and stereo assets are supported.",
  })
})

test("native custom-range export ignores out-of-range Stretch preparation", async () => {
  const source = new TestDecodedAudioBuffer(48_000, 48_000, 2)
  let hydrated = false

  const outcome = await runTimelineExport({
    nativeRendererRequired: true,
    getTracks: () => [{
      id: "track-stretch-range",
      name: "Stretch range",
      volume: 1,
      clips: [{
        id: "clip-stretch-in-range",
        name: "In range",
        color: "#fff",
        startSec: 0,
        duration: 1,
        sourceAssetKey: "asset:in-range",
        audioWarp: { enabled: true, mode: "stretch", sourceBpm: 120 },
        buffer: source,
      }, {
        id: "clip-stretch-out-of-range",
        name: "Out of range",
        color: "#fff",
        startSec: 2,
        duration: 1,
        sourceAssetKey: "asset:out-of-range",
        audioWarp: { enabled: true, mode: "stretch", sourceBpm: 120 },
      }],
    }],
    bpm: 120,
    projectGeneration: 7,
    getProjectGeneration: () => 7,
    masterVolume: 1,
    range: { mode: "custom", startSec: 0, endSec: 1 },
    formats: ["wav"],
    render,
    encoding,
    projectId: undefined,
    userId: undefined,
    sidechainRoutes: [],
    loadCapturedClipBuffer: async (clip) => {
      hydrated = true
      clip.buffer = source
    },
    signal: new AbortController().signal,
    outputTargets: {
      resourceLimits: desktopLimits,
      async createMixdownTarget() {
        return {
          openFile: async () => undefined,
          saveBuffer: async () => ({ destination: "local", name: "unused.wav" }),
        }
      },
      async createStemTarget() {
        throw new Error("unexpected output target")
      },
    },
    renderStateSnapshot,
    createBuffer: (channels, frames, sampleRate) => new TestDecodedAudioBuffer(frames, sampleRate, channels),
    nativeOfflinePcmRenderer: async () => {
      throw new NativeOfflineRenderError("stop after native custom-range planning")
    },
  })

  expect(hydrated).toBeFalse()
  expect(outcome).toEqual({
    type: "error",
    message: "stop after native custom-range planning",
    failureOwner: "native",
    outputs: [],
  })
})

test("native Main mixdown reports metadata-only ordinary clips without a resolver", async () => {
  let loaderCalls = 0

  const outcome = await runTimelineExport({
    nativeRendererRequired: true,
    getTracks: () => [{
      id: "track-ordinary",
      name: "Ordinary",
      volume: 1,
      clips: [{
        id: "clip-ordinary",
        name: "Ordinary clip",
        color: "#fff",
        startSec: 0,
        duration: 1,
        sourceAssetKey: "asset:ordinary",
        sourceDurationSec: 9,
        sourceSampleRate: 48_000,
        sourceChannelCount: 2,
        buffer: null,
      }],
    }],
    bpm: 120,
    projectGeneration: 1,
    getProjectGeneration: () => 1,
    masterVolume: 1,
    range: { mode: "whole" },
    formats: ["wav"],
    render,
    encoding,
    projectId: "project:ordinary",
    userId: undefined,
    sidechainRoutes: [],
    loadCapturedClipBuffer: async () => {
      loaderCalls += 1
      throw new Error("ordinary clips must not require whole-buffer hydration")
    },
    signal: new AbortController().signal,
    outputTargets: {
      resourceLimits: desktopLimits,
      async createMixdownTarget() {
        return {
          openFile: async () => undefined,
          saveBuffer: async () => ({ destination: "local", name: "unused.wav" }),
        }
      },
      async createStemTarget() {
        throw new Error("unexpected stem target")
      },
    },
    renderStateSnapshot,
    nativeOfflinePcmRenderer: async () => {
      throw new NativeOfflineRenderError("native renderer should not run")
    },
  })

  expect(loaderCalls).toBe(0)
  expect(outcome).toEqual({
    type: "error",
    message: "Native export metadata-only mapped audio requires a PCM source resolver.",
    outputs: [],
  })
})

test("native export rejects a stale project generation after Stretch preparation", async () => {
  const source = new TestDecodedAudioBuffer(48_000, 48_000, 2)
  let generation = 7

  const outcome = await runTimelineExport({
    nativeRendererRequired: true,
    getTracks: () => {
      generation = 8

      return [{
        id: "track-stretch-stale",
        name: "Stretch",
        volume: 1,
        clips: [{
          id: "clip-stretch-stale",
          name: "Stretch clip",
          color: "#fff",
          startSec: 0,
          duration: 1,
          sourceAssetKey: "asset:stretch",
          audioWarp: { enabled: true, mode: "stretch", sourceBpm: 120 },
          buffer: source,
        }],
      }]
    },
    bpm: 120,
    projectGeneration: 7,
    getProjectGeneration: () => generation,
    masterVolume: 1,
    range: { mode: "whole" },
    formats: ["wav"],
    render: { ...render, sampleRate: 44_100 },
    encoding,
    projectId: undefined,
    userId: undefined,
    sidechainRoutes: [],
    loadCapturedClipBuffer: async () => undefined,
    signal: new AbortController().signal,
    outputTargets: {
      resourceLimits: desktopLimits,
      async createMixdownTarget() {
        throw new Error("unexpected output target")
      },
      async createStemTarget() {
        throw new Error("unexpected stem target")
      },
    },
    renderStateSnapshot,
    createBuffer: (channels, frames, sampleRate) => new TestDecodedAudioBuffer(frames, sampleRate, channels),
    nativeOfflinePcmRenderer: async () => {
      throw new Error("native renderer should not run")
    },
  })

  expect(outcome).toEqual({
    type: "error",
    message: "Project changed while preparing export.",
    outputs: [],
  })
})

const ALIGN_RATE = 44_100
const ALIGN_FRAMES = ALIGN_RATE / 2
const IMPULSE_SEC = 0.25
const IMPULSE_FRAME = Math.round(IMPULSE_SEC * ALIGN_RATE)

const createImpulseSpool = (totalFrames: number, impulseFrame: number): nativeOfflinePcmSpool.NativeOfflinePcmSpoolSession => {
  const planes = [new Float32Array(totalFrames), new Float32Array(totalFrames)]

  for (const plane of planes) plane[impulseFrame] = 0.5

  return {
    append: async () => undefined,
    finalize: async () => ({
      sessionId: "impulse",
      sampleRate: ALIGN_RATE,
      channelCount: 2,
      totalFrames,
      byteLength: totalFrames * 8,
      samplePeak: 0.5,
    }),
    replay: async function* (options = {}) {
      const start = options.startFrame ?? 0
      const end = options.endFrame ?? totalFrames
      const block = new TestDecodedAudioBuffer(end - start, ALIGN_RATE, 2)
      planes.forEach((plane, channel) => block.getChannelData(channel).set(plane.subarray(start, end)))
      yield block
    },
    remove: async () => undefined,
    abort: async () => undefined,
  }
}

const captureEncodedFile = () => {
  const encoded: { frames: number; impulseFrames: number[] }[] = []

  const encode = spyOn(exportMixdown, "encodeAudioChunks").mockImplementation(async (chunks) => {
    let frames = 0
    const impulseFrames: number[] = []

    for await (const chunk of chunks) {
      chunk.getChannelData(0).forEach((sample, frame) => {
        if (sample !== 0) impulseFrames.push(frames + frame)
      })
      frames += chunk.length
    }

    encoded.push({ frames, impulseFrames })

    return { blob: new Blob(), format: "wav", durationSec: frames / ALIGN_RATE, sampleRate: ALIGN_RATE, sizeBytes: 8 }
  })

  return { encoded, restore: () => encode.mockRestore() }
}

const alignTrack = (id: string): RuntimeTrack => ({
  id,
  name: id,
  volume: 1,
  clips: [{
    id: `clip-${id}`,
    name: id,
    color: "#fff",
    startSec: 0,
    duration: ALIGN_FRAMES / ALIGN_RATE,
    sourceAssetKey: `asset:${id}`,
    sourceDurationSec: ALIGN_FRAMES / ALIGN_RATE,
    sourceSampleRate: ALIGN_RATE,
    sourceChannelCount: 2,
    buffer: new TestDecodedAudioBuffer(ALIGN_FRAMES, ALIGN_RATE, 2),
  }],
})

const alignMixdownInput = {
  bpm: 120,
  projectGeneration: 1,
  getProjectGeneration: () => 1,
  masterVolume: 1,
  range: { mode: "whole" },
  formats: ["wav"],
  render,
  encoding,
  projectId: undefined,
  userId: undefined,
  sidechainRoutes: [],
  loadCapturedClipBuffer: async () => undefined,
  signal: new AbortController().signal,
  outputTargets: {
    resourceLimits: desktopLimits,
    async createMixdownTarget() {
      return {
        openFile: async () => undefined,
        saveBuffer: async () => ({ destination: "cloud", name: "mixdown.wav", url: "https://example.test/mixdown.wav" }),
      }
    },
    async createStemTarget() {
      throw new Error("unexpected stem target")
    },
  },
} satisfies Partial<Parameters<typeof runTimelineExport>[0]>

test("a native mixdown with graph latency starts on the timeline and keeps the range length", async () => {
  const limiterFrames = Math.ceil(3 * ALIGN_RATE / 1000)
  const file = captureEncodedFile()
  let renderedFrames = 0

  try {
    const outcome = await runTimelineExport({
      ...alignMixdownInput,
      nativeRendererRequired: true,
      getTracks: () => [alignTrack("track-align")],
      renderStateSnapshot: {
        ...renderStateSnapshot,
        fx: {
          trackFx: {},
          masterFxInstances: [{ id: "limiter", kind: "limiter", params: { version: 1, state: createDefaultLimiterParams() } }],
          masterVolume: 1,
        },
      },
      createBuffer: (channels, frames, sampleRate) => new TestDecodedAudioBuffer(frames, sampleRate, channels),
      nativeOfflinePcmRenderer: async (plan) => {
        renderedFrames = plan.totalFrames

        return createImpulseSpool(plan.totalFrames, limiterFrames + IMPULSE_FRAME)
      },
    })

    expect(outcome.type).toBe("success")
    expect(renderedFrames).toBe(ALIGN_FRAMES + limiterFrames)
    expect(file.encoded).toEqual([{ frames: ALIGN_FRAMES, impulseFrames: [IMPULSE_FRAME] }])
  } finally {
    file.restore()
  }
})

test("a native mixdown without graph latency renders and encodes the range unchanged", async () => {
  const file = captureEncodedFile()
  let renderedFrames = 0

  try {
    const outcome = await runTimelineExport({
      ...alignMixdownInput,
      nativeRendererRequired: true,
      getTracks: () => [alignTrack("track-align")],
      renderStateSnapshot,
      createBuffer: (channels, frames, sampleRate) => new TestDecodedAudioBuffer(frames, sampleRate, channels),
      nativeOfflinePcmRenderer: async (plan) => {
        renderedFrames = plan.totalFrames

        return createImpulseSpool(plan.totalFrames, IMPULSE_FRAME)
      },
    })

    expect(outcome.type).toBe("success")
    expect(renderedFrames).toBe(ALIGN_FRAMES)
    expect(file.encoded).toEqual([{ frames: ALIGN_FRAMES, impulseFrames: [IMPULSE_FRAME] }])
  } finally {
    file.restore()
  }
})

test("a portable mixdown spools the extra latency frames and encodes from the range start", async () => {
  const latencyFrames = 777
  const file = captureEncodedFile()
  const spoolSizes: number[] = []

  const createSpool = spyOn(nativeOfflinePcmSpool, "createNativeOfflinePcmSpool").mockImplementation(() => ({
    createSession: async ({ totalFrames }) => {
      spoolSizes.push(totalFrames)

      return createImpulseSpool(totalFrames, latencyFrames + IMPULSE_FRAME)
    },
  }))

  const renderPortable = spyOn(exportMixdown, "renderPortableMixdownChunks").mockImplementation(async (_request, onChunk) => {
    const frameCount = ALIGN_FRAMES + latencyFrames
    await onChunk(0, 0, { frameCount: 1, planes: [new Float32Array(1), new Float32Array(1)] }, frameCount)

    return { frameCount, latencyFrames, sampleRate: ALIGN_RATE, numberOfChannels: 2, cleanup: async () => undefined }
  })

  try {
    const outcome = await runTimelineExport({
      ...alignMixdownInput,
      getTracks: () => [alignTrack("track-align")],
      renderStateSnapshot,
      resolveAudioSource: async () => {
        throw new Error("mock portable renderer must not resolve source pages")
      },
    })

    expect(outcome.type).toBe("success")
    expect(spoolSizes).toEqual([ALIGN_FRAMES + latencyFrames])
    expect(file.encoded).toEqual([{ frames: ALIGN_FRAMES, impulseFrames: [IMPULSE_FRAME] }])
  } finally {
    renderPortable.mockRestore()
    createSpool.mockRestore()
    file.restore()
  }
})

test("a portable mixdown with automation and a sidechain route renders instead of reporting unavailable", async () => {
  const file = captureEncodedFile()
  const volumeTarget = { kind: "track", trackId: "track-align" } as const

  const volume = {
    id: "volume",
    projectId: "project",
    target: volumeTarget,
    targetKey: "track:track-align:volume",
    parameterId: "volume",
    enabled: true,
    points: [{ id: "a", timeSec: 0, value: 1, interpolation: "linear" as const }, { id: "b", timeSec: 0.5, value: 0.5, interpolation: "hold" as const }],
    updatedAt: 1,
  }

  const route = { sourceTrackId: "track-key", targetTrackId: "track-align", effectInstanceId: "comp" }
  const renderedRequests: Parameters<typeof exportMixdown.renderPortableMixdownChunks>[0][] = []

  const createSpool = spyOn(nativeOfflinePcmSpool, "createNativeOfflinePcmSpool").mockImplementation(() => ({
    createSession: async ({ totalFrames }) => createImpulseSpool(totalFrames, IMPULSE_FRAME),
  }))

  const renderPortable = spyOn(exportMixdown, "renderPortableMixdownChunks").mockImplementation(async (request, onChunk) => {
    renderedRequests.push(request)
    await onChunk(0, 0, { frameCount: 1, planes: [new Float32Array(1), new Float32Array(1)] }, ALIGN_FRAMES)

    return { frameCount: ALIGN_FRAMES, latencyFrames: 0, sampleRate: ALIGN_RATE, numberOfChannels: 2, cleanup: async () => undefined }
  })

  try {
    const outcome = await runTimelineExport({
      ...alignMixdownInput,
      sidechainRoutes: [route],
      getTracks: () => [alignTrack("track-align"), alignTrack("track-key")],
      renderStateSnapshot: { ...renderStateSnapshot, automationEnvelopes: [volume] },
      resolveAudioSource: async () => {
        throw new Error("mock portable renderer must not resolve source pages")
      },
    })

    expect(outcome.type).toBe("success")
    expect(renderedRequests).toHaveLength(1)
    expect(renderedRequests[0]?.automationEnvelopes).toEqual([volume])
    expect(renderedRequests[0]?.sidechainRoutes).toEqual([route])
  } finally {
    renderPortable.mockRestore()
    createSpool.mockRestore()
    file.restore()
  }
})

test("a portable mixdown and its stems pass the arpeggiated notes playback compiles to the renderer", async () => {
  const file = captureEncodedFile()

  const lead: RuntimeTrack = {
    id: "lead",
    name: "Lead",
    kind: "instrument",
    volume: 1,
    clips: [{
      id: "clip-lead",
      name: "Lead",
      color: "#fff",
      startSec: 0.3,
      duration: 1,
      midiOffsetBeats: 0.5,
      midi: { wave: "sine", notes: [{ id: "c", beat: 0, length: 4, pitch: 60, velocity: 0.8 }, { id: "g", beat: 0, length: 4, pitch: 67, velocity: 0.6 }] },
    }],
  }

  const arpFx: ExportFx = {
    ...renderStateSnapshot.fx,
    trackFx: { lead: {
      instances: [],
      arp: { ...createDefaultArpeggiatorParams(), rate: "1/8" as const, gate: 0.5 },
      instrument: { kind: "synth", instanceId: "synth:lead", params: createDefaultSynthParams() },
    } },
  }

  const arpState = { ...renderStateSnapshot, fx: arpFx }

  const expected = compileExportNoteEvents({
    tracks: [lead],
    fx: arpState.fx,
    bpm: 120,
    sampleRateHz: render.sampleRate,
    startSec: 0,
    endSec: 1.3,
  })

  const renderedRequests: Parameters<typeof exportMixdown.renderPortableMixdownChunks>[0][] = []

  const createSpool = spyOn(nativeOfflinePcmSpool, "createNativeOfflinePcmSpool").mockImplementation(() => ({
    createSession: async ({ totalFrames }) => createImpulseSpool(totalFrames, IMPULSE_FRAME),
  }))

  const renderPortable = spyOn(exportMixdown, "renderPortableMixdownChunks").mockImplementation(async (request, onChunk) => {
    renderedRequests.push(request)
    await onChunk(0, 0, { frameCount: 1, planes: [new Float32Array(1), new Float32Array(1)] }, ALIGN_FRAMES)

    return { frameCount: ALIGN_FRAMES, latencyFrames: 0, sampleRate: ALIGN_RATE, numberOfChannels: 2, cleanup: async () => undefined }
  })

  try {
    const mixdown = await runTimelineExport({
      ...alignMixdownInput,
      getTracks: () => [lead],
      renderStateSnapshot: arpState,
      resolveAudioSource: async () => {
        throw new Error("mock portable renderer must not resolve source pages")
      },
    })

    expect(mixdown.type).toBe("success")
    expect(expected.filter((note) => note.type === "note-on").length).toBeGreaterThan(4)
    expect(renderedRequests[0]?.instrumentNotes).toEqual(expected)
    expect(renderedRequests[0]?.instrumentNotes?.every((note) => note.target.trackId === "lead")).toBe(true)

    const stems = await runStemExport({
      ...alignMixdownInput,
      getTracks: () => [lead],
      renderStateSnapshot: arpState,
      resolveAudioSource: async () => {
        throw new Error("mock portable renderer must not resolve source pages")
      },
      outputTargets: {
        resourceLimits: desktopLimits,
        async createMixdownTarget() {
          throw new Error("unexpected mixdown target")
        },
        async createStemTarget() {
          return {
            openFile: async (name) => ({
              name,
              target: { mode: "stream", writable: new WritableStream<StreamTargetChunk>() },
              commit: async () => ({ byteLength: 8 }),
              abort: async () => undefined,
            }),
          }
        },
      },
      stemSelection: "all-tracks",
      stemMode: "dry-source",
    })

    expect(stems.type).toBe("success")
    expect(renderedRequests[1]?.instrumentNotes).toEqual(expected)
  } finally {
    renderPortable.mockRestore()
    createSpool.mockRestore()
    file.restore()
  }
})

test("each stem is aligned by the latency of its own graph", async () => {
  const latencyByTrack = new Map([["stem-a", 50], ["stem-b", 900]])
  const file = captureEncodedFile()
  let stemLatency = 0

  const createSpool = spyOn(nativeOfflinePcmSpool, "createNativeOfflinePcmSpool").mockImplementation(() => ({
    createSession: async ({ totalFrames }) => createImpulseSpool(totalFrames, stemLatency + IMPULSE_FRAME),
  }))

  const renderPortable = spyOn(exportMixdown, "renderPortableMixdownChunks").mockImplementation(async (request, onChunk) => {
    stemLatency = [...latencyByTrack].find(([id]) => request.trackIds?.has(id))?.[1] ?? 0
    const frameCount = ALIGN_FRAMES + stemLatency
    await onChunk(0, 0, { frameCount: 1, planes: [new Float32Array(1), new Float32Array(1)] }, frameCount)

    return { frameCount, latencyFrames: stemLatency, sampleRate: ALIGN_RATE, numberOfChannels: 2, cleanup: async () => undefined }
  })

  try {
    const outcome = await runStemExport({
      getTracks: () => [alignTrack("stem-a"), alignTrack("stem-b")],
      bpm: 120,
      projectGeneration: 1,
      masterVolume: 1,
      range: { mode: "whole" },
      formats: ["wav"],
      render,
      encoding,
      projectId: undefined,
      userId: undefined,
      sidechainRoutes: [],
      loadCapturedClipBuffer: async () => undefined,
      resolveAudioSource: async () => {
        throw new Error("mock portable renderer must not resolve source pages")
      },
      signal: new AbortController().signal,
      outputTargets: {
        resourceLimits: desktopLimits,
        async createMixdownTarget() {
          throw new Error("unexpected mixdown target")
        },
        async createStemTarget() {
          return {
            openFile: async (name) => ({
              name,
              target: { mode: "stream", writable: new WritableStream<StreamTargetChunk>() },
              commit: async () => ({ byteLength: 8 }),
              abort: async () => undefined,
            }),
          }
        },
      },
      renderStateSnapshot,
      stemSelection: "all-tracks",
      stemMode: "dry-source",
    })

    expect(outcome.type).toBe("success")
    expect(file.encoded).toEqual([
      { frames: ALIGN_FRAMES, impulseFrames: [IMPULSE_FRAME] },
      { frames: ALIGN_FRAMES, impulseFrames: [IMPULSE_FRAME] },
    ])
  } finally {
    renderPortable.mockRestore()
    createSpool.mockRestore()
    file.restore()
  }
})
