import { expect, test } from "bun:test"
import { audioCoreContractVersion, type AudioAssetRef, type AudioCoreGraphSnapshot } from "../../audio-core-contract/src/index"
import { graphEnvelope } from "../../../public/audio-worklets/daw-portable-graph-envelope-v3.js"
import { encodePortableGraphEnvelope, mapNativeSessionAssets, serializeNativeGraph, serializeNativeInstrumentEvents, serializeNativeInstrumentStates, serializeNativeProcessorEvents, serializeNativeProcessorStatePatch, serializeNativeScheduleWindow, serializeNativeSourceEvents, serializeNativeSpectrumSelection, serializeNativeVstParameterEvents, stampGraphRevision } from "./native-host-wire"

const asset = (assetId: string, frameCount = 480): AudioAssetRef => ({
  version: audioCoreContractVersion,
  assetId,
  frameCount,
  sampleRateHz: 48_000,
  channelCount: 2,
})

test("serializes native spectrum selection in the host protocol byte order", () => {
  expect([...serializeNativeSpectrumSelection(0x0123_4567_89ab_cdefn, { block: 8192, channel: "right" })]).toEqual([
    0x01, 0x23, 0x45, 0x67, 0x89, 0xab, 0xcd, 0xef,
    0, 0, 0x20, 0, 0, 0, 0, 2,
  ])
  expect([...serializeNativeSpectrumSelection(null, { block: 2048, channel: "both" })]).toEqual([
    0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0x08, 0, 0, 0, 0, 0,
  ])
  expect([...serializeNativeSpectrumSelection(7n, { block: 16384, channel: "left" })].slice(8)).toEqual([0, 0, 0x40, 0, 0, 0, 0, 1])
})

test("serializes bounded same-core processor state patches", () => {
  const bytes = serializeNativeProcessorStatePatch({
    graphRevision: 7,
    nodeId: "master",
    instanceId: 11,
    kindId: 12,
    stateVersion: audioCoreContractVersion,
    state: Uint8Array.of(1, 2, 3, 4),
    bypassed: false,
    inputLayout: "stereo",
    outputLayout: "stereo",
    parameterTargets: [101, 102],
    latencyFrames: 0,
    tailFrames: 99,
  })

  const view = new DataView(bytes.buffer)
  expect(bytes.byteLength).toBe(68)
  expect(view.getUint32(0, true)).toBe(1)
  expect(view.getUint32(4, true)).toBe(7)
  expect(view.getUint32(16, true)).toBe(11)
  expect(view.getUint32(28, true)).toBe(4)
  expect(Array.from(bytes.slice(56, 60))).toEqual([1, 2, 3, 4])
  expect(view.getUint32(60, true)).toBe(101)
  expect(view.getUint32(64, true)).toBe(102)
  expect(() => serializeNativeProcessorStatePatch({
    graphRevision: 7,
    nodeId: "master",
    instanceId: 11,
    kindId: 12,
    stateVersion: audioCoreContractVersion,
    state: new Uint8Array(257),
    bypassed: false,
    inputLayout: "stereo",
    outputLayout: "stereo",
    parameterTargets: [],
    latencyFrames: 0,
    tailFrames: 0,
  })).toThrow()
})

test("serializes native processor batches with revision, epoch, and sequence identity", () => {
  const bytes = serializeNativeProcessorEvents([
    { processorInstanceId: 11, parameterTarget: 2, frameOffset: 0, value: 0.75 },
  ], { revision: 7, epoch: 3, sequence: 19 })

  const view = new DataView(bytes.buffer)
  expect(view.getUint32(0, true)).toBe(1)
  expect(view.getUint32(4, true)).toBe(7)
  expect(view.getUint32(8, true)).toBe(3)
  expect(view.getBigUint64(12, true)).toBe(19n)
  expect(view.getBigUint64(20, true)).toBe(11n)
})

test("rejects processor payloads above the native audio-core capacity", () => {
  expect(() => serializeNativeProcessorEvents(
    Array.from({ length: 257 }, () => ({
      processorInstanceId: 11,
      parameterTarget: 2,
      frameOffset: 0,
      value: 0.75,
    })),
  )).toThrow()
})

test("rejects processor event fields that would truncate at the uint32 wire boundary", () => {
  const event = { processorInstanceId: 11, parameterTarget: 0xffff_ffff, frameOffset: 0xffff_ffff, value: 0.75 }
  expect(serializeNativeProcessorEvents([event], { revision: 1, epoch: 1, sequence: Number.MAX_SAFE_INTEGER })).toBeInstanceOf(Uint8Array)
  expect(() => serializeNativeProcessorEvents([{ ...event, parameterTarget: 0x1_0000_0000 }])).toThrow()
  expect(() => serializeNativeProcessorEvents([{ ...event, frameOffset: 0x1_0000_0000 }])).toThrow()
  expect(() => serializeNativeProcessorEvents([event], { revision: 1, epoch: 1, sequence: Number.MAX_SAFE_INTEGER + 1 })).toThrow()
})

test("maps unique portable assets into deterministic session-local uint32 identifiers", () => {
  const mapped = mapNativeSessionAssets([asset("z"), asset("a"), asset("z")])

  expect(mapped).toEqual([
    { asset: asset("a"), sessionAssetId: 1 },
    { asset: asset("z"), sessionAssetId: 2 },
  ])
})

test("serializes source events using the session asset identifier", () => {
  const bytes = serializeNativeSourceEvents([{
    epoch: 1,
    sequence: 2,
    sourceNodeId: "source",
    assetId: "a",
    startFrame: 3,
    stopFrame: 4,
    sourceOffsetFrame: 5,
    sourceOffsetFraction: 0.25,
    sourceFrameCount: 6,
    playbackRate: 1.5,
    gain: 0.5,
    fadeInStartFrame: 7,
    fadeInEndFrame: 8,
    fadeOutStartFrame: 9,
    fadeOutEndFrame: 10,
    fadeInCurve: 0.75,
    fadeInCurvePosition: 0.25,
    fadeOutCurve: -0.5,
    fadeOutCurvePosition: 0.8,
  }], mapNativeSessionAssets([asset("a")]))

  const view = new DataView(bytes.buffer)

  expect(bytes.byteLength).toBe(124)
  expect(view.getUint32(0, true)).toBe(1)
  expect(view.getUint32(24, true)).toBe(1)
  expect(view.getBigInt64(28, true)).toBe(3n)
  expect(view.getFloat32(100, true)).toBeCloseTo(0.75)
  expect(view.getFloat32(104, true)).toBeCloseTo(0.25)
  expect(view.getFloat32(108, true)).toBeCloseTo(-0.5)
  expect(view.getFloat32(112, true)).toBeCloseTo(0.8)
  expect(view.getFloat64(116, true)).toBe(1.5)
  expect(view.getBigInt64(64, true)).toBe(7n)
})

test("rejects source events that are not sorted by native schedule order", () => {
  const event = (startFrame: number, sequence: number) => ({
    epoch: 1,
    sequence,
    sourceNodeId: "source",
    assetId: "a",
    startFrame,
    stopFrame: startFrame + 1,
    sourceOffsetFrame: 0,
    sourceFrameCount: 1,
    gain: 1,
    fadeInStartFrame: startFrame,
    fadeInEndFrame: startFrame,
    fadeOutStartFrame: startFrame + 1,
    fadeOutEndFrame: startFrame + 1,
  })

  expect(() => serializeNativeScheduleWindow({
    revision: 1,
    epoch: 1,
    startFrame: 0,
    endFrame: 100,
    sampleSourceEvents: [event(20, 2), event(10, 3)],
    assets: mapNativeSessionAssets([asset("a")]),
  })).toThrow("sorted by (startFrame, sequence)")
})

test("serializes absent native fade curves with defaults and keeps signed anchors", () => {
  const bytes = serializeNativeSourceEvents([{
    epoch: 1,
    sequence: 2,
    sourceNodeId: "source",
    assetId: "a",
    startFrame: 100,
    stopFrame: 200,
    sourceOffsetFrame: 5,
    sourceFrameCount: 6,
    gain: 1,
    fadeInStartFrame: -20,
    fadeInEndFrame: 120,
    fadeOutStartFrame: 150,
    fadeOutEndFrame: 240,
  }], mapNativeSessionAssets([asset("a")]))

  const view = new DataView(bytes.buffer)
  expect(view.getBigInt64(64, true)).toBe(-20n)
  expect(view.getBigInt64(72, true)).toBe(120n)
  expect(view.getFloat32(100, true)).toBe(0)
  expect(view.getFloat32(104, true)).toBe(0.5)
  expect(view.getFloat64(116, true)).toBe(1)
})

test("serializes bounded native VST parameter events with normalized values", () => {
  const bytes = serializeNativeVstParameterEvents("instance", [
    { id: 17, sampleOffset: 3, value: 0.75 },
  ])

  const view = new DataView(bytes.buffer)
  expect(view.getUint32(0, true)).toBe(8)
  expect(new TextDecoder().decode(bytes.slice(4, 12))).toBe("instance")
  expect(view.getUint32(12, true)).toBe(1)
  expect(view.getUint32(16, true)).toBe(17)
  expect(view.getUint32(20, true)).toBe(3)
  expect(view.getFloat64(24, true)).toBe(0.75)

  const highBytes = serializeNativeVstParameterEvents("instance", [
    { id: 0x8000_0000, sampleOffset: 0, value: 0.25 },
    { id: 0xffff_ffff, sampleOffset: 0, value: 0.5 },
  ])

  const highView = new DataView(highBytes.buffer)
  expect(highView.getUint32(16, true)).toBe(0x8000_0000)
  expect(highView.getUint32(32, true)).toBe(0xffff_ffff)
  expect(() => serializeNativeVstParameterEvents("instance", [
    { id: 0x1_0000_0000, sampleOffset: 0, value: 0.5 },
  ])).toThrow()
})

test("serializes native instrument events with absolute transport frames", () => {
  const bytes = serializeNativeInstrumentEvents(3, [{
    nodeId: "track",
    noteId: 4,
    sequence: 9,
    frameOffset: 48_000,
    type: "note-on",
    channel: 0,
    note: 60,
    value: 0.75,
  }])

  const view = new DataView(bytes.buffer)
  expect(view.getUint32(0, true)).toBe(1)
  expect(view.getBigUint64(12, true)).toBe(4n)
  expect(view.getUint32(32, true)).toBe(48_000)
  expect(() => serializeNativeInstrumentEvents(1, [{
    nodeId: "track",
    noteId: 1,
    sequence: 1,
    frameOffset: 0x1_0000_0000,
    type: "note-on",
    channel: 0,
    note: 60,
    value: 1,
  }])).toThrow()
})

test("preserves recording-scale sequence identities above the uint32 range on native wire", () => {
  const sequence = 0x1_0000_0001

  const bytes = serializeNativeInstrumentEvents(3, [{
    nodeId: "track",
    noteId: 4,
    sequence,
    frameOffset: 0,
    type: "note-on",
    channel: 0,
    note: 60,
    value: 0.75,
  }])

  const view = new DataView(bytes.buffer)
  expect(view.getBigUint64(20, true)).toBe(BigInt(sequence))
})


test("serializes native synth state with its bounded ABI payload", () => {
  const bytes = serializeNativeInstrumentStates([{
    nodeId: "instrument",
    state: {
      version: audioCoreContractVersion,
      kind: "synth",
      voiceCapacity: 8,
      outputLayout: "stereo",
      parameterTargets: [],
      outputGain: 0.75,
      outputPan: -0.25,
    },
  }], [])

  const view = new DataView(bytes.buffer)

  expect(bytes.byteLength).toBe(300)
  expect(view.getUint32(0, true)).toBe(1)
  expect(view.getUint32(12, true)).toBe(1)
  expect(view.getUint32(16, true)).toBe(272)
  expect(view.getUint32(20, true)).toBe(0)
  expect(view.getFloat32(28 + 148, true)).toBeCloseTo(0.75)
  expect(view.getFloat32(28 + 152, true)).toBeCloseTo(-0.25)
})

test("serializes empty sampled instruments without staged assets", () => {
  const base = {
    version: 1 as const,
    voiceCapacity: 4,
    outputLayout: "stereo" as const,
    ampAttackMs: 1,
    ampDecayMs: 10,
    ampSustain: 1,
    ampReleaseMs: 20,
    filterEnabled: true,
    filterMode: "lowpass" as const,
    filterCutoffHz: 20_000,
    filterResonance: 0.707,
    filterEnvelopeAmount: 0,
    filterAttackMs: 1,
    filterDecayMs: 10,
    filterSustain: 0,
    filterReleaseMs: 20,
    lfoEnabled: false,
    lfoRateHz: 5,
    lfoPitchCents: 0,
    lfoFilterHz: 0,
    lfoAmplitude: 0,
    lfoPan: 0,
    retrigger: true,
    interpolation: 'good' as const,
    zones: [],
  }

  const bytes = serializeNativeInstrumentStates([
    { nodeId: "sampler", state: { ...base, kind: "sampler", parameterTargets: [] } },
    { nodeId: "drums", state: { ...base, kind: "drum-rack" } },
    {
      nodeId: "granular",
      state: {
        version: 1,
        kind: "granular",
        voiceCapacity: 2,
        outputLayout: "stereo",
        parameterTargets: [],
        assetId: "",
        seed: 1,
        maxGrains: 2,
        'shape': 0.5,
        freeze: false,
        grainSizeMs: 5,
        densityHz: 1,
        position: 0,
        spray: 0,
        pitchSemitones: 0,
        reverseProbability: 0,
        stereoSpread: 0,
      },
    },
  ], [])

  const view = new DataView(bytes.buffer)
  expect(view.getUint32(0, true)).toBe(3)
  expect(view.getUint32(16, true)).toBe(92)
  expect(view.getUint32(20, true)).toBe(0)
  expect(view.getBigUint64(4 + 24 + 92 + 24 + 92 + 24 + 4, true)).toBe(0n)
})

test("serializes bounded native schedule ownership events", () => {
  const bytes = serializeNativeScheduleWindow({
    revision: 8,
    epoch: 2,
    startFrame: 120,
    endFrame: 200,
    windowId: 9,
    preparedRevision: 8,
    requestedPublicationFrame: 120,
    instrumentEvents: [{
      nodeId: "track",
      noteId: 1,
      sequence: 1,
      frameOffset: 120,
      type: "all-sound-off",
      channel: 0,
      note: 0,
      value: 0,
    }],
  })

  const view = new DataView(bytes.buffer)
  expect(bytes.byteLength).toBe(120)
  expect(view.getUint32(0, true)).toBe(8)
  expect(view.getUint32(40, true)).toBe(1)
  expect(view.getUint32(60, true)).toBe(8)
  expect(view.getBigUint64(64, true)).toBe(120n)
  expect(view.getUint32(72 + 32, true)).toBe(104)
  expect(() => serializeNativeScheduleWindow({
    revision: 8, epoch: 2, preparedRevision: 8, requestedPublicationFrame: 120,
    startFrame: 200, endFrame: 300, windowId: 10,
  })).not.toThrow()
  expect(() => serializeNativeScheduleWindow({
    revision: 8, epoch: 2, preparedRevision: 8, requestedPublicationFrame: 120,
    startFrame: 100, endFrame: 200, windowId: 10,
  })).toThrow()
  expect(() => serializeNativeScheduleWindow({
    revision: 4, epoch: 2, startFrame: 100, endFrame: 200, windowId: 9,
    instrumentEvents: [{ nodeId: "track", noteId: 1, sequence: 1, frameOffset: 200, type: "live-note-off", channel: 0, note: 60, value: 0 }],
  })).toThrow()
})

test("prefixes each native graph envelope with a big-endian revision and payload length", () => {
  const snapshot: AudioCoreGraphSnapshot = {
    version: audioCoreContractVersion,
    revision: 7,
    contractHash: "contract",
    masterNodeId: "master",
    assets: [],
    nodes: [
      { id: "source", kind: "source", inputLayout: "stereo", outputLayout: "stereo", processorOrder: [], latencyFrames: 0 },
      { id: "master", kind: "master", inputLayout: "stereo", outputLayout: "stereo", processorOrder: [], latencyFrames: 0 },
    ],
    edges: [{
      version: audioCoreContractVersion,
      id: "source-master",
      fromNodeId: "source",
      toNodeId: "master",
      gain: 1,
      kind: "output",
      tap: "post-fader",
      sidechain: false,
      pdcDelayFrames: 0,
    }],
  }

  const bytes = serializeNativeGraph(snapshot)
  const view = new DataView(bytes.buffer)

  expect(view.getBigUint64(0, false)).toBe(7n)
  expect(view.getUint32(8, false)).toBe(bytes.byteLength - 12)
  expect(view.getUint32(12, true)).toBe(3)

  const kept = serializeNativeGraph(snapshot, new Set(["source"]))
  const keptView = new DataView(kept.buffer)
  expect(keptView.getUint32(12, true)).toBe(5)
  expect(keptView.getUint32(12 + 24 + 32, true)).toBe(1)
  expect(keptView.getUint32(12 + 24 + 204 + 32, true)).toBe(0)
  expect(keptView.getUint32(8, false)).toBe(kept.byteLength - 12)
  // The native flag cannot leak into the portable/browser descriptor.
  expect(new DataView(encodePortableGraphEnvelope(snapshot).buffer).getUint32(0, true)).toBe(3)
})

test("stamping a runtime revision rewrites both revision fields of a serialized graph and nothing else", () => {
  const snapshot: AudioCoreGraphSnapshot = {
    version: audioCoreContractVersion,
    revision: 7,
    contractHash: "contract",
    masterNodeId: "master",
    assets: [],
    nodes: [{ id: "master", kind: "master", inputLayout: "stereo", outputLayout: "stereo", processorOrder: [], latencyFrames: 0 }],
    edges: [],
  }

  const bytes = serializeNativeGraph(snapshot)
  const stamped = stampGraphRevision(bytes, 0x1234_5678)
  const view = new DataView(stamped.buffer)

  expect(view.getBigUint64(0, false)).toBe(0x1234_5678n)
  expect(view.getUint32(16, true)).toBe(0x1234_5678)
  expect(stamped.subarray(8, 16)).toEqual(bytes.subarray(8, 16))
  expect(stamped.subarray(20)).toEqual(bytes.subarray(20))
  expect(new DataView(bytes.buffer).getBigUint64(0, false)).toBe(7n)
})

test("keeps portable playback sources off the live input buses", () => {
  const sourceNodes: AudioCoreGraphSnapshot["nodes"] = Array.from(
    { length: 6 },
    (_, index): AudioCoreGraphSnapshot["nodes"][number] => ({
      id: `track-${index}`,
      kind: "source",
      inputLayout: "stereo",
      outputLayout: "stereo",
      processorOrder: [],
      latencyFrames: 0,
    }),
  )

  const snapshot: AudioCoreGraphSnapshot = {
    version: audioCoreContractVersion,
    revision: 9,
    contractHash: "contract",
    masterNodeId: "master",
    assets: [],
    nodes: [
      ...sourceNodes,
      {
        id: "master",
        kind: "master",
        inputLayout: "stereo",
        outputLayout: "stereo",
        processorOrder: [],
        latencyFrames: 0,
      },
    ],
    edges: [],
  }

  const bytes = encodePortableGraphEnvelope(snapshot)
  const view = new DataView(bytes.buffer)

  // The worklet's live input carries the recording microphone; a source reading
  // it would play the microphone into the mix.
  for (let index = 0; index < sourceNodes.length; index += 1) {
    expect(view.getUint32(24 + index * 196 + 20, true)).toBe(0xffff_ffff)
  }

  expect(view.getUint32(24 + sourceNodes.length * 196 + 20, true)).toBe(0)
})

test("serializes native playback sources as disconnected after the native frame header", () => {
  const sourceNodes: AudioCoreGraphSnapshot["nodes"] = Array.from(
    { length: 6 },
    (_, index): AudioCoreGraphSnapshot["nodes"][number] => ({
      id: `track-${index}`,
      kind: "source",
      inputLayout: "stereo",
      outputLayout: "stereo",
      processorOrder: [],
      latencyFrames: 0,
    }),
  )

  const snapshot: AudioCoreGraphSnapshot = {
    version: audioCoreContractVersion,
    revision: 9,
    contractHash: "contract",
    masterNodeId: "master",
    assets: [],
    nodes: [
      ...sourceNodes,
      {
        id: "master",
        kind: "master",
        inputLayout: "stereo",
        outputLayout: "stereo",
        processorOrder: [],
        latencyFrames: 0,
      },
    ],
    edges: [],
  }

  const bytes = serializeNativeGraph(snapshot)
  const view = new DataView(bytes.buffer)

  for (let index = 0; index < sourceNodes.length; index += 1) {
    expect(view.getUint32(12 + 24 + index * 196 + 20, true)).toBe(0xffff_ffff)
  }
})

test("serializes external native latency separately from built-in node latency", () => {
  const snapshot: AudioCoreGraphSnapshot = {
    version: audioCoreContractVersion,
    revision: 8,
    contractHash: "contract",
    masterNodeId: "master",
    assets: [],
    nodes: [
      {
        id: "source",
        kind: "source",
        inputLayout: "stereo",
        outputLayout: "stereo",
        processorOrder: [],
        latencyFrames: 7,
        externalLatencyFrames: 512,
      },
      {
        id: "master",
        kind: "master",
        inputLayout: "stereo",
        outputLayout: "stereo",
        processorOrder: [],
        latencyFrames: 0,
      },
    ],
    edges: [{
      version: audioCoreContractVersion,
      id: "source-master",
      fromNodeId: "source",
      toNodeId: "master",
      gain: 1,
      kind: "output",
      tap: "post-fader",
      sidechain: false,
      pdcDelayFrames: 0,
    }],
  }

  const bytes = serializeNativeGraph(snapshot)
  const view = new DataView(bytes.buffer)

  expect(view.getUint32(12, true)).toBe(4)
  expect(view.getUint32(12 + 24 + 24, true)).toBe(7)
  expect(view.getUint32(12 + 24 + 28, true)).toBe(512)
})

test("keeps the browser worklet graph envelope byte-for-byte equal to the native encoder", () => {
  const snapshot: AudioCoreGraphSnapshot = {
    version: audioCoreContractVersion,
    revision: 3,
    contractHash: "contract",
    masterNodeId: "master",
    assets: [],
    nodes: [
      ...Array.from(
        { length: 3 },
        (_, index): AudioCoreGraphSnapshot["nodes"][number] => ({
          id: `source-${index}`,
          kind: "source",
          inputLayout: "stereo",
          outputLayout: "stereo",
          processorOrder: [],
          latencyFrames: 0,
        }),
      ),
      {
        id: "master",
        kind: "master",
        inputLayout: "stereo",
        outputLayout: "stereo",
        processorOrder: [],
        latencyFrames: 0,
      },
    ],
    edges: [{
      version: audioCoreContractVersion,
      id: "source-master",
      fromNodeId: "source-0",
      toNodeId: "master",
      gain: 0.75,
      kind: "output",
      tap: "post-fader",
      sidechain: false,
      pdcDelayFrames: 2,
    }],
  }

  expect([...graphEnvelope(snapshot)]).toEqual([...encodePortableGraphEnvelope(snapshot)])
})

test("addresses a sidechain edge's target processor by its instance id in every graph encoder", () => {
  const snapshot: AudioCoreGraphSnapshot = {
    version: audioCoreContractVersion,
    revision: 4,
    contractHash: "contract",
    masterNodeId: "master",
    assets: [],
    nodes: [
      { id: "key", kind: "source", inputLayout: "stereo", outputLayout: "stereo", processorOrder: [], latencyFrames: 0 },
      {
        id: "pad", kind: "mixer", inputLayout: "stereo", outputLayout: "stereo", latencyFrames: 0,
        processorOrder: [{
          id: "compressor-1", kind: "compressor", kindId: 11, instanceId: 77, stateVersion: 1,
          state: new Uint8Array(72), parameterTargets: [], latencyFrames: 0, tailFrames: 0, bypassed: false,
        }],
      },
      { id: "master", kind: "master", inputLayout: "stereo", outputLayout: "stereo", processorOrder: [], latencyFrames: 0 },
    ],
    edges: [
      { version: audioCoreContractVersion, id: "pad-master", fromNodeId: "pad", toNodeId: "master", gain: 1, kind: "output", tap: "post-fader", sidechain: false, pdcDelayFrames: 0 },
      { version: audioCoreContractVersion, id: "key-pad", fromNodeId: "key", toNodeId: "pad", gain: 1, kind: "send", tap: "post-fader", sidechain: true, targetProcessorId: "compressor-1", pdcDelayFrames: 0 },
    ],
  }

  // The envelope is nodes of 196 bytes after a 24-byte header, then 48-byte edges; the target is the edge's fourth word.
  const sidechainTarget = (envelope: Uint8Array) => {
    const view = new DataView(envelope.buffer, envelope.byteOffset, envelope.byteLength)
    const sidechainEdge = 24 + 3 * 196 + 48

    expect(view.getUint32(sidechainEdge + 40, true)).toBe(1)

    return view.getBigUint64(sidechainEdge + 24, true)
  }

  expect(sidechainTarget(serializeNativeGraph(snapshot).subarray(12))).toBe(77n)
  expect(sidechainTarget(encodePortableGraphEnvelope(snapshot))).toBe(77n)
  expect(sidechainTarget(graphEnvelope(snapshot))).toBe(77n)
})

test("serializes expression events as kinds 6 to 9, for the instrument with note id 0 or for one note, and refuses values out of range", () => {
  const event = (type: "pitch-bend" | "mod-wheel" | "pressure" | "slide", noteId: number, value: number) => (
    { nodeId: "synth", noteId, sequence: 1, frameOffset: 5, type, channel: 0, note: 0, value }
  )

  const view = new DataView(serializeNativeInstrumentEvents(1, [
    event("pitch-bend", 0, -1), event("mod-wheel", 0, 1), event("pressure", 7, 0.5), event("slide", 7, 0),
  ]).buffer)

  expect([0, 1, 2, 3].map((index) => [view.getUint32(4 + index * 48 + 32, true), Number(view.getBigUint64(4 + index * 48 + 8, true))])).toEqual([[6, 0], [7, 0], [8, 7], [9, 7]])
  expect(() => serializeNativeInstrumentEvents(1, [event("pitch-bend", 0, 1.5)])).toThrow()
  expect(() => serializeNativeInstrumentEvents(1, [event("mod-wheel", 0, -0.5)])).toThrow()
  expect(() => serializeNativeInstrumentEvents(1, [{ ...event("pitch-bend", 0, 0), type: "note-on" }])).toThrow()
})

test("carries mixer pan in the native graph node record unchanged", () => {
  const graph = (pan: number): AudioCoreGraphSnapshot => ({
    version: audioCoreContractVersion,
    revision: 1,
    contractHash: "contract",
    masterNodeId: "master",
    assets: [],
    nodes: [
      { id: "track", kind: "mixer", inputLayout: "stereo", outputLayout: "stereo", latencyFrames: 0, processorOrder: [], mixer: { instanceId: 5, gain: 1, pan, muted: false, soloed: false, parameterTargets: [] } },
      { id: "master", kind: "master", inputLayout: "stereo", outputLayout: "stereo", processorOrder: [], latencyFrames: 0 },
    ],
    edges: [],
  })

  const centre = serializeNativeGraph(graph(0))
  const panned = serializeNativeGraph(graph(-0.5))
  const changed = Array.from(panned.keys()).filter((index) => panned[index] !== centre[index])

  expect(changed.length).toBe(1)
  expect(new DataView(panned.buffer).getFloat32(changed[0] - 3, true)).toBe(-0.5)
})
