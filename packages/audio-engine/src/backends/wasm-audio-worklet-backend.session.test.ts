import { expect, test } from "bun:test"

import { audioCoreContractVersion, type AudioAssetRef, type AudioCoreGraphSnapshot } from "../../../audio-core-contract/src"
import { PortableWasmPlaybackSession } from "./wasm-audio-worklet-backend"
import { encodePortableGraphEnvelope } from "../native-host-wire"
import { outputMeterBlockBytes } from "../output-meter"
import {
  portableWasmProtocolVersion,
  type PortableWasmControlMessage,
  type PortableWasmStatusMessage,
} from "../portable-wasm-protocol"

type PortableRequest = Extract<PortableWasmControlMessage, { requestId: number }>

const responseFor = (message: PortableRequest): PortableWasmStatusMessage => {
  if (message.type === "prepare-graph") return { version: portableWasmProtocolVersion, type: "graph-prepared", requestId: message.requestId, revision: message.snapshot.revision, result: "prepared" }

  if (message.type === "publish-graph") return { version: portableWasmProtocolVersion, type: "graph-published", requestId: message.requestId, revision: message.revision, result: "published" }

  if (message.type === "register-asset") return { version: portableWasmProtocolVersion, type: "asset-registered", requestId: message.requestId, generation: message.generation, assetId: message.asset.assetId, result: "registered", handle: { slot: 0, generation: message.generation } }

  if (message.type === "install-schedule") return { version: portableWasmProtocolVersion, type: "schedule-installed", requestId: message.requestId, revision: message.schedule.revision, epoch: message.schedule.transportEpoch, result: "installed" }

  if (message.type === "schedule-sources") return { version: portableWasmProtocolVersion, type: "sources-scheduled", requestId: message.requestId, revision: message.revision, epoch: message.epoch, result: "scheduled" }

  if (message.type === "transport") return { version: portableWasmProtocolVersion, type: "transport-applied", requestId: message.requestId, epoch: message.epoch, result: "applied" }

  if (message.type === "processor-events") return { version: portableWasmProtocolVersion, type: "processor-events-applied", requestId: message.requestId, revision: message.revision, epoch: message.epoch, sequence: message.sequence, result: "applied" }

  if (message.type === "release-asset") return { version: portableWasmProtocolVersion, type: "asset-released", requestId: message.requestId, generation: message.generation, assetId: message.assetId, result: "released" }

  if (message.type === "register-paged-asset") return { version: portableWasmProtocolVersion, type: "paged-asset-registered", requestId: message.requestId, generation: message.generation, assetId: message.asset.assetId, result: "registered", handle: { slot: 0, generation: message.generation } }

  if (message.type === "write-asset-page") return { version: portableWasmProtocolVersion, type: "asset-page-written", requestId: message.requestId, generation: message.generation, assetId: message.assetId, pageIndex: message.pageIndex, result: "written" }

  if (message.type === "prepare-asset-range") return { version: portableWasmProtocolVersion, type: "asset-range-prepared", requestId: message.requestId, generation: message.generation, assetId: message.assetId, result: "prepared", preparationId: 1 }

  if (message.type === "schedule-prepared-sources") return { version: portableWasmProtocolVersion, type: "prepared-sources-scheduled", requestId: message.requestId, revision: message.revision, epoch: message.epoch, result: "scheduled" }

  if (message.type === "release-asset-preparation") return { version: portableWasmProtocolVersion, type: "asset-preparation-released", requestId: message.requestId, generation: message.generation, preparationId: message.preparationId, result: "released" }

  if (message.type === "trim-asset-pages") return { version: portableWasmProtocolVersion, type: "asset-pages-trimmed", requestId: message.requestId, generation: message.generation, assetId: message.assetId, firstPage: message.firstPage, pageCount: message.pageCount, result: "trimmed" }

  return { version: portableWasmProtocolVersion, type: "processor-automation-reenabled", requestId: message.requestId, revision: message.revision, epoch: message.epoch, result: "applied" }
}

const isPortableRequest = (message: PortableWasmControlMessage): message is PortableRequest =>
  "requestId" in message

const createSession = (
  reply = true,
  respond: (message: PortableRequest) => PortableWasmStatusMessage = responseFor,
  controlTimeoutMs?: number,
) => {
  const calls: string[] = []
  let handler: ((event: MessageEvent<PortableWasmStatusMessage>) => void) | null = null

  const node: AudioWorkletNode = Object.assign(Object.create(null), {
    port: {
      get onmessage() {
        return handler
      },
      set onmessage(next: ((event: MessageEvent<PortableWasmStatusMessage>) => void) | null) {
        handler = next
      },
      postMessage(message: PortableWasmControlMessage) {
        calls.push(message.type)
        const response = reply && isPortableRequest(message) ? respond(message) : undefined

        if (response) handler?.(new MessageEvent("message", { data: response }))
      },
      close() {},
    },
    onprocessorerror: null,
    connect() {},
    disconnect() {},
  })

  return { calls, node, session: new PortableWasmPlaybackSession(node, undefined, controlTimeoutMs) }
}

test("requires acknowledged portable preparation before marking playback active", async () => {
  const fixture = createSession()

  const snapshot: AudioCoreGraphSnapshot = {
    version: audioCoreContractVersion,
    revision: 1,
    contractHash: "test",
    masterNodeId: "master",
    edges: [],
    assets: [],
    nodes: [{
      id: "master",
      kind: "master",
      inputLayout: "stereo",
      outputLayout: "stereo",
      latencyFrames: 0,
      processorOrder: [],
    }],
  }

  const asset: AudioAssetRef = { version: audioCoreContractVersion, assetId: "asset", frameCount: 1, sampleRateHz: 48_000, channelCount: 1 }
  const pcm = { frameCount: 1, planes: [new Float32Array([0])] }

  await fixture.session.prepareGraph(snapshot)
  expect((await fixture.session.registerAsset(asset, pcm, 1)).status).toBe("registered")
  await fixture.session.publishGraph(1)
  await fixture.session.setTransport(1, false, 0)
  await fixture.session.installSchedule({
    revision: 1,
    transportEpoch: 1,
    sampleRateHz: 48_000,
    bpm: 120,
    timeOrigin: { timelineSec: 0, frame: 0 },
    events: [],
  })
  await fixture.session.scheduleSources(1, 1, [])
  await fixture.session.setTransport(1, true, 0)
  fixture.session.markActive()

  expect(fixture.calls).toEqual([
    "prepare-graph",
    "register-asset",
    "publish-graph",
    "transport",
    "install-schedule",
    "schedule-sources",
    "transport",
  ])
  expect(fixture.session.isActive).toBeTrue()
})

test("posts the project tempo to the worklet without a reply", () => {
  const fixture = createSession()
  fixture.session.setTempo(90)
  expect(fixture.calls).toEqual(["tempo"])
})

test("mutes and reports an active worklet fault", () => {
  const fixture = createSession()
  const faults: string[] = []
  fixture.session.markActive()
  fixture.session.onFault((error) => faults.push(error.message))
  fixture.node.port.onmessage?.(new MessageEvent("message", {
    data: { version: portableWasmProtocolVersion, type: "fault", code: "core-error" },
  }))

  expect(fixture.session.isActive).toBeFalse()
  expect(fixture.calls).toEqual(["dispose"])
  expect(faults).toEqual(["Portable audio-core AudioWorklet control request failed."])
})

test("routes requestless graph continuity notifications to telemetry listeners", () => {
  const fixture = createSession()
  const continuity: string[] = []
  fixture.session.onGraphContinuity((message) => continuity.push(`${message.revision}:${message.result}`))

  fixture.node.port.onmessage?.(new MessageEvent("message", {
    data: { version: 2, type: "graph-continuity", revision: 7, result: "fallback" },
  }))

  expect(continuity).toEqual(["7:fallback"])
})

test("rejects an unacknowledged schedule installation", async () => {
  const fixture = createSession(true, (message) => (
    message.type === "install-schedule"
      ? {
        version: portableWasmProtocolVersion,
        type: "schedule-installed",
        requestId: message.requestId,
        revision: message.schedule.revision,
        epoch: message.schedule.transportEpoch,
        result: "rejected",
      }
      : responseFor(message)
  ))

  await expect(fixture.session.installSchedule({
    revision: 1,
    transportEpoch: 1,
    sampleRateHz: 48_000,
    bpm: 120,
    timeOrigin: { timelineSec: 0, frame: 0 },
    events: [],
  })).rejects.toThrow("schedule-installed was rejected")

  expect(fixture.session.isActive).toBeFalse()
  expect(fixture.calls).toEqual(["install-schedule"])
})

test("bounds an unacknowledged portable preparation request", async () => {
  const fixture = createSession(false, responseFor, 5)
  await expect(fixture.session.prepareGraph({
    version: audioCoreContractVersion,
    revision: 1,
    contractHash: "test",
    masterNodeId: "master",
    edges: [],
    assets: [],
    nodes: [{
      id: "master",
      kind: "master",
      inputLayout: "stereo",
      outputLayout: "stereo",
      latencyFrames: 0,
      processorOrder: [],
    }],
  })).rejects.toThrow("timed out")

  expect(fixture.calls).toEqual(["prepare-graph", "dispose"])
})

// A framed publish waits for the render thread to reach its seam, so a stalled context is a late publication to cancel,
// not a fault of the session; every other request that times out still is.
test("a framed publish that times out is late and cancelled by revision, not a session fault", async () => {
  const fixture = createSession(false, responseFor, 5)
  const faults: string[] = []
  fixture.session.onFault((error) => faults.push(error.message))
  await expect(fixture.session.publishGraph(2, { requireContinuity: true, publicationFrame: 100 })).rejects.toThrow("graph-published was late")
  await expect(fixture.session.publishGraph(3, { requireContinuity: true })).rejects.toThrow("timed out")
  expect({ calls: fixture.calls, faults, active: fixture.session.isActive }).toEqual({
    calls: ["publish-graph", "cancel-publication", "publish-graph", "dispose"],
    faults: ["Portable playback control request timed out."],
    active: false,
  })
})

test("dispose rejects unresolved portable requests and closes the dispatcher", async () => {
  const fixture = createSession(false, responseFor, 1_000)

  const pending = fixture.session.prepareGraph({
    version: audioCoreContractVersion,
    revision: 1,
    contractHash: "test",
    masterNodeId: "master",
    edges: [],
    assets: [],
    nodes: [{
      id: "master",
      kind: "master",
      inputLayout: "stereo",
      outputLayout: "stereo",
      latencyFrames: 0,
      processorOrder: [],
    }],
  })

  fixture.session.dispose()

  await expect(pending).rejects.toThrow("disposed")
  expect(fixture.calls).toEqual(["prepare-graph", "dispose"])
  expect(fixture.node.port.onmessage).toBeNull()
})

test("B6f5 posts the graph envelope encoded on the main thread and the adoption continuity requirement", async () => {
  const posted: PortableWasmControlMessage[] = []
  const transfers: unknown[] = []
  let handler: ((event: MessageEvent<PortableWasmStatusMessage>) => void) | null = null

  const node: AudioWorkletNode = Object.assign(Object.create(null), {
    port: {
      get onmessage() { return handler },
      set onmessage(next: ((event: MessageEvent<PortableWasmStatusMessage>) => void) | null) { handler = next },
      postMessage(message: PortableWasmControlMessage, transfer?: unknown[]) {
        posted.push(message)
        transfers.push(transfer)

        if (isPortableRequest(message)) handler?.(new MessageEvent("message", { data: message.type === "publish-graph" && message.revision === 3
          ? { version: portableWasmProtocolVersion, type: "graph-published", requestId: message.requestId, revision: 3, result: "rejected" }
          : message.type === "publish-graph" && message.revision === 4
            ? { version: portableWasmProtocolVersion, type: "graph-published", requestId: message.requestId, revision: 4, result: "late" }
            : message.type === "publish-graph" && message.publicationFrame !== undefined
              ? { version: portableWasmProtocolVersion, type: "graph-published", requestId: message.requestId, revision: message.revision, result: "published" }
              : responseFor(message) }))
      },
      close() {},
    },
    onprocessorerror: null,
    connect() {},
    disconnect() {},
  })

  const session = new PortableWasmPlaybackSession(node)

  const snapshot: AudioCoreGraphSnapshot = {
    version: audioCoreContractVersion, revision: 2, contractHash: "test", masterNodeId: "master", edges: [], assets: [],
    nodes: [{ id: "master", kind: "master", inputLayout: "stereo", outputLayout: "stereo", latencyFrames: 0, processorOrder: [] }],
  }

  await session.prepareGraph(snapshot)
  await session.publishGraph(2, { requireContinuity: true })
  await expect(session.publishGraph(3, { requireContinuity: true })).rejects.toThrow("graph-published was rejected")
  await expect(session.publishGraph(4, { requireContinuity: true, publicationFrame: 100 })).rejects.toThrow("graph-published was late")
  await session.publishGraph(5, { requireContinuity: true, publicationFrame: 200 })
  const prepare = posted[0]
  expect(prepare?.type === "prepare-graph" ? [prepare.envelope, transfers[0]] : undefined)
    .toEqual([encodePortableGraphEnvelope(snapshot), [encodePortableGraphEnvelope(snapshot).buffer]])
  expect(posted.slice(1)).toEqual([
    { version: portableWasmProtocolVersion, type: "publish-graph", requestId: 2, revision: 2, requireContinuity: true },
    { version: portableWasmProtocolVersion, type: "publish-graph", requestId: 3, revision: 3, requireContinuity: true },
    { version: portableWasmProtocolVersion, type: "publish-graph", requestId: 4, revision: 4, requireContinuity: true, publicationFrame: 100 },
    { version: portableWasmProtocolVersion, type: "publish-graph", requestId: 5, revision: 5, requireContinuity: true, publicationFrame: 200 },
  ])
})

test("C9a an adoption publish posts the sources of its revision with it", async () => {
  const posted: PortableWasmControlMessage[] = []
  let handler: ((event: MessageEvent<PortableWasmStatusMessage>) => void) | null = null

  const node: AudioWorkletNode = Object.assign(Object.create(null), {
    port: {
      get onmessage() { return handler },
      set onmessage(next: ((event: MessageEvent<PortableWasmStatusMessage>) => void) | null) { handler = next },
      postMessage(message: PortableWasmControlMessage) {
        posted.push(message)

        if (isPortableRequest(message)) handler?.(new MessageEvent("message", { data: responseFor(message) }))
      },
      close() {},
    },
    onprocessorerror: null,
    connect() {},
    disconnect() {},
  })

  const session = new PortableWasmPlaybackSession(node)
  const sources = { epoch: 2, ordinary: [], prepared: [] }
  await session.publishGraph(2, { requireContinuity: true, publicationFrame: 100, sources })
  expect(posted).toEqual([
    { version: portableWasmProtocolVersion, type: "publish-graph", requestId: 1, revision: 2, requireContinuity: true, publicationFrame: 100, sources },
  ])
})

test("output meters are requested from the worklet with the first listener and released with the last, and each block reaches every listener decoded", () => {
  const { calls, node, session } = createSession()
  const heard: number[][] = []
  const block = new Uint8Array(outputMeterBlockBytes)
  const view = new DataView(block.buffer)
  view.setUint32(0, 1600, true)
  view.setUint32(4, 1, true)
  view.setBigUint64(8, 5n, true)
  view.setFloat32(16, 0.25, true)
  view.setFloat32(20, 0.25, true)
  view.setFloat32(24, 1, true)
  const stopFirst = session.onOutputMeters((entries) => heard.push(entries.map((entry) => entry.left)))
  const stopSecond = session.onOutputMeters((entries) => heard.push(entries.map((entry) => entry.right)))
  expect(calls.filter((call) => call === "meters")).toHaveLength(1)
  node.port.onmessage?.(new MessageEvent("message", { data: { version: portableWasmProtocolVersion, type: "output-meters", bytes: block } }))
  expect(heard).toEqual([[0.5], [0.5]])
  stopFirst()
  expect(calls.filter((call) => call === "meters")).toHaveLength(1)
  stopSecond()
  expect(calls.filter((call) => call === "meters")).toHaveLength(2)
  session.dispose()
  expect(() => session.onOutputMeters(() => undefined)).toThrow()
})
