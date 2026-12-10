const PROTOCOL_VERSION = 2

import { graphEnvelope, stableId, writeId } from './daw-portable-graph-envelope-v3.js'

const ABI_VERSION = 6
const GRAPH_ENVELOPE_VERSION = 3
const GRAPH_ENVELOPE_VERSION_EXTERNAL_LATENCY = 4

const SUPPORTED_GRAPH_ENVELOPE_VERSIONS = new Set([
  GRAPH_ENVELOPE_VERSION,
  GRAPH_ENVELOPE_VERSION_EXTERNAL_LATENCY,
])

const MAX_FAULTS = 4
const MAX_INPUT_BUSES = 64
const CHANNEL_COUNT = 2
const MAX_PROCESSOR_PARAMETERS = 64
const MAX_PROCESSOR_EVENTS = 256
const continuityResultForCoreResult = (result) => result === 3 || result === 14 ? 'capacity' : 'rejected'

const PROCESSOR_EVENT_BYTES = 20
const MAX_PROCESSOR_OVERRIDE_TARGETS = 256
const MAX_PROCESSOR_EVENT_ACKS = 32
const PAGED_PAGE_FRAMES = 16384
const PAGED_MAX_CHANNELS = 2
const CORE_OK = 0
const CORE_CAPACITY = 3
const CORE_NO_DATA = 12
const CORE_ASSET_IN_USE = 7

const isCallable = (value) => value instanceof Function
const isRecord = (value) => value !== null && Object(value) === value && !isCallable(value)
const isString = (value) => Object(value) !== value && String(value) === value
const isBoolean = (value) => value === true || value === false
const isSafeInteger = (value) => Number.isSafeInteger(value)

// The core's playback-rate range; an absent rate plays at 1.
const isPlaybackRate = (value) => value === undefined || Number.isFinite(value) && value >= 1 / 16 && value <= 16
const unsignedI64 = (value) => isSafeInteger(value) && value >= 0 ? BigInt(value) : null
const signedI64 = (value) => isSafeInteger(value) ? BigInt(value) : null
const safeNumberFromUint64 = (value) => value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : null

const handleFromValue = (value) => {
  const slot = Number(value & 0xffffffffn) - 1
  const generation = Number(value >> 32n)

  return isSafeInteger(slot) && slot >= 0 && isSafeInteger(generation) && generation > 0
    ? { slot, generation, value }
    : null
}

const writeProcessorId = (view, offset, id) => view.setBigUint64(offset, BigInt(id), true)

const rampValue = (ramp, frame) => ramp.startValue + (frame - ramp.startFrame) * ramp.valueStep

// The events a ramp takes in the block [startFrame, endFrame) at one value every `stride` frames, plus its landing value.
const rampEventCount = (ramp, startFrame, endFrame, stride) => {
  if (ramp.endFrame <= startFrame) return 1
  const span = Math.min(endFrame, ramp.endFrame) - Math.max(startFrame, ramp.startFrame)

  return Math.ceil(span / stride) + (ramp.endFrame < endFrame ? 1 : 0)
}

// The core's device tap block (daw_audio_device_tap_block): where each field lives, and how often the folded block is posted.
const TAP_BYTES = 968
const TAP_STAGES = 16
const TAP_STAGE_BYTES = 56
const TAP_STAGES_OFFSET = 16
const TAP_VOICES_OFFSET = 912
const TAP_NOTES_OFFSET = 916
const TAP_PLAYHEAD_COUNT_OFFSET = 932
const TAP_PLAYHEADS_OFFSET = 936
const TAP_POST_HZ = 30

// The core measures every block; the main thread gets one message per ~33 ms. This folds the blocks between two messages:
// mean squares weighted by frame count, peaks and gain reduction at their maximum, every note struck, and the latest voices
// and playheads. Allocation-free until the message itself.
class DeviceTapFold {
  constructor() {
    this.out = new Uint8Array(TAP_BYTES)
    this.view = new DataView(this.out.buffer)
    this.squares = new Float64Array(TAP_STAGES * 4)
    this.frames = 0
    this.nodeLow = 0
    this.nodeHigh = 0
    this.stageCount = 0
  }

  clear() {
    this.frames = 0
    this.squares.fill(0)
    const out = this.view

    for (let stage = 0; stage < TAP_STAGES; stage += 1) {
      const base = TAP_STAGES_OFFSET + stage * TAP_STAGE_BYTES

      for (let offset = 16; offset < TAP_STAGE_BYTES; offset += 4) out.setUint32(base + offset, 0, true)
    }

    for (let word = 0; word < 4; word += 1) out.setUint32(TAP_NOTES_OFFSET + word * 4, 0, true)
  }

  add(block) {
    const nodeLow = block.getUint32(0, true)
    const nodeHigh = block.getUint32(4, true)
    const stageCount = block.getUint32(12, true)
    const out = this.view

    if (nodeLow !== this.nodeLow || nodeHigh !== this.nodeHigh || stageCount !== this.stageCount) {
      this.nodeLow = nodeLow
      this.nodeHigh = nodeHigh
      this.stageCount = stageCount
      this.clear()
    }

    this.frames += block.getUint32(8, true)
    out.setUint32(0, nodeLow, true)
    out.setUint32(4, nodeHigh, true)
    out.setUint32(12, stageCount, true)

    for (let stage = 0; stage < stageCount; stage += 1) {
      const base = TAP_STAGES_OFFSET + stage * TAP_STAGE_BYTES

      for (let offset = 0; offset < 16; offset += 4) out.setUint32(base + offset, block.getUint32(base + offset, true), true)

      for (let channel = 0; channel < 4; channel += 1) {
        this.squares[stage * 4 + channel] += block.getFloat32(base + 16 + channel * 4, true) * block.getUint32(8, true)
        const peak = base + 32 + channel * 4
        out.setFloat32(peak, Math.max(out.getFloat32(peak, true), block.getFloat32(peak, true)), true)
      }

      out.setFloat32(base + 48, Math.max(out.getFloat32(base + 48, true), block.getFloat32(base + 48, true)), true)
    }

    out.setUint32(TAP_VOICES_OFFSET, block.getUint32(TAP_VOICES_OFFSET, true), true)

    for (let word = 0; word < 4; word += 1) {
      const offset = TAP_NOTES_OFFSET + word * 4
      out.setUint32(offset, out.getUint32(offset, true) | block.getUint32(offset, true), true)
    }

    out.setUint32(TAP_PLAYHEAD_COUNT_OFFSET, block.getUint32(TAP_PLAYHEAD_COUNT_OFFSET, true), true)

    for (let index = 0; index < 8; index += 1) {
      const offset = TAP_PLAYHEADS_OFFSET + index * 4
      out.setFloat32(offset, block.getFloat32(offset, true), true)
    }
  }

  // The folded block as bytes, and a fresh start for the next message.
  take() {
    const out = this.view
    out.setUint32(8, this.frames, true)

    for (let stage = 0; stage < this.stageCount; stage += 1) {
      for (let channel = 0; channel < 4; channel += 1) {
        out.setFloat32(TAP_STAGES_OFFSET + stage * TAP_STAGE_BYTES + 16 + channel * 4, this.squares[stage * 4 + channel] / this.frames, true)
      }
    }

    const bytes = this.out.slice()
    this.clear()

    return bytes
  }
}

// The core's output meter block (daw_audio_meter_block): a frame count and entry count, then one entry per live node
// (node id u64, mean square and peak of each channel), and how often the folded block is posted.
const METER_BYTES = 1544
const METER_MAX_NODES = 64
const METER_ENTRIES_OFFSET = 8
const METER_ENTRY_BYTES = 24
const METER_POST_HZ = 30

// The core measures every block; the main thread gets one message per ~33 ms. This folds the blocks between two messages:
// mean squares weighted by frame count, and each peak at its maximum so a clip is not lost between two quiet blocks. A block
// of a different set of nodes (a track added or removed) starts the fold over. Allocation-free until the message itself.
class OutputMeterFold {
  constructor() {
    this.out = new Uint8Array(METER_BYTES)
    this.view = new DataView(this.out.buffer)
    this.squares = new Float64Array(METER_MAX_NODES * 2)
    this.frames = 0
    this.entryCount = 0
    // The last message carried no signal at all: a silent interval after it says nothing new.
    this.silentPosted = false
  }

  clear() {
    this.frames = 0
    this.squares.fill(0)

    for (let entry = 0; entry < METER_MAX_NODES; entry += 1) {
      for (let offset = 16; offset < METER_ENTRY_BYTES; offset += 4) this.view.setUint32(METER_ENTRIES_OFFSET + entry * METER_ENTRY_BYTES + offset, 0, true)
    }
  }

  reset() {
    this.clear()
    this.entryCount = 0
    this.silentPosted = false
  }

  add(block) {
    const entryCount = block.getUint32(4, true)
    const frames = block.getUint32(0, true)
    const out = this.view
    let sameNodes = entryCount === this.entryCount

    for (let entry = 0; sameNodes && entry < entryCount; entry += 1) {
      const base = METER_ENTRIES_OFFSET + entry * METER_ENTRY_BYTES
      sameNodes = block.getUint32(base, true) === out.getUint32(base, true) && block.getUint32(base + 4, true) === out.getUint32(base + 4, true)
    }

    if (!sameNodes) {
      this.clear()
      this.entryCount = entryCount
      this.silentPosted = false
      out.setUint32(4, entryCount, true)

      for (let entry = 0; entry < entryCount; entry += 1) {
        const base = METER_ENTRIES_OFFSET + entry * METER_ENTRY_BYTES
        out.setUint32(base, block.getUint32(base, true), true)
        out.setUint32(base + 4, block.getUint32(base + 4, true), true)
      }
    }

    this.frames += frames

    for (let entry = 0; entry < entryCount; entry += 1) {
      const base = METER_ENTRIES_OFFSET + entry * METER_ENTRY_BYTES

      for (let channel = 0; channel < 2; channel += 1) {
        this.squares[entry * 2 + channel] += block.getFloat32(base + 8 + channel * 4, true) * frames
        const peak = base + 16 + channel * 4
        out.setFloat32(peak, Math.max(out.getFloat32(peak, true), block.getFloat32(peak, true)), true)
      }
    }
  }

  // The folded block as bytes and a fresh start for the next message; null when it and the one before it are silent.
  take() {
    const out = this.view
    out.setUint32(0, this.frames, true)
    let silent = true

    for (let entry = 0; entry < this.entryCount; entry += 1) {
      const base = METER_ENTRIES_OFFSET + entry * METER_ENTRY_BYTES

      for (let channel = 0; channel < 2; channel += 1) {
        const square = this.squares[entry * 2 + channel] / this.frames
        out.setFloat32(base + 8 + channel * 4, square, true)
        silent = silent && square === 0 && out.getFloat32(base + 16 + channel * 4, true) === 0
      }
    }

    const bytes = silent && this.silentPosted ? null : this.out.slice()
    this.silentPosted = silent
    this.clear()

    return bytes
  }
}

const byteHash = (bytes) => {
  let hash = 0x811c9dc5

  for (const byte of bytes) {
    hash ^= byte
    hash = Math.imul(hash, 0x01000193)
  }

  return hash >>> 0
}

const parameterEnvelope = (blocks) => {
  let bytes = 4

  for (const block of blocks) bytes += 16 + block.parameterTargets.length * 4 + block.values.byteLength
  const output = new Uint8Array(bytes)
  const view = new DataView(output.buffer)
  view.setUint32(0, blocks.length, true)
  let offset = 4

  for (const block of blocks) {
    writeProcessorId(view, offset, block.processorInstanceId)
    view.setUint32(offset + 8, block.frameCount, true)
    view.setUint32(offset + 12, block.parameterTargets.length, true)
    offset += 16

    for (const target of block.parameterTargets) {
      view.setUint32(offset, target, true)
      offset += 4
    }

    output.set(new Uint8Array(block.values.buffer, block.values.byteOffset, block.values.byteLength), offset)
    offset += block.values.byteLength
  }

  return output
}

const eventEnvelope = (events) => {
  const output = new Uint8Array(4 + events.length * 20)
  const view = new DataView(output.buffer)
  view.setUint32(0, events.length, true)
  let offset = 4

  for (const event of events) {
    writeProcessorId(view, offset, event.processorInstanceId)
    view.setUint32(offset + 8, event.parameterTarget, true)
    view.setUint32(offset + 12, event.frameOffset, true)
    view.setFloat32(offset + 16, event.value, true)
    offset += 20
  }

  return output
}

// Kinds 6 to 9 move the whole instrument (note id 0) or one note's voices: a bend runs -1..1, the others 0..1.
const instrumentEventKinds = { 'note-on': 1, 'note-off': 2, sustain: 3, expression: 4, parameter: 5, 'pitch-bend': 6, 'mod-wheel': 7, pressure: 8, slide: 9 }
const expressionValueValid = (type, value) => Number.isFinite(value) && value >= (type === 'pitch-bend' ? -1 : 0) && value <= 1

// The offset in the block is left at 0: the block that renders an event sets it from the event's frame.
const writeInstrumentEvents = (view, events) => {
  view.setUint32(0, events.length, true)
  let offset = 4

  for (const event of events) {
    writeId(view, offset, event.nodeId)
    view.setBigUint64(offset + 8, BigInt(event.noteId), true)
    view.setBigUint64(offset + 16, BigInt(event.sequence), true)
    view.setUint32(offset + 24, event.epoch, true)
    view.setUint32(offset + 28, 0, true)
    view.setUint32(offset + 32, instrumentEventKinds[event.type], true)
    view.setUint32(offset + 36, event.channel, true)
    view.setUint32(offset + 40, event.note, true)
    view.setFloat32(offset + 44, event.value, true)
    offset += 48
  }
}

const instrumentEventEnvelope = (events) => {
  const output = new Uint8Array(4 + events.length * 48)
  writeInstrumentEvents(new DataView(output.buffer), events)

  return output
}

export class DawPortableAudioCoreHost {
  constructor({ sampleRate, postMessage, close }) {
    this.sampleRate = sampleRate
    this.postMessage = postMessage
    this.close = close
    this.ready = false
    this.disposed = false
    this.revision = 0
    this.framesProcessed = 0
    this.droppedProcessorEvents = 0
    this.transportPositionSequence = 0
    this.deviceTapSelect = null
    this.deviceTapBlock = null
    this.deviceTapView = null
    this.deviceTapFold = new DeviceTapFold()
    this.deviceTapSelected = false
    this.metersEnable = null
    this.metersBlock = null
    this.metersView = null
    this.metersFold = new OutputMeterFold()
    this.metersEnabled = false
    this.lastTransportPositionFrame = 0
    this.transportSessionId = 1
    this.maxFramesPerBlock = 0
    this.coreProcess = null
    this.leftInput = null
    this.rightInput = null
    this.leftOutput = null
    this.rightOutput = null
    this.state = { enabled: true, gainDb: 0, polarity: 'normal', inputMode: 'stereo', pan: 0, balance: 0, width: 1, matrix: 'stereo', swap: false, dcBlock: true }
    this.memory = null
    this.faultCount = 0
    this.assetGeneration = 0
    this.assets = new Map()
    this.pagedAssets = new Map()
    this.pagedPreparations = new Map()
    this.nextPreparationId = 1
    this.assetRegister = null
    this.assetRelease = null
    this.malloc = null
    this.free = null
    this.transportEpoch = 0
    // The project tempo; 0 until the session sends one, which the core plays at 120 bpm.
    this.tempoBpm = 0
    this.transportRunning = false
    // Set once a transport message stops the transport; a host that has not been told yet renders its schedule as it is.
    this.transportStopped = false
    this.transportFrame = 0
    this.transportProcessOrigin = 0
    this.pendingTransportRequestId = 0
    this.pendingTransportEpoch = 0
    this.pendingTransportRendered = false
    this.liveProcessorSequence = 0
    this.schedule = null
    this.scheduleCursor = 0
    this.scheduleParameterStreams = null
    this.scheduleInstrumentEvents = null
    this.scheduleInstrumentCursor = 0
    this.scheduleEventCount = 0
    this.scheduleInstrumentEventCount = 0
    this.stagedSchedule = null
    this.pendingPublication = null
    this.stagedInputBusCount = 0
    this.parameterOffset = 0
    this.parameterByteCount = 0
    this.eventOffset = 0
    this.eventByteCount = 0
    this.eventCapacityBytes = 0
    this.eventBufferView = null
    this.eventScratch = new Uint8Array(PROCESSOR_EVENT_BYTES)
    this.eventScratchView = new DataView(this.eventScratch.buffer)
    this.eventSortScratch = new Uint8Array(4 + MAX_PROCESSOR_EVENTS * PROCESSOR_EVENT_BYTES)
    this.eventSortScratchView = new DataView(this.eventSortScratch.buffer)
    this.eventSortOrder = new Uint16Array(MAX_PROCESSOR_EVENTS)
    this.eventSortScratchOrder = new Uint16Array(MAX_PROCESSOR_EVENTS)
    this.liveProcessorKeyUsed = new Uint8Array(512)
    this.liveProcessorKeyInstances = new BigUint64Array(512)
    this.liveProcessorKeyTargets = new Uint32Array(512)
    this.processorOverrideCount = 0
    this.processorOverrideInstances = new BigUint64Array(MAX_PROCESSOR_OVERRIDE_TARGETS)
    this.processorOverrideTargets = new Uint32Array(MAX_PROCESSOR_OVERRIDE_TARGETS)
    this.processorOverrideValues = new Float32Array(MAX_PROCESSOR_OVERRIDE_TARGETS)
    this.processorOverrideSequences = new Uint32Array(MAX_PROCESSOR_OVERRIDE_TARGETS)
    this.processorOverrideActive = new Uint8Array(MAX_PROCESSOR_OVERRIDE_TARGETS)
    this.processorEventAckCount = 0
    this.processorEventAckRequestIds = new Uint32Array(MAX_PROCESSOR_EVENT_ACKS)
    this.processorEventAckSequences = new Uint32Array(MAX_PROCESSOR_EVENT_ACKS)
    this.processorAutomationAckCount = 0
    this.processorAutomationAckRequestIds = new Uint32Array(MAX_PROCESSOR_EVENT_ACKS)
    this.instrumentEventOffset = 0
    this.instrumentEventByteCount = 0
    this.liveInstrumentEvents = []
    this.instrumentParameterValues = new Map()
    this.instrumentAcks = []
    this.instrumentLiveDeferred = false
    this.instrumentEventView = null
    this.graphPrepareEnvelope = null
    this.graphPrepareSnapshot = null
    this.graphPrepareAllocation = 0
    this.graphPrepareResult = 0
    this.graphContinuity = null
    this.graphCancel = null
    this.preparedSnapshot = null
    this.publishedSnapshot = null
    this.synthConfigure = null
    this.samplerConfigure = null
    this.granularConfigure = null
    this.sourceSchedule = null
    this.sourceReplace = null
    this.sourceReset = null
    this.recordingCaptureInitialize = null
    this.recordingCaptureProcess = null
    this.recordingCaptureProcessMonitor = null
    this.recordingCaptureDequeue = null
    this.recordingCaptureFinalize = null
    this.recordingCaptureCancel = null
    this.recordingCaptureDiagnostics = null
    this.recordingCaptureConfigOffset = 0
    this.recordingCaptureBlockOffset = 0
    this.recordingCaptureDiagnosticsOffset = 0
    this.recordingCaptureDiagnosticsView = null
    this.recordingCaptureOutputPointerOffset = 0
    this.recordingCaptureOutputPlanes = null
    this.recordingMonitorPointerOffset = 0
    this.recordingMonitorPlanes = null
    this.recordingMonitoring = false
    this.recordingCaptureActive = false
    this.recordingCaptureGeneration = 0
    this.recordingCaptureSessionId = 0
    this.recordingCaptureNotificationPending = false
    this.recordingCaptureAvailableMessage = null
    this.recordingCaptureFinalizePending = false
    this.recordingCaptureStopFrame = 0
    this.recordingInputBusCount = 0
    this.initialization = null
    this.pagedPageFrames = PAGED_PAGE_FRAMES
    this.pagedSlotCount = 0
    this.pagedStageAllocation = 0
    this.pagedStagePointers = null
    this.pagedStagePlanes = null
    this.pagedHandleOffset = 0
    this.pagedMissingPageOffset = 0
  }

  handleMessage(message) {
    if (!isRecord(message) || message.version !== PROTOCOL_VERSION) return this.fault('malformed-message')

    if (message.type === 'dispose') {
      this.rejectPendingPublication()
      this.flushInstrumentAcks('rejected')
      this.releaseAllAssets()
      this.disposed = true
      this.close()

      return
    }

    if (message.type === 'diagnostics') {
      this.postMessage({
        version: PROTOCOL_VERSION,
        type: 'health',
        abiVersion: ABI_VERSION,
        contractHash: this.contractHash,
        revision: this.revision,
        framesProcessed: this.framesProcessed,
        droppedProcessorEvents: this.droppedProcessorEvents,
        memoryBytes: this.memory ? this.memory.buffer.byteLength : 0,
        graphPrepare: this.graphPrepareDiagnostics(),
      })

      return
    }

    if (message.type === 'recording-capture-configure') return this.configureRecordingCapture(message)

    if (message.type === 'recording-capture-finalize') {
      const stopFrame = message.stopFrame === null
        ? this.transportFrame + this.framesProcessed - this.transportProcessOrigin
        : message.stopFrame

      if (!this.recordingCaptureActive || !Number.isSafeInteger(stopFrame) || stopFrame < 0
        || !this.recordingCaptureFinalize || this.recordingCaptureFinalize(BigInt(stopFrame)) !== 0) return this.fault('core-error')
      this.recordingCaptureActive = false
      this.recordingInputBusCount = 0
      this.recordingCaptureFinalizePending = true
      this.recordingCaptureStopFrame = stopFrame
      this.drainRecordingCapture()

      return
    }

    if (message.type === 'recording-capture-cancel') {
      if (this.recordingCaptureActive && this.recordingCaptureCancel) this.recordingCaptureCancel()
      this.recordingCaptureActive = false
      this.recordingInputBusCount = 0
      this.recordingCaptureFinalizePending = false
      this.recordingCaptureNotificationPending = false
      this.postRecordingCaptureDiagnostics()
      this.postMessage({
        version: PROTOCOL_VERSION,
        type: 'recording-capture-applied',
        generation: this.recordingCaptureGeneration,
        sessionId: this.recordingCaptureSessionId,
        action: 'cancelled',
        frame: this.transportFrame + this.framesProcessed - this.transportProcessOrigin,
      })

      return
    }

    if (message.type === 'recording-capture-drain') return this.drainRecordingCapture()

    if (message.type === 'cancel-publication') return this.rejectPendingPublication(message.revision)

    if (message.type === 'publish-graph' && Number.isInteger(message.requestId) && Number.isInteger(message.revision) && message.revision > this.revision) {
      if (this.pendingPublication) {
        this.postMessage({ version: PROTOCOL_VERSION, type: 'graph-published', requestId: message.requestId, revision: message.revision, result: 'rejected' })

        return
      }

      const staged = this.stagedSchedule
      this.stagedSchedule = null
      const stagedForRevision = staged !== null && staged.schedule.revision === message.revision
      const prepared = this.preparedSnapshot !== null && this.preparedSnapshot.revision === message.revision
      const continuityResult = prepared && this.graphContinuity && this.graphContinuity() === 0 ? 'fallback' : 'accepted'
      // An adoption republishes onto the graph that is playing, so, as the native host does, it publishes only a
      // revision the core can continue, and refuses before any instrument of the playing graph is reconfigured.
      const refused = message.requireContinuity === true && continuityResult === 'fallback'
      const publicationFrame = message.publicationFrame
      const framed = publicationFrame !== undefined

      // The sources of the revision are checked against its prepared graph now and held with the publication.
      const sources = prepared && message.sources !== undefined && message.requireContinuity === true
        ? this.encodeSources(message.sources, new Set(this.preparedSnapshot.nodes.filter((node) => node.kind === 'source').map((node) => node.id)))
        : undefined

      if (!prepared || refused || sources === null || (message.sources !== undefined && message.requireContinuity !== true) || (framed && (message.requireContinuity !== true || !stagedForRevision || !Number.isSafeInteger(publicationFrame) || publicationFrame < 0))) {
        if (this.graphCancel) this.graphCancel(message.revision)
        this.postMessage({ version: PROTOCOL_VERSION, type: 'graph-published', requestId: message.requestId, revision: message.revision, result: 'rejected' })
        this.postMessage({ version: PROTOCOL_VERSION, type: 'graph-continuity', revision: message.revision, result: refused ? 'fallback' : 'rejected' })

        return
      }

      if (framed) {
        if (!this.transportRunning || publicationFrame < this.currentTransportFrame()) {
          if (this.graphCancel) this.graphCancel(message.revision)
          this.postMessage({ version: PROTOCOL_VERSION, type: 'graph-published', requestId: message.requestId, revision: message.revision, result: 'late' })

          return
        }

        this.pendingPublication = { requestId: message.requestId, revision: message.revision, continuous: true, staged, continuityResult, seam: publicationFrame, sources }

        return
      }

      this.publishPrepared({ requestId: message.requestId, revision: message.revision, continuous: message.requireContinuity === true, staged, continuityResult, sources })

      return
    }

    // Prepare runs here, on the AudioWorklet rendering thread between render quanta (the processor's port.onmessage),
    // where the native host prepares on its control thread. The core's prepare is bounded and allocates nothing after the
    // first publish; at the core's maximum graph (64 nodes, 483 processors, 243 edges) it measured 0.4 ms p50 and
    // 0.7 ms p95 against a 2.9 ms quantum at 44.1 kHz (bun; gated in portable-wasm-host.test.ts). So the backend
    // encodes the envelope on the main thread and posts its bytes, and diagnostics are derived only when asked for.
    if (message.type === 'prepare-graph') {
      const snapshot = message.snapshot

      if (!Number.isInteger(message.requestId) || !snapshot || snapshot.version !== 1 || !Number.isInteger(snapshot.revision) || snapshot.revision < 1 || !Array.isArray(snapshot.nodes) || !Array.isArray(snapshot.edges)) return this.fault('malformed-message')

      if (!this.graphPrepare || !this.malloc || !this.free || !this.memory) return this.fault('initialization-failed')
      let envelope = message.envelope

      if (!(envelope instanceof Uint8Array)) {
        try {
          envelope = graphEnvelope(snapshot)
        } catch {
          this.postMessage({ version: PROTOCOL_VERSION, type: 'graph-prepared', requestId: message.requestId, revision: snapshot.revision, result: 'rejected' })

          return
        }
      }

      const envelopeView = new DataView(envelope.buffer, envelope.byteOffset, envelope.byteLength)

      if (!SUPPORTED_GRAPH_ENVELOPE_VERSIONS.has(envelopeView.getUint32(0, true))) {
        this.postMessage({ version: PROTOCOL_VERSION, type: 'graph-prepared', requestId: message.requestId, revision: snapshot.revision, result: 'rejected' })

        return
      }

      const allocation = this.malloc(envelope.byteLength)

      if (!allocation) {
        this.postMessage({ version: PROTOCOL_VERSION, type: 'graph-prepared', requestId: message.requestId, revision: snapshot.revision, result: 'rejected' })

        return
      }

      new Uint8Array(this.memory.buffer, allocation, envelope.byteLength).set(envelope)
      const result = this.graphPrepare(allocation, envelope.byteLength)
      this.graphPrepareEnvelope = envelope
      this.graphPrepareSnapshot = snapshot
      this.graphPrepareAllocation = allocation
      this.graphPrepareResult = result
      this.free(allocation)

      if (result !== 0) {
        if (this.graphCancel) this.graphCancel(snapshot.revision)
        this.postMessage({ version: PROTOCOL_VERSION, type: 'graph-prepared', requestId: message.requestId, revision: snapshot.revision, result: 'rejected' })
        this.postMessage({
          version: PROTOCOL_VERSION,
          type: 'graph-continuity',
          revision: snapshot.revision,
          result: continuityResultForCoreResult(result),
        })

        return
      }

      this.preparedSnapshot = snapshot
      this.postMessage({ version: PROTOCOL_VERSION, type: 'graph-prepared', requestId: message.requestId, revision: snapshot.revision, result: 'prepared' })

      return
    }

    if (message.type === 'utility-state' && Number.isInteger(message.revision) && message.revision >= this.revision) {
      this.revision = message.revision
      this.state = message.state
      this.writeState()

      return
    }

    if (message.type === 'parameter-blocks') {
      if (!this.ready || !Number.isInteger(message.revision) || message.revision !== this.revision
        || !Array.isArray(message.blocks) || message.blocks.length > 512
        || !message.blocks.every((block) => block && Number.isInteger(block.processorInstanceId) && block.processorInstanceId > 0
          && Number.isInteger(block.frameCount) && block.frameCount > 0 && block.frameCount <= this.maxFramesPerBlock
          && Array.isArray(block.parameterTargets) && block.parameterTargets.length > 0 && block.parameterTargets.length <= MAX_PROCESSOR_PARAMETERS
          && block.parameterTargets.every((target) => Number.isInteger(target) && target > 0)
          && block.values instanceof Float32Array && block.values.length === block.parameterTargets.length * block.frameCount)) return this.fault('malformed-message')

      return this.replaceRenderEnvelope('parameter', parameterEnvelope(message.blocks))
    }

    if (message.type === 'processor-events') {
      if (!this.ready || !Number.isInteger(message.revision) || message.revision !== this.revision
        || !Array.isArray(message.events) || message.events.length > 256
        || !message.events.every((event) => event && Number.isInteger(event.processorInstanceId) && event.processorInstanceId > 0
          && Number.isInteger(event.parameterTarget) && event.parameterTarget > 0
          && Number.isInteger(event.frameOffset) && event.frameOffset >= 0 && event.frameOffset < this.maxFramesPerBlock
          && Number.isFinite(event.value))
        || message.epoch !== undefined && (!Number.isInteger(message.epoch) || message.epoch < 1)
        || message.sequence !== undefined && (!Number.isSafeInteger(message.sequence) || message.sequence < 1)) return this.fault('malformed-message')

      if (message.epoch !== undefined && message.epoch !== this.transportEpoch) {
        if (message.requestId !== undefined) this.postProcessorEventResult(message, 'rejected')

        return
      }

      const sequence = message.sequence === undefined
        ? this.liveProcessorSequence + 1
        : message.sequence

      if (sequence <= this.liveProcessorSequence) {
        if (message.requestId !== undefined) this.postProcessorEventResult(message, 'rejected')

        return
      }

      this.liveProcessorSequence = sequence
      const incoming = eventEnvelope(message.events)
      const incomingView = new DataView(incoming.buffer, incoming.byteOffset, incoming.byteLength)

      if (message.requestId !== undefined && this.processorEventAckCount >= MAX_PROCESSOR_EVENT_ACKS) {
        this.postProcessorEventResult(message, 'rejected')

        return
      }

      const newKeys = new Set()
      let activeOverrideCount = 0

      for (let index = 0; index < this.processorOverrideCount; index += 1) {
        if (this.processorOverrideActive[index]) activeOverrideCount += 1
      }

      const availableSlots = MAX_PROCESSOR_OVERRIDE_TARGETS - activeOverrideCount

      for (let index = 0; index < message.events.length; index += 1) {
        const offset = 4 + index * PROCESSOR_EVENT_BYTES
        const processorId = incomingView.getBigUint64(offset, true)
        const target = incomingView.getUint32(offset + 8, true)

        if (this.findProcessorOverride(processorId, target) < 0) newKeys.add(`${processorId}:${target}`)
      }

      if (newKeys.size > availableSlots) {
        if (message.requestId !== undefined) this.postProcessorEventResult(message, 'rejected')

        return
      }

      for (let index = 0; index < message.events.length; index += 1) {
        const offset = 4 + index * PROCESSOR_EVENT_BYTES
        this.upsertProcessorOverride(
          incomingView.getBigUint64(offset, true),
          incomingView.getUint32(offset + 8, true),
          incomingView.getFloat32(offset + 16, true),
          sequence,
        )
      }

      if (message.requestId !== undefined && !this.queueProcessorEventAck(message.requestId, sequence)) {
        return this.fault('capacity-exceeded')
      }

      this.replaceRenderEnvelope('event', incoming)

      return
    }

    if (message.type === 'reenable-processor-automation') {
      if (!this.ready || message.revision !== this.revision || message.epoch !== this.transportEpoch
        || !Number.isSafeInteger(message.requestId) || message.requestId < 1
        || !Number.isSafeInteger(message.processorInstanceId) || message.processorInstanceId < 1
        || !Array.isArray(message.parameterTargets) || message.parameterTargets.length === 0
        || message.parameterTargets.length > MAX_PROCESSOR_PARAMETERS
        || !message.parameterTargets.every((target) => Number.isInteger(target) && target > 0)) {
        return this.fault('malformed-message')
      }

      for (const target of message.parameterTargets) this.clearProcessorOverride(BigInt(message.processorInstanceId), target)

      if (!this.materializeCurrentAutomationValue(BigInt(message.processorInstanceId), message.parameterTargets)) {
        this.postMessage({
          version: PROTOCOL_VERSION,
          type: 'processor-automation-reenabled',
          requestId: message.requestId,
          revision: message.revision,
          epoch: message.epoch,
          result: 'rejected',
        })

        return
      }

      if (this.processorAutomationAckCount >= MAX_PROCESSOR_EVENT_ACKS) {
        this.postMessage({
          version: PROTOCOL_VERSION,
          type: 'processor-automation-reenabled',
          requestId: message.requestId,
          revision: message.revision,
          epoch: message.epoch,
          result: 'rejected',
        })

        return this.fault('capacity-exceeded')
      }

      this.processorAutomationAckRequestIds[this.processorAutomationAckCount] = message.requestId
      this.processorAutomationAckCount += 1

      return
    }

    if (message.type === 'transport') {
      if (!Number.isInteger(message.requestId) || !Number.isInteger(message.epoch) || message.epoch < 1 || !isBoolean(message.running) || !Number.isSafeInteger(message.frame) || message.frame < 0) return this.fault('malformed-message')
      this.rejectPendingPublication()
      const resetSchedule = message.epoch !== this.transportEpoch || message.frame !== this.currentTransportFrame()

      if (message.epoch < this.transportEpoch || !this.graphSetTransport || this.graphSetTransport(message.epoch, message.running ? 1 : 0, BigInt(message.frame), this.tempoBpm) !== 0) {
        this.postMessage({ version: PROTOCOL_VERSION, type: 'transport-applied', requestId: message.requestId, epoch: message.epoch, result: 'rejected' })

        return
      }

      this.flushPendingTransport('rejected')
      const epochChanged = this.transportEpoch !== message.epoch
      this.transportEpoch = message.epoch

      if (epochChanged) this.resetInstrumentEvents(true)
      this.transportRunning = message.running
      this.transportStopped = !message.running
      this.transportFrame = message.frame
      this.transportProcessOrigin = this.framesProcessed
      this.lastTransportPositionFrame = message.frame

      if (resetSchedule) this.resetScheduleCursors(message.frame)
      this.pendingTransportRequestId = message.requestId
      this.pendingTransportEpoch = message.epoch
      this.pendingTransportRendered = false

      return
    }

    if (message.type === 'tempo') {
      if (!Number.isFinite(message.bpm) || message.bpm <= 0) return this.fault('malformed-message')
      this.tempoBpm = message.bpm

      // A transport that is already set carries the new tempo from the next block, at the frame it has reached.
      if (this.transportEpoch > 0 && this.graphSetTransport
        && this.graphSetTransport(this.transportEpoch, this.transportRunning ? 1 : 0, BigInt(this.currentTransportFrame()), this.tempoBpm) !== 0) {
        return this.fault('core-error')
      }

      return
    }

    if (message.type === 'instrument-state') {
      const state = message.state

      if (!Number.isInteger(message.revision) || !isString(message.nodeId) || message.nodeId.length === 0
        || !state || state.version !== 1 || !['synth', 'sampler', 'drum-rack', 'granular'].includes(state.kind)) return this.fault('malformed-message')

      if (!this.ready || message.revision !== this.revision) return this.fault('core-error')

      if (!this.configureInstrument(message.nodeId, state)) return this.fault('core-error')

      return
    }

    if (message.type === 'instrument-parameters') {
      const ack = { version: PROTOCOL_VERSION, type: 'instrument-events-applied', requestId: message.requestId,
        revision: message.revision, epoch: message.epoch, sequence: message.sequence, result: 'rejected' }

      if (!Number.isSafeInteger(message.requestId) || !Number.isSafeInteger(message.sequence)
        || message.requestId < 1 || message.sequence < 1
        || message.revision !== this.revision || message.epoch !== this.transportEpoch
        || this.instrumentAcks.length >= 256 || !Array.isArray(message.events)
        || message.events.some(event => event.type !== 'parameter' || event.frame !== 0)
        || !this.queueInstrumentEvents(message)) {
        this.postMessage(ack)

        return
      }

      ack.result = 'applied'
      this.instrumentAcks.push(ack)

      return
    }

    // Whether the core measures every live node's output; either way the next interval starts fresh.
    if (message.type === 'meters') {
      if (!this.metersEnable || (message.enabled !== true && message.enabled !== false)) return this.fault('malformed-message')
      this.metersEnabled = message.enabled
      this.metersFold.reset()

      if (this.metersEnable(message.enabled ? 1 : 0) !== CORE_OK) this.fault('malformed-message')

      return
    }

    // The node whose chain the core measures, as a decimal string; "0" stops the measuring.
    if (message.type === 'device-tap-node') {
      if (!this.deviceTapSelect || !isString(message.nodeId) || !/^[0-9]{1,20}$/.test(message.nodeId)) return this.fault('malformed-message')
      const nodeId = BigInt(message.nodeId)
      this.deviceTapSelected = nodeId !== 0n
      this.deviceTapFold.nodeLow = 0
      this.deviceTapFold.nodeHigh = 0
      this.deviceTapFold.stageCount = 0
      this.deviceTapFold.frames = 0

      if (this.deviceTapSelect(nodeId) !== CORE_OK) this.fault('malformed-message')

      return
    }

    if (message.type === 'instrument-events') {
      if (!this.queueInstrumentEvents(message)) this.fault('event-overflow')

      return
    }

    if (message.type === 'install-schedule') {
      return this.installSchedule(message)
    }

    if (message.type === 'schedule-sources') {
      this.scheduleSources(message)

      return
    }

    if (message.type === 'replace-sources') {
      this.replaceSources(message)

      return
    }

    if (message.type === 'reset-sources') {
      this.resetSources(message)

      return
    }

    if (message.type === 'register-asset') {
      this.registerAsset(message)

      return
    }

    if (message.type === 'release-asset') {
      this.releaseAsset(message)

      return
    }

    if (message.type === 'register-paged-asset') return this.registerPagedAsset(message)

    if (message.type === 'write-asset-page') return this.writeAssetPage(message)

    if (message.type === 'prepare-asset-range') return this.prepareAssetRange(message)

    if (message.type === 'schedule-prepared-sources') return this.schedulePreparedSources(message)

    if (message.type === 'release-asset-preparation') return this.releaseAssetPreparation(message)

    if (message.type === 'trim-asset-pages') return this.trimAssetPages(message)

    if (message.type === 'retire-assets' && Number.isInteger(message.generation) && message.generation >= this.assetGeneration) {
      this.releaseAllAssets()
      this.assetGeneration = message.generation + 1

      return
    }

    if (message.type !== 'initialize') return this.fault('malformed-message')

    if (message.abiVersion !== ABI_VERSION) return this.fault('abi-mismatch')

    if (!Number.isInteger(message.maxFramesPerBlock) || message.maxFramesPerBlock < 1 || message.maxFramesPerBlock > 8192 || !(message.wasmModule instanceof WebAssembly.Module)) return this.fault('capacity-exceeded')

    return this.initializeWasm(message)
  }

  initialize({ wasmBytes, wasmModule, contractHash, maxFramesPerBlock }) {
    const compiled = wasmModule instanceof WebAssembly.Module
      ? Promise.resolve(wasmModule)
      : WebAssembly.compile(wasmBytes)

    return compiled.then((module) => this.handleMessage({
      version: PROTOCOL_VERSION,
      type: 'initialize',
      abiVersion: ABI_VERSION,
      wasmModule: module,
      contractHash,
      maxFramesPerBlock,
    }), () => {
      this.fault('initialization-failed')

      return false
    })
  }

  queueInstrumentEvents(message) {
    if (!this.ready || message.epoch !== this.transportEpoch || !Array.isArray(message.events) || message.events.length > 256) return false
    let previousFrame = -1
    let previousSequence = 0

    for (const event of message.events) {
      if (!event || !isString(event.nodeId) || !Number.isSafeInteger(event.sequence) || event.sequence < 1
        || !Number.isSafeInteger(event.noteId) || event.noteId < (event.type in instrumentEventKinds && instrumentEventKinds[event.type] >= 6 ? 0 : 1)
        || !Number.isSafeInteger(event.frame) || event.frame < 0
        || !(Object.hasOwn(instrumentEventKinds, event.type) || event.type === 'note-cancel')
        || !Number.isInteger(event.channel) || event.channel < 0 || event.channel > 15
        || !Number.isInteger(event.note) || event.note < 0 || event.note > 127 || !Number.isFinite(event.value)
        || (instrumentEventKinds[event.type] >= 6 ? !expressionValueValid(event.type, event.value) : event.type !== 'parameter' && (event.value < 0 || event.value > 1))
        || event.frame < previousFrame || event.sequence <= previousSequence) return false
      previousFrame = event.frame
      previousSequence = event.sequence
    }

    if (this.liveInstrumentEvents.length + message.events.length > 256) return false
    const values = new Map(this.instrumentParameterValues)

    for (const event of message.events) if (event.type === 'parameter') values.set(`${event.nodeId}:${event.note}`, event)

    if (values.size > 256) return false
    this.instrumentParameterValues = values

    for (const event of message.events) {
      if (event.type === 'note-cancel') this.cancelLiveNote(event, message.epoch)
      else this.liveInstrumentEvents.push({ ...event, epoch: message.epoch })
    }

    this.liveInstrumentEvents.sort((a, b) => a.frame - b.frame || a.sequence - b.sequence)
    this.replaceRenderEnvelope('instrumentEvent', instrumentEventEnvelope(this.liveInstrumentEvents))

    return true
  }

  // A cancel drops the note-on and note-off of its note that no block has rendered, so a step held for its frame never sounds,
  // whatever the instrument does with a note-off. With no note-on held the note is sounding, and the cancel releases it.
  cancelLiveNote(cancel, epoch) {
    let heldNoteOn = false

    this.liveInstrumentEvents = this.liveInstrumentEvents.filter((event) => {
      const same = event.nodeId === cancel.nodeId && event.noteId === cancel.noteId && (event.type === 'note-on' || event.type === 'note-off')
      heldNoteOn ||= same && event.type === 'note-on'

      return !same
    })

    if (!heldNoteOn) this.liveInstrumentEvents.push({ ...cancel, type: 'note-off', epoch })
  }

  // Live events are sorted by (frame, sequence), so the ones this block renders are a prefix of the list. The later ones stay
  // held in the envelope for the block that contains their frame. The core takes one increasing sequence per block, and the
  // events of different messages do not queue in sequence order, so the block's events are renumbered in place.
  dueLiveInstrumentEvents(blockStart, frames) {
    const events = this.liveInstrumentEvents
    const blockEnd = blockStart + frames
    let due = 0

    while (due < events.length && events[due].frame < blockEnd) due += 1
    this.instrumentEventByteCount = due > 0 ? 4 + due * 48 : 0

    if (due === 0) return 0
    const view = this.instrumentEventView
    view.setUint32(0, due, true)

    for (let index = 0; index < due; index += 1) {
      view.setUint32(4 + index * 48 + 16, index + 1, true)
      view.setUint32(4 + index * 48 + 20, 0, true)
      view.setUint32(4 + index * 48 + 28, Math.max(0, events[index].frame - blockStart), true)
    }

    return due
  }

  releaseDueLiveInstrumentEvents(due) {
    this.instrumentEventByteCount = 0

    if (due === 0) return
    this.liveInstrumentEvents.copyWithin(0, due)
    this.liveInstrumentEvents.length -= due
    writeInstrumentEvents(this.instrumentEventView, this.liveInstrumentEvents)
  }

  flushInstrumentAcks(result) {
    // Ack objects are allocated at the message boundary, never in process().
    for (let index = 0; index < this.instrumentAcks.length; index += 1) {
      const ack = this.instrumentAcks[index]
      ack.result = result
      this.postMessage(ack)
    }

    this.instrumentAcks.length = 0
  }

  resetInstrumentEvents(replay) {
    this.flushInstrumentAcks('rejected')
    this.liveInstrumentEvents = replay
      ? Array.from(this.instrumentParameterValues.values(), event => ({ ...event, frame: 0, epoch: this.transportEpoch }))
      : []
    this.liveInstrumentEvents.sort((a, b) => a.frame - b.frame || a.sequence - b.sequence)
    this.instrumentLiveDeferred = false

    if (!replay) this.instrumentParameterValues.clear()
    this.replaceRenderEnvelope('instrumentEvent', instrumentEventEnvelope(this.liveInstrumentEvents))
  }

  initializeWasm(message) {
    this.initialization = WebAssembly.instantiate(message.wasmModule).then((instance) => {
      const exports = instance.exports

      const requiredFunctions = [
        exports.daw_audio_core_get_abi_version,
        exports.daw_audio_core_wasm_graph_initialize_planar,
        exports.daw_audio_core_wasm_graph_prepare,
        exports.daw_audio_core_wasm_graph_publish,
        exports.daw_audio_core_wasm_graph_process_planar,
        exports.daw_audio_core_wasm_graph_set_transport,
        exports.daw_audio_core_wasm_graph_schedule_sample_source,
        exports.daw_audio_core_wasm_graph_replace_sample_sources,
        exports.daw_audio_core_wasm_graph_register_pcm_asset,
        exports.daw_audio_core_wasm_graph_release_asset,
        exports.daw_audio_core_wasm_graph_create_paged_asset,
        exports.daw_audio_core_wasm_graph_write_paged_asset_page,
        exports.daw_audio_core_wasm_graph_prepare_paged_asset,
        exports.daw_audio_core_wasm_graph_schedule_prepared_sample_source,
        exports.daw_audio_core_wasm_graph_release_paged_preparation,
        exports.daw_audio_core_wasm_graph_trim_paged_asset,
        exports.daw_audio_core_wasm_graph_paged_sub_abi_version,
        exports.daw_audio_core_wasm_graph_paged_page_frames,
        exports.daw_audio_core_wasm_graph_paged_slot_count,
        exports.daw_audio_core_wasm_graph_configure_synth,
        exports.daw_audio_core_wasm_graph_configure_sampler,
        exports.daw_audio_core_wasm_graph_configure_granular,
        exports.daw_audio_core_wasm_recording_capture_initialize,
        exports.daw_audio_core_wasm_recording_capture_process_monitor,
        exports.daw_audio_core_wasm_recording_capture_dequeue,
        exports.daw_audio_core_wasm_recording_capture_finalize,
        exports.daw_audio_core_wasm_recording_capture_cancel,
        exports.daw_audio_core_wasm_recording_capture_get_diagnostics,
        exports.malloc,
        exports.free,
      ]

      if (!requiredFunctions.every(isCallable) || exports.daw_audio_core_get_abi_version() !== ABI_VERSION || !(exports.memory instanceof WebAssembly.Memory)) {
        this.fault('initialization-failed')

        return false
      }

      const planeBytes = message.maxFramesPerBlock * Float32Array.BYTES_PER_ELEMENT
      const planeCount = MAX_INPUT_BUSES * CHANNEL_COUNT + CHANNEL_COUNT
      const scratch = exports.malloc(planeCount * planeBytes + planeCount * Uint32Array.BYTES_PER_ELEMENT)

      if (!scratch || exports.daw_audio_core_wasm_graph_initialize_planar(this.sampleRate, message.maxFramesPerBlock, MAX_INPUT_BUSES, CHANNEL_COUNT, 256) !== 0) {
        this.fault('initialization-failed')

        return false
      }

      this.coreProcess = exports.daw_audio_core_wasm_graph_process_planar
      this.graphPrepare = exports.daw_audio_core_wasm_graph_prepare
      this.graphContinuity = isCallable(exports.daw_audio_core_wasm_graph_prepared_continuity)
        ? exports.daw_audio_core_wasm_graph_prepared_continuity : null
      this.graphPublish = exports.daw_audio_core_wasm_graph_publish
      this.graphCancel = isCallable(exports.daw_audio_core_wasm_graph_cancel)
        ? exports.daw_audio_core_wasm_graph_cancel : null
      this.graphSetTransport = exports.daw_audio_core_wasm_graph_set_transport
      this.deviceTapSelect = exports.daw_audio_core_wasm_graph_set_device_tap_node
      this.deviceTapBlock = exports.daw_audio_core_wasm_graph_device_tap
      this.metersEnable = exports.daw_audio_core_wasm_graph_set_meters_enabled
      this.metersBlock = exports.daw_audio_core_wasm_graph_meters
      this.sourceSchedule = exports.daw_audio_core_wasm_graph_schedule_sample_source
      this.sourceReplace = exports.daw_audio_core_wasm_graph_replace_sample_sources
      this.sourceReset = isCallable(exports.daw_audio_core_wasm_graph_reset_sample_sources)
        ? exports.daw_audio_core_wasm_graph_reset_sample_sources : null
      this.assetRegister = exports.daw_audio_core_wasm_graph_register_pcm_asset
      this.assetRelease = exports.daw_audio_core_wasm_graph_release_asset
      this.pagedAssetRelease = this.assetRelease
      this.pagedAssetCreate = exports.daw_audio_core_wasm_graph_create_paged_asset
      this.pagedAssetWrite = exports.daw_audio_core_wasm_graph_write_paged_asset_page
      this.pagedAssetPrepare = exports.daw_audio_core_wasm_graph_prepare_paged_asset
      this.pagedSourceSchedule = exports.daw_audio_core_wasm_graph_schedule_prepared_sample_source
      this.pagedPreparationRelease = exports.daw_audio_core_wasm_graph_release_paged_preparation
      this.pagedAssetTrim = exports.daw_audio_core_wasm_graph_trim_paged_asset
      this.pagedSubAbiVersion = exports.daw_audio_core_wasm_graph_paged_sub_abi_version()
      this.pagedPageFrames = exports.daw_audio_core_wasm_graph_paged_page_frames()
      this.pagedSlotCount = exports.daw_audio_core_wasm_graph_paged_slot_count()

      if (this.pagedSubAbiVersion !== 2 || this.pagedPageFrames < 1
        || this.pagedSlotCount < 1) {
        this.fault('initialization-failed')

        return false
      }

      this.synthConfigure = exports.daw_audio_core_wasm_graph_configure_synth
      this.samplerConfigure = exports.daw_audio_core_wasm_graph_configure_sampler
      this.granularConfigure = exports.daw_audio_core_wasm_graph_configure_granular
      this.recordingCaptureInitialize = exports.daw_audio_core_wasm_recording_capture_initialize
      this.recordingCaptureProcess = exports.daw_audio_core_wasm_recording_capture_process
      this.recordingCaptureProcessMonitor = exports.daw_audio_core_wasm_recording_capture_process_monitor
      this.recordingCaptureDequeue = exports.daw_audio_core_wasm_recording_capture_dequeue
      this.recordingCaptureFinalize = exports.daw_audio_core_wasm_recording_capture_finalize
      this.recordingCaptureCancel = exports.daw_audio_core_wasm_recording_capture_cancel
      this.recordingCaptureDiagnostics = exports.daw_audio_core_wasm_recording_capture_get_diagnostics
      this.malloc = exports.malloc
      this.free = exports.free
      this.memory = exports.memory
      const pagedPlaneBytes = this.pagedPageFrames * Float32Array.BYTES_PER_ELEMENT
      this.pagedStageAllocation = this.malloc(
        PAGED_MAX_CHANNELS * Uint32Array.BYTES_PER_ELEMENT + PAGED_MAX_CHANNELS * pagedPlaneBytes,
      )
      this.pagedHandleOffset = this.malloc(16)

      if (!this.pagedStageAllocation || !this.pagedHandleOffset) {
        this.fault('initialization-failed')

        return false
      }

      this.pagedMissingPageOffset = this.pagedHandleOffset + 8
      this.pagedStagePointers = new Uint32Array(this.memory.buffer, this.pagedStageAllocation, PAGED_MAX_CHANNELS)
      const pagedPlaneStart = this.pagedStageAllocation + PAGED_MAX_CHANNELS * Uint32Array.BYTES_PER_ELEMENT
      this.pagedStagePlanes = Array.from({ length: PAGED_MAX_CHANNELS }, (_, channel) => {
        const plane = new Float32Array(this.memory.buffer, pagedPlaneStart + channel * pagedPlaneBytes, this.pagedPageFrames)
        this.pagedStagePointers[channel] = plane.byteOffset

        return plane
      })
      this.eventCapacityBytes = 4 + MAX_PROCESSOR_EVENTS * PROCESSOR_EVENT_BYTES
      this.eventOffset = this.malloc(this.eventCapacityBytes)

      if (!this.eventOffset) return this.fault('capacity-exceeded')
      this.eventBufferView = new DataView(exports.memory.buffer, this.eventOffset, this.eventCapacityBytes)
      this.contractHash = message.contractHash
      const planes = scratch + planeCount * Uint32Array.BYTES_PER_ELEMENT
      this.inputPointerOffset = scratch
      this.outputPointerOffset = scratch + MAX_INPUT_BUSES * CHANNEL_COUNT * Uint32Array.BYTES_PER_ELEMENT
      this.inputPointers = new Uint32Array(exports.memory.buffer, this.inputPointerOffset, MAX_INPUT_BUSES * CHANNEL_COUNT)
      this.outputPointers = new Uint32Array(exports.memory.buffer, this.outputPointerOffset, CHANNEL_COUNT)
      this.inputPlanes = Array.from({ length: MAX_INPUT_BUSES * CHANNEL_COUNT }, (_, index) => {
        const offset = planes + index * planeBytes
        this.inputPointers[index] = offset

        return new Float32Array(exports.memory.buffer, offset, message.maxFramesPerBlock)
      })
      this.leftOutput = new Float32Array(exports.memory.buffer, planes + (planeCount - CHANNEL_COUNT) * planeBytes, message.maxFramesPerBlock)
      this.rightOutput = new Float32Array(exports.memory.buffer, planes + (planeCount - 1) * planeBytes, message.maxFramesPerBlock)
      this.outputPointers[0] = this.leftOutput.byteOffset
      this.outputPointers[1] = this.rightOutput.byteOffset

      const captureScratch = exports.malloc(
        56 + 64 + 64
        + CHANNEL_COUNT * Uint32Array.BYTES_PER_ELEMENT
        + CHANNEL_COUNT * 2048 * Float32Array.BYTES_PER_ELEMENT
        + CHANNEL_COUNT * Uint32Array.BYTES_PER_ELEMENT
        + CHANNEL_COUNT * message.maxFramesPerBlock * Float32Array.BYTES_PER_ELEMENT,
      )

      if (!captureScratch) {
        this.fault('initialization-failed')

        return false
      }

      this.recordingCaptureConfigOffset = captureScratch
      this.recordingCaptureBlockOffset = captureScratch + 56
      this.recordingCaptureDiagnosticsOffset = this.recordingCaptureBlockOffset + 64
      this.recordingCaptureDiagnosticsView = new DataView(exports.memory.buffer, this.recordingCaptureDiagnosticsOffset, 64)
      this.recordingCaptureOutputPointerOffset = this.recordingCaptureDiagnosticsOffset + 64
      const capturePlanes = this.recordingCaptureOutputPointerOffset + CHANNEL_COUNT * Uint32Array.BYTES_PER_ELEMENT
      const capturePointers = new Uint32Array(exports.memory.buffer, this.recordingCaptureOutputPointerOffset, CHANNEL_COUNT)
      this.recordingCaptureOutputPlanes = Array.from({ length: CHANNEL_COUNT }, (_, channel) => {
        const offset = capturePlanes + channel * 2048 * Float32Array.BYTES_PER_ELEMENT
        capturePointers[channel] = offset

        return new Float32Array(exports.memory.buffer, offset, 2048)
      })
      this.recordingMonitorPointerOffset = capturePlanes + CHANNEL_COUNT * 2048 * Float32Array.BYTES_PER_ELEMENT
      const monitorPlanes = this.recordingMonitorPointerOffset + CHANNEL_COUNT * Uint32Array.BYTES_PER_ELEMENT
      const monitorPointers = new Uint32Array(exports.memory.buffer, this.recordingMonitorPointerOffset, CHANNEL_COUNT)
      this.recordingMonitorPlanes = Array.from({ length: CHANNEL_COUNT }, (_, channel) => {
        const offset = monitorPlanes + channel * message.maxFramesPerBlock * Float32Array.BYTES_PER_ELEMENT
        monitorPointers[channel] = offset

        return new Float32Array(exports.memory.buffer, offset, message.maxFramesPerBlock)
      })
      this.maxFramesPerBlock = message.maxFramesPerBlock
      this.scheduleEventOffset = exports.malloc(4 + 256 * 20)
      this.scheduleInstrumentEventOffset = exports.malloc(4 + 256 * 48)

      if (!this.scheduleEventOffset || !this.scheduleInstrumentEventOffset) {
        this.fault('initialization-failed')

        return false
      }

      this.scheduleEventView = new DataView(exports.memory.buffer, this.scheduleEventOffset, 4 + 256 * 20)
      this.scheduleInstrumentEventView = new DataView(exports.memory.buffer, this.scheduleInstrumentEventOffset, 4 + 256 * 48)
      this.writeState()
      this.ready = true
      this.postMessage({
        version: PROTOCOL_VERSION,
        type: 'ready',
        revision: this.revision,
        pagedAbi: this.pagedSubAbiVersion,
        pagedPageFrames: this.pagedPageFrames,
        pagedSlotCount: this.pagedSlotCount,
        pagedMaxChannels: PAGED_MAX_CHANNELS,
      })

      return true
    }, () => {
      this.fault('initialization-failed')

      return false
    })

    return this.initialization
  }

  fault(code) {
    if (this.faultCount++ < MAX_FAULTS) this.postMessage({ version: PROTOCOL_VERSION, type: 'fault', code })
  }

  writeState() {
    if (!this.memory || this.stateOffset === undefined) return
    const view = new DataView(this.memory.buffer, this.stateOffset, 40)
    view.setUint32(0, this.state.enabled ? 1 : 0, true)
    view.setFloat32(4, this.state.gainDb, true)
    view.setUint32(8, this.state.polarity === 'invert' ? 1 : 0, true)
    view.setUint32(12, this.state.inputMode === 'mono-sum' ? 1 : 0, true)
    view.setFloat32(16, this.state.pan, true)
    view.setFloat32(20, this.state.balance, true)
    view.setFloat32(24, this.state.width, true)
    view.setUint32(28, this.state.matrix === 'mid-side-encode' ? 1 : this.state.matrix === 'mid-side-decode' ? 2 : 0, true)
    view.setUint32(32, this.state.swap ? 1 : 0, true)
    view.setUint32(36, this.state.dcBlock ? 1 : 0, true)
  }

  postProcessorEventResult(message, result) {
    this.postMessage({
      version: PROTOCOL_VERSION,
      type: 'processor-events-applied',
      requestId: message.requestId,
      revision: message.revision,
      epoch: message.epoch || this.transportEpoch,
      sequence: message.sequence || this.liveProcessorSequence,
      result,
    })
  }

  queueProcessorEventAck(requestId, sequence) {
    if (this.processorEventAckCount >= MAX_PROCESSOR_EVENT_ACKS) return false
    this.processorEventAckRequestIds[this.processorEventAckCount] = requestId
    this.processorEventAckSequences[this.processorEventAckCount] = sequence
    this.processorEventAckCount += 1

    return true
  }

  findProcessorOverride(processorId, target) {
    for (let index = 0; index < this.processorOverrideCount; index += 1) {
      if (this.processorOverrideActive[index]
        && this.processorOverrideInstances[index] === processorId
        && this.processorOverrideTargets[index] === target) return index
    }

    return -1
  }

  upsertProcessorOverride(processorId, target, value, sequence) {
    let index = this.findProcessorOverride(processorId, target)

    if (index < 0) {
      for (let candidate = 0; candidate < this.processorOverrideCount; candidate += 1) {
        if (!this.processorOverrideActive[candidate]) {
          index = candidate
          break
        }
      }

      if (index < 0) {
        if (this.processorOverrideCount >= MAX_PROCESSOR_OVERRIDE_TARGETS) return false
        index = this.processorOverrideCount
        this.processorOverrideCount += 1
      }

      this.processorOverrideInstances[index] = processorId
      this.processorOverrideTargets[index] = target
      this.processorOverrideActive[index] = 1
    }

    if (sequence < this.processorOverrideSequences[index]) return true
    this.processorOverrideValues[index] = value
    this.processorOverrideSequences[index] = sequence

    return true
  }

  clearProcessorOverride(processorId, target) {
    const index = this.findProcessorOverride(processorId, target)

    if (index >= 0) this.processorOverrideActive[index] = 0
  }

  appendProcessorOverrideEvents(view) {
    let count = view.getUint32(0, true)
    this.indexLiveProcessorKeys(view)

    for (let index = 0; index < this.processorOverrideCount; index += 1) {
      if (!this.processorOverrideActive[index]) continue

      if (this.hasLiveProcessorKey(this.processorOverrideInstances[index], this.processorOverrideTargets[index])) continue

      if (count >= MAX_PROCESSOR_EVENTS) break
      const offset = 4 + count * PROCESSOR_EVENT_BYTES
      view.setBigUint64(offset, this.processorOverrideInstances[index], true)
      view.setUint32(offset + 8, this.processorOverrideTargets[index], true)
      view.setUint32(offset + 12, 0, true)
      view.setFloat32(offset + 16, this.processorOverrideValues[index], true)
      count += 1
    }

    view.setUint32(0, count, true)
    this.eventByteCount = 4 + count * PROCESSOR_EVENT_BYTES

    return true
  }

  compareProcessorEventIndexes(view, left, right) {
    const leftOffset = 4 + left * PROCESSOR_EVENT_BYTES
    const rightOffset = 4 + right * PROCESSOR_EVENT_BYTES
    const leftProcessor = view.getBigUint64(leftOffset, true)
    const rightProcessor = view.getBigUint64(rightOffset, true)

    if (leftProcessor !== rightProcessor) return leftProcessor < rightProcessor ? -1 : 1
    const leftFrame = view.getUint32(leftOffset + 12, true)
    const rightFrame = view.getUint32(rightOffset + 12, true)

    if (leftFrame !== rightFrame) return leftFrame - rightFrame

    return view.getUint32(leftOffset + 8, true) - view.getUint32(rightOffset + 8, true)
  }

  sortProcessorEvents(view) {
    const count = view.getUint32(0, true)
    let sourceOrder = this.eventSortOrder
    let targetOrder = this.eventSortScratchOrder

    for (let index = 0; index < count; index += 1) sourceOrder[index] = index

    for (let width = 1; width < count; width *= 2) {
      for (let start = 0; start < count; start += width * 2) {
        const middle = Math.min(start + width, count)
        const end = Math.min(start + width * 2, count)
        let left = start
        let right = middle

        for (let destination = start; destination < end; destination += 1) {
          targetOrder[destination] = left < middle
            && (right >= end || this.compareProcessorEventIndexes(view, sourceOrder[left], sourceOrder[right]) <= 0)
            ? sourceOrder[left++]
            : sourceOrder[right++]
        }
      }

      const previousSource = sourceOrder
      sourceOrder = targetOrder
      targetOrder = previousSource
    }

    this.eventSortOrder = sourceOrder
    this.eventSortScratchOrder = targetOrder

    for (let index = 0; index < count; index += 1) {
      const sourceOffset = 4 + sourceOrder[index] * PROCESSOR_EVENT_BYTES

      for (let byte = 0; byte < PROCESSOR_EVENT_BYTES; byte += 1) {
        this.eventSortScratchView.setUint8(4 + index * PROCESSOR_EVENT_BYTES + byte, view.getUint8(sourceOffset + byte))
      }
    }

    for (let index = 0; index < count; index += 1) {
      const destinationOffset = 4 + index * PROCESSOR_EVENT_BYTES

      for (let byte = 0; byte < PROCESSOR_EVENT_BYTES; byte += 1) {
        view.setUint8(destinationOffset + byte, this.eventSortScratchView.getUint8(4 + index * PROCESSOR_EVENT_BYTES + byte))
      }
    }
  }

  mergeLiveProcessorEvents() {
    if (!this.eventOffset || !this.eventByteCount) return true
    const live = this.eventBufferView
    const schedule = this.scheduleEventView

    if (!schedule) return false
    const liveCount = live.getUint32(0, true)
    const scheduledCount = schedule.getUint32(0, true)
    this.indexLiveProcessorKeys(live)
    let outputCount = 0

    for (let index = 0; index < liveCount && outputCount < MAX_PROCESSOR_EVENTS; index += 1) {
      const sourceOffset = 4 + index * PROCESSOR_EVENT_BYTES
      const destinationOffset = 4 + outputCount * PROCESSOR_EVENT_BYTES

      for (let byte = 0; byte < PROCESSOR_EVENT_BYTES; byte += 1) {
        schedule.setUint8(destinationOffset + byte, live.getUint8(sourceOffset + byte))
      }

      outputCount += 1
    }

    for (let index = 0; index < scheduledCount; index += 1) {
      const sourceOffset = 4 + index * PROCESSOR_EVENT_BYTES
      const processorId = schedule.getBigUint64(sourceOffset, true)
      const target = schedule.getUint32(sourceOffset + 8, true)

      if (this.hasLiveProcessorKey(processorId, target)) continue

      if (outputCount >= MAX_PROCESSOR_EVENTS) break
      const destinationOffset = 4 + outputCount * PROCESSOR_EVENT_BYTES

      for (let byte = 0; byte < PROCESSOR_EVENT_BYTES; byte += 1) {
        schedule.setUint8(destinationOffset + byte, schedule.getUint8(sourceOffset + byte))
      }

      outputCount += 1
    }

    schedule.setUint32(0, outputCount, true)
    this.scheduleEventCount = outputCount
    this.sortProcessorEvents(schedule)

    return true
  }

  hasLiveProcessorKey(processorId, target) {
    let slot = Number(processorId % 509n)

    while (this.liveProcessorKeyUsed[slot]) {
      if (this.liveProcessorKeyInstances[slot] === processorId && this.liveProcessorKeyTargets[slot] === target) return true
      slot = (slot + 1) % this.liveProcessorKeyUsed.length
    }

    return false
  }

  indexLiveProcessorKeys(view) {
    this.liveProcessorKeyUsed.fill(0)
    const count = view.getUint32(0, true)

    for (let index = 0; index < count; index += 1) {
      const offset = 4 + index * PROCESSOR_EVENT_BYTES
      const processorId = view.getBigUint64(offset, true)
      const target = view.getUint32(offset + 8, true)
      let slot = Number(processorId % 509n)

      while (this.liveProcessorKeyUsed[slot]
        && (this.liveProcessorKeyInstances[slot] !== processorId || this.liveProcessorKeyTargets[slot] !== target)) {
        slot = (slot + 1) % this.liveProcessorKeyUsed.length
      }

      this.liveProcessorKeyUsed[slot] = 1
      this.liveProcessorKeyInstances[slot] = processorId
      this.liveProcessorKeyTargets[slot] = target
    }
  }

  prepareLiveProcessorEvents() {
    if (!this.eventOffset) return false

    if (this.eventByteCount === 0) {
      this.eventByteCount = 4
      this.eventBufferView.setUint32(0, 0, true)
    }

    return this.appendProcessorOverrideEvents(this.eventBufferView)
  }

  // The value an installed stream gives one target at a frame: its last set, or where its last ramp stands.
  automationValueAt(stream, target, frame) {
    let value

    for (const event of stream.events) {
      if (event.target !== target || event.frame > frame) continue
      value = event.ramp ? event.startValue + (Math.min(frame, event.endFrame) - event.startFrame) * event.valueStep : event.value
    }

    return value
  }

  materializeCurrentAutomationValue(processorId, targets) {
    if (!this.eventOffset) return false
    const view = this.eventBufferView

    if (this.eventByteCount === 0) {
      this.eventByteCount = 4
      view.setUint32(0, 0, true)
    }

    let count = view.getUint32(0, true)

    for (const target of targets) {
      let value

      for (const stream of this.scheduleParameterStreams || []) {
        if (stream.instanceIdValue !== processorId) continue
        const streamValue = this.automationValueAt(stream, target, this.currentTransportFrame())

        if (streamValue !== undefined) value = streamValue
      }

      if (value === undefined) continue

      if (count >= MAX_PROCESSOR_EVENTS) continue
      const offset = 4 + count * PROCESSOR_EVENT_BYTES
      view.setBigUint64(offset, processorId, true)
      view.setUint32(offset + 8, target, true)
      view.setUint32(offset + 12, 0, true)
      view.setFloat32(offset + 16, value, true)
      count += 1
    }

    view.setUint32(0, count, true)
    this.eventByteCount = 4 + count * PROCESSOR_EVENT_BYTES

    return true
  }

  flushProcessorEventAcks(result) {
    for (let index = 0; index < this.processorEventAckCount; index += 1) {
      this.postMessage({
        version: PROTOCOL_VERSION,
        type: 'processor-events-applied',
        requestId: this.processorEventAckRequestIds[index],
        revision: this.revision,
        epoch: this.transportEpoch,
        sequence: this.processorEventAckSequences[index],
        result,
      })
    }

    this.processorEventAckCount = 0
  }

  flushProcessorAutomationAcks(result) {
    for (let index = 0; index < this.processorAutomationAckCount; index += 1) {
      this.postMessage({
        version: PROTOCOL_VERSION,
        type: 'processor-automation-reenabled',
        requestId: this.processorAutomationAckRequestIds[index],
        revision: this.revision,
        epoch: this.transportEpoch,
        result,
      })
    }

    this.processorAutomationAckCount = 0
  }

  replaceRenderEnvelope(kind, envelope) {
    if (!this.malloc || !this.free || !this.memory) return this.fault('initialization-failed')

    if (kind === 'event' && this.eventOffset && envelope.byteLength <= this.eventCapacityBytes) {
      new Uint8Array(this.memory.buffer, this.eventOffset, envelope.byteLength).set(envelope)
      this.eventByteCount = envelope.byteLength

      return
    }

    const allocation = this.malloc(envelope.byteLength)

    if (!allocation) return this.fault('capacity-exceeded')
    new Uint8Array(this.memory.buffer, allocation, envelope.byteLength).set(envelope)
    const offset = `${kind}Offset`
    const byteCount = `${kind}ByteCount`

    if (this[offset]) this.free(this[offset])
    this[offset] = allocation
    this[byteCount] = envelope.byteLength

    if (kind === 'instrumentEvent') this.instrumentEventView = new DataView(this.memory.buffer, allocation, envelope.byteLength)
  }

  graphPrepareDiagnostics() {
    const envelope = this.graphPrepareEnvelope
    const snapshot = this.graphPrepareSnapshot

    if (!envelope || !snapshot) return null
    const envelopeView = new DataView(envelope.buffer, envelope.byteOffset, envelope.byteLength)
    const edgeOffset = 24 + snapshot.nodes.length * (envelopeView.getUint32(0, true) === GRAPH_ENVELOPE_VERSION_EXTERNAL_LATENCY ? 200 : 196)

    return {
      byteLength: envelope.byteLength,
      byteHash: byteHash(envelope),
      header: Array.from({ length: 6 }, (_, index) => envelopeView.getUint32(index * 4, true)),
      allocation: this.graphPrepareAllocation,
      nodeOffset: 24,
      edgeOffset,
      firstEdgeTargetProcessorIdPresent: snapshot.edges.length > 0 && envelopeView.getBigUint64(edgeOffset + 24, true) !== 0n,
      result: this.graphPrepareResult,
    }
  }

  configureInstruments(snapshot) {
    return snapshot.nodes
      .filter((node) => node.kind === 'instrument')
      .every((node) => this.configureInstrument(node.id, node.instrument))
  }

  // The publish steps of a prepared revision. A framed publish (`seam` set) runs them at the first block starting at or
  // after the seam, before that block renders, so the graph, its sources and its schedule change together. Returns whether
  // the revision was published.
  publishPrepared({ requestId, revision, continuous, staged, continuityResult, seam, sources }) {
    // A prepare-graph for another revision while the publish waited replaced the prepared graph.
    if (this.preparedSnapshot === null || this.preparedSnapshot.revision !== revision) {
      this.postMessage({ version: PROTOCOL_VERSION, type: 'graph-published', requestId, revision, result: 'rejected' })

      return false
    }

    if (!this.configureInstruments(this.preparedSnapshot)) {
      if (this.graphCancel) this.graphCancel(revision)
      this.postMessage({ version: PROTOCOL_VERSION, type: 'graph-published', requestId, revision, result: 'rejected' })
      this.postMessage({ version: PROTOCOL_VERSION, type: 'graph-continuity', revision, result: 'rejected' })

      return false
    }

    const publishResult = this.graphPublish ? this.graphPublish(revision) : -1

    if (publishResult !== 0) {
      if (this.graphCancel) this.graphCancel(revision)
      this.postMessage({ version: PROTOCOL_VERSION, type: 'graph-published', requestId, revision, result: 'rejected' })
      this.postMessage({ version: PROTOCOL_VERSION, type: 'graph-continuity', revision, result: continuityResultForCoreResult(publishResult) })

      return false
    }

    // An adoption keeps every target of the playing graph, so live edits in flight render on the next block and are
    // acknowledged then. Any other publish starts a graph that owns no live state.
    if (!continuous) {
      this.flushProcessorEventAcks('rejected')
      this.flushProcessorAutomationAcks('rejected')
      this.processorOverrideCount = 0
      this.processorOverrideActive.fill(0)
      this.eventByteCount = 0
      this.resetInstrumentEvents(false)
    }

    this.revision = revision
    this.publishedSnapshot = this.preparedSnapshot

    // The core takes a source table only for the graph it has published, so it follows the publish. The graph cannot be
    // taken back by now, so a table the core refuses leaves the session inconsistent and is a fault.
    if (sources && !this.applySources(sources, revision, this.transportEpoch)) this.fault('core-error')

    if (staged && staged.schedule.revision === revision) this.commitSchedule(staged, true, seam)
    this.postMessage({ version: PROTOCOL_VERSION, type: 'graph-continuity', revision, result: continuityResult })
    this.postMessage({ version: PROTOCOL_VERSION, type: 'graph-published', requestId, revision, result: 'published' })

    return true
  }

  // Rejects a framed publish that has not reached its seam: the prepared graph is cancelled as a refusal does. A
  // revision narrows it to that publication, which the controller abandoned.
  rejectPendingPublication(revision) {
    const pending = this.pendingPublication

    if (!pending || (revision !== undefined && pending.revision !== revision)) return
    this.pendingPublication = null

    if (this.graphCancel) this.graphCancel(pending.revision)
    this.postMessage({ version: PROTOCOL_VERSION, type: 'graph-published', requestId: pending.requestId, revision: pending.revision, result: 'rejected' })
  }

  currentTransportFrame() {
    return this.transportRunning
      ? this.transportFrame + this.framesProcessed - this.transportProcessOrigin
      : this.transportFrame
  }

  resetScheduleCursors(frame, instrumentFrame = frame) {
    this.scheduleCursor = 0
    this.scheduleInstrumentCursor = 0

    if (this.scheduleInstrumentEvents) {
      while (this.scheduleInstrumentCursor < this.scheduleInstrumentEvents.length
        && this.scheduleInstrumentEvents[this.scheduleInstrumentCursor].frame < instrumentFrame) {
        this.scheduleInstrumentCursor += 1
      }

      this.scheduleCursor = this.scheduleInstrumentCursor
    }

    if (!this.scheduleParameterStreams) return

    for (const stream of this.scheduleParameterStreams) {
      stream.cursor = 0

      for (const ramp of stream.activeRamps) ramp.event = null

      while (stream.cursor < stream.events.length && stream.events[stream.cursor].frame < frame) {
        const event = stream.events[stream.cursor]

        if (event.ramp && event.endFrame > frame) {
          stream.activeRamps[event.rampIndex].event = event
        }

        stream.cursor += 1
        this.scheduleCursor += 1
      }
    }
  }

  installSchedule(message) {
    const schedule = message.schedule
    // A schedule for the prepared revision is staged: the publish of that revision swaps it in, so no block plays the
    // new graph with the old schedule.
    const staged = schedule && this.preparedSnapshot && schedule.revision === this.preparedSnapshot.revision && schedule.revision > this.revision
    const snapshot = staged ? this.preparedSnapshot : this.publishedSnapshot

    if (!this.ready || !snapshot || !Number.isInteger(message.requestId)
      || !schedule || !Number.isInteger(schedule.revision) || (!staged && schedule.revision !== this.revision)
      || !Number.isInteger(schedule.transportEpoch) || schedule.transportEpoch !== this.transportEpoch
      || !Array.isArray(schedule.events) || schedule.events.length > 256) return this.scheduleResult(message, 'rejected')
    const targets = new Map()
    const parameterStreams = new Map()
    const instrumentEvents = []

    for (const node of snapshot.nodes) {
      if (node.mixer) {
        for (const target of node.mixer.parameterTargets) {
          targets.set(`parameter:${node.id}::${target.id}`, {
            kind: 'parameter',
            instanceId: node.mixer.instanceId,
            instanceIdValue: BigInt(node.mixer.instanceId),
            target: target.target,
          })
        }
      }

      for (const processor of node.processorOrder) {
        for (const target of processor.parameterTargets) {
          targets.set(`parameter:${node.id}:${processor.id}:${target.id}`, {
            kind: 'parameter',
            instanceId: processor.instanceId,
            instanceIdValue: BigInt(processor.instanceId),
            target: target.target,
          })
        }
      }

      if (node.kind === 'instrument') targets.set(`instrument:${node.id}`, {
        kind: 'instrument',
        nodeId: stableId(node.id),
        parameterTargets: new Set(node.instrument && node.instrument.parameterTargets ? node.instrument.parameterTargets.map((parameter) => parameter.target) : []),
      })
    }

    let previousFrame = -1
    let previousSequence = 0

    for (const event of schedule.events) {
      if (!isRecord(event)) return this.scheduleResult(message, 'rejected')
      const isExpression = event.type === 'instrument-expression'
      const isInstrumentParameter = event.type === 'instrument-parameter'
      const isNote = event.type === 'note-on' || event.type === 'note-off' || isExpression
      const targetsInstrument = event.target && event.target.kind === 'instrument'

      const key = targetsInstrument
        ? `instrument:${event.target.trackId}`
        : event.target && event.target.scope === 'master'
          ? `parameter:${snapshot.masterNodeId}:${event.target.effectInstanceId || ''}:${event.target.parameterId}`
          : event.target ? `parameter:${event.target.trackId}:${event.target.effectInstanceId || ''}:${event.target.parameterId}` : ''

      const malformedRamp = event.type === 'parameter-ramp'
        && (!Number.isSafeInteger(event.startFrame) || !Number.isSafeInteger(event.endFrame)
          || event.startFrame !== event.frame || event.endFrame <= event.startFrame || event.interpolation !== 'linear'
          || !Number.isFinite(event.startValue) || !Number.isFinite(event.endValue))

      const malformedParameter = event.type !== 'parameter-ramp' && !isNote && !Number.isFinite(event.value)

      const unknownInstrumentParameter = isInstrumentParameter
        && (!Number.isInteger(event.parameterTarget) || !targets.has(key) || !targets.get(key).parameterTargets.has(event.parameterTarget))

      const malformedNote = isExpression
        ? !Object.hasOwn(instrumentEventKinds, event.expression) || instrumentEventKinds[event.expression] < 6
          || !Number.isInteger(event.noteId) || event.noteId < 0 || !expressionValueValid(event.expression, event.value)
        : isNote
          && (!Number.isInteger(event.noteId) || event.noteId < 1
            || !Number.isInteger(event.pitch) || event.pitch < 0 || event.pitch > 127
            || (event.type === 'note-on' && (!Number.isFinite(event.velocity) || event.velocity < 0 || event.velocity > 1)))

      if (!Number.isSafeInteger(event.frame) || event.frame < 0 || !Number.isInteger(event.sequence)
        || event.sequence <= previousSequence || event.frame < previousFrame || !targets.has(key)
        || (isNote || isInstrumentParameter) !== targetsInstrument
        || !['note-on', 'note-off', 'instrument-expression', 'instrument-parameter', 'parameter-set', 'parameter-restore', 'parameter-ramp'].includes(event.type)
        || malformedRamp || malformedParameter || malformedNote || unknownInstrumentParameter) {
        return this.scheduleResult(message, 'rejected')
      }

      const target = targets.get(key)
      previousFrame = event.frame
      previousSequence = event.sequence

      if (target.kind === 'instrument') {
        instrumentEvents.push({
          frame: event.frame,
          nodeId: target.nodeId,
          noteId: isInstrumentParameter ? 0n : BigInt(event.noteId),
          sequence: BigInt(event.sequence),
          type: isInstrumentParameter ? instrumentEventKinds.parameter : isExpression ? instrumentEventKinds[event.expression] : event.type === 'note-on' ? 1 : 2,
          pitch: isInstrumentParameter ? event.parameterTarget : isExpression ? 0 : event.pitch,
          value: isInstrumentParameter || isExpression ? event.value : event.type === 'note-on' ? event.velocity : 0,
        })
        continue
      }

      let stream = parameterStreams.get(target.instanceId)

      if (!stream) {
        stream = {
          instanceId: target.instanceId,
          instanceIdValue: target.instanceIdValue,
          cursor: 0,
          activeRamps: [],
          rampTargets: new Map(),
          events: [],
        }
        parameterStreams.set(target.instanceId, stream)
      }

      if (event.type === 'parameter-ramp') {
        let rampIndex = stream.rampTargets.get(target.target)

        if (rampIndex === undefined) {
          rampIndex = stream.activeRamps.length
          stream.rampTargets.set(target.target, rampIndex)
          stream.activeRamps.push({ event: null })
        }

        stream.events.push({
          frame: event.frame,
          ramp: true,
          target: target.target,
          rampIndex,
          startFrame: event.startFrame,
          endFrame: event.endFrame,
          startValue: event.startValue,
          valueStep: (event.endValue - event.startValue) / (event.endFrame - event.startFrame),
        })
      } else {
        stream.events.push({
          frame: event.frame,
          ramp: false,
          target: target.target,
          value: event.value,
        })
      }
    }

    const built = {
      schedule,
      parameterStreams: Array.from(parameterStreams.values()).sort((left, right) => left.instanceId - right.instanceId),
      instrumentEvents,
    }

    if (staged) this.stagedSchedule = built
    else this.commitSchedule(built, false)
    this.scheduleResult(message, 'installed')
  }

  // Instrument events resume at `instrumentFrame`: a framed publish's seam, which is behind the block that applies it, so
  // the events in between fire at that block's first sample. Parameter events and seeds stay at the block start, because
  // the render drops a parameter event already behind it; the seed there already holds the value those events set.
  commitSchedule({ schedule, parameterStreams, instrumentEvents }, seed, instrumentFrame) {
    this.schedule = schedule
    this.scheduleParameterStreams = parameterStreams
    this.scheduleInstrumentEvents = instrumentEvents
    const frame = this.currentTransportFrame()
    this.resetScheduleCursors(frame, instrumentFrame)

    if (seed) this.seedScheduleValues(frame)
  }

  // A failed apply leaves the old schedule playing. Its parameter events between the seam and this block start would
  // expire unseen, so they are seeded here as a successful publish seeds the new schedule's.
  keepScheduleAt(frame, instrumentFrame) {
    if (!this.scheduleParameterStreams) return
    this.resetScheduleCursors(frame, instrumentFrame)
    this.seedScheduleValues(frame)
  }

  // A publish drops the core's held mixer values for every retained node. Each automated target that is not ramping
  // gets the value it holds now as a set at this frame, ahead of the events the schedule already has here.
  seedScheduleValues(frame) {
    for (const stream of this.scheduleParameterStreams) {
      const seeds = []

      for (const target of new Set(stream.events.slice(0, stream.cursor).map((event) => event.target))) {
        const ramp = stream.rampTargets.get(target)

        if (ramp !== undefined && stream.activeRamps[ramp].event) continue
        seeds.push({ frame, ramp: false, target, value: this.automationValueAt(stream, target, frame) })
      }

      stream.events.splice(stream.cursor, 0, ...seeds)
    }
  }

  scheduleResult(message, result) {
    if (Number.isInteger(message && message.requestId)) this.postMessage({
      version: PROTOCOL_VERSION, type: 'schedule-installed', requestId: message.requestId,
      revision: message.schedule && message.schedule.revision, epoch: message.schedule && message.schedule.transportEpoch, result,
    })
  }

  configureInstrument(nodeId, state) {
    if (!this.memory || !this.malloc || !this.free || !state) return false
    const node = stableId(nodeId)

    if (state.kind === 'synth') {
      if (!this.synthConfigure) return false
      const allocation = this.malloc(272)

      if (!allocation) return false
      const view = new DataView(this.memory.buffer, allocation, 272)
      view.setUint32(0, 1, true)
      view.setUint32(4, 0xA341316C, true)

      const oscillators = state.oscillators || [
        { enabled: true, waveform: 0, level: 0.5, octave: 0, semitone: 0, detuneCents: 0, morph: 0 },
        { enabled: true, waveform: 0, level: 0.5, octave: 0, semitone: 0, detuneCents: 0, morph: 0 },
      ]

      oscillators.forEach((oscillator, index) => {
        const offset = 8 + index * 24
        view.setUint32(offset, oscillator.enabled ? 1 : 0, true)
        view.setUint32(offset + 4, oscillator.waveform, true)
        view.setFloat32(offset + 8, oscillator.level, true)
        view.setInt32(offset + 12, oscillator.octave, true)
        view.setInt32(offset + 16, oscillator.semitone, true)
        view.setFloat32(offset + 20, oscillator.detuneCents, true)
        view.setFloat32(164 + index * 4, oscillator.morph, true)
      })
      view.setUint32(56, state.noiseEnabled ? 1 : 0, true)
      view.setFloat32(60, state.noiseLevel, true)
      view.setUint32(64, state.filterEnabled ? 1 : 0, true)
      view.setUint32(68, state.filterMode, true)
      view.setFloat32(72, state.filterCutoffHz, true)
      view.setFloat32(76, state.filterResonance, true)
      view.setFloat32(80, state.filterKeyTracking, true)
      view.setFloat32(84, state.filterEnvelopeAmountOctaves, true)
      view.setFloat32(88, state.filterAttackMs, true)
      view.setFloat32(92, state.filterDecayMs, true)
      view.setFloat32(96, state.filterSustain, true)
      view.setFloat32(100, state.filterReleaseMs, true)
      view.setFloat32(104, state.ampAttackMs, true)
      view.setFloat32(108, state.ampDecayMs, true)
      view.setFloat32(112, state.ampSustain, true)
      view.setFloat32(116, state.ampReleaseMs, true)
      view.setUint32(120, state.lfoEnabled ? 1 : 0, true)
      view.setUint32(124, state.lfoWaveform, true)
      view.setFloat32(128, state.lfoRateHz, true)
      view.setFloat32(132, state.lfoPitchCents, true)
      view.setFloat32(136, state.lfoFilterOctaves, true)
      view.setFloat32(140, state.lfoAmplitude, true)
      view.setFloat32(144, state.lfoPan, true)
      view.setFloat32(148, state.outputGain, true)
      view.setFloat32(152, state.outputPan, true)
      view.setUint32(156, state.filterSlope ?? 0, true)
      view.setFloat32(160, state.filterHighpassHz ?? 20, true)
      view.setUint32(172, state.hiQuality ? 1 : 0, true)
      view.setUint32(176, state.voiceMode ?? 0, true)
      view.setUint32(180, state.legato ? 1 : 0, true)
      view.setUint32(184, state.retrigger === false ? 1 : 0, true)
      view.setFloat32(188, state.glideMs ?? 0, true)
      view.setFloat32(192, state.thickness ?? 0, true)
      view.setFloat32(196, state.spread ?? 0, true)
      view.setFloat32(200, state.strength ?? 0, true)
      view.setFloat32(204, state.drift ?? 0, true)
      view.setUint32(208, state.lfoSync ? 1 : 0, true)
      view.setUint32(212, state.lfoDivision ?? 0, true)
      view.setUint32(216, state.lfoRetrigger === false ? 1 : 0, true)
      view.setFloat32(220, 1 - (state.velocityToVolume ?? 1), true)

      // An unfilled slot is the core's zero words: no destination.
      for (let slot = 0; slot < 3; slot += 1) {
        const modulation = state.modulation && state.modulation[slot]

        view.setUint32(224 + slot * 4, modulation ? modulation.source : 0, true)
        view.setUint32(236 + slot * 4, modulation ? modulation.destination : 0, true)
        view.setFloat32(248 + slot * 4, modulation ? modulation.amount : 0, true)
      }

      view.setFloat32(260, state.pitchBendRange ?? 2, true)
      view.setUint32(264, state.notePitchBend === false ? 0 : 1, true)
      view.setFloat32(268, state.transpose ?? 0, true)

      const result = this.synthConfigure(node, allocation) === 0
      this.free(allocation)

      return result
    }

    if (state.kind === 'granular') {
      const asset = state.assetId === '' ? undefined : this.assets.get(state.assetId)

      if ((state.assetId !== '' && !asset) || !this.granularConfigure) return false
      // daw_audio_granular_state as wasm32 lays it out: the 64-bit asset handle sits on an 8-byte boundary (offset 8), which
      // pads the struct to 120 bytes. The padding is zeroed: the core compares by value, but a heap's leftovers should not reach it.
      const allocation = this.malloc(120)

      if (!allocation) return false
      new Uint8Array(this.memory.buffer, allocation, 120).fill(0)
      const view = new DataView(this.memory.buffer, allocation, 120)
      view.setUint32(0, 1, true)
      view.setBigUint64(8, asset?.handle.value ?? 0n, true)
      view.setUint32(16, state.seed, true)
      view.setUint32(20, state.maxGrains, true)
      view.setFloat32(24, state.shape, true)
      view.setUint32(28, state.freeze ? 1 : 0, true)
      ;[state.grainSizeMs, state.densityHz, state.position, state.spray, state.pitchSemitones, state.reverseProbability, state.stereoSpread]
        .forEach((value, index) => view.setFloat32(32 + index * 4, value, true))
      view.setUint32(60, state.rootNote ?? 60, true)
      ;[state.volumeDb ?? 0, state.ampAttackMs ?? 1, state.ampDecayMs ?? 0, state.ampSustain ?? 1, state.ampReleaseMs ?? 50, state.keyFollow ?? 1, state.velocityToVolume ?? 1]
        .forEach((value, index) => view.setFloat32(64 + index * 4, value, true))
      view.setFloat32(92, state.jitter ?? 0, true)
      view.setUint32(96, state.scan ? 1 : 0, true)
      view.setFloat32(100, state.scanSpeed ?? 1, true)
      view.setFloat32(104, state.scanDistance ?? 0.25, true)
      view.setUint32(108, state.scanLoop === false ? 0 : 1, true)
      view.setUint32(112, state.hiQuality === false ? 0 : 1, true)
      const result = this.granularConfigure(node, allocation) === 0
      this.free(allocation)

      return result
    }

    if (!this.samplerConfigure || !Array.isArray(state.zones) || state.zones.length > (state.kind === 'drum-rack' ? 128 : 32)) return false
    // The 92-byte state is followed by 4 bytes of padding, so the 104-byte zones start 8-byte aligned.
    const allocation = this.malloc(96 + state.zones.length * 104)

    if (!allocation) return false
    new Uint8Array(this.memory.buffer, allocation, 96 + state.zones.length * 104).fill(0)
    const view = new DataView(this.memory.buffer, allocation, 96 + state.zones.length * 104)
    view.setUint32(0, 1, true)
    view.setUint32(4, state.zones.length, true)
    ;[state.ampAttackMs, state.ampDecayMs, state.ampSustain, state.ampReleaseMs].forEach((value, index) => view.setFloat32(8 + index * 4, value, true))
    view.setUint32(24, state.filterEnabled ? 1 : 0, true)
    view.setUint32(28, state.filterMode === 'lowpass' ? 0 : state.filterMode === 'highpass' ? 1 : state.filterMode === 'bandpass' ? 2 : 3, true)
    view.setFloat32(32, state.filterCutoffHz, true)
    view.setFloat32(36, state.filterResonance, true)
    view.setFloat32(40, state.filterEnvelopeAmount, true)
    view.setFloat32(44, state.filterAttackMs, true)
    view.setFloat32(48, state.filterDecayMs, true)
    view.setFloat32(52, state.filterSustain, true)
    view.setFloat32(56, state.filterReleaseMs, true)
    view.setUint32(60, state.lfoEnabled ? 1 : 0, true)
    view.setFloat32(64, state.lfoRateHz, true)
    view.setFloat32(68, state.lfoPitchCents, true)
    view.setFloat32(72, state.lfoFilterHz, true)
    view.setFloat32(76, state.lfoAmplitude, true)
    view.setFloat32(80, state.lfoPan, true)
    view.setUint32(84, state.retrigger ? 1 : 0, true)
    view.setUint32(88, state.interpolation === 'normal' ? 0 : state.interpolation === 'good' ? 1 : 2, true)

    for (let index = 0; index < state.zones.length; index += 1) {
      const zone = state.zones[index]
      const asset = this.assets.get(zone.assetId)

      if (!asset) {
        this.free(allocation)

        return false
      }

      const offset = allocation + 96 + index * 104
      view.setBigUint64(offset - allocation, asset.handle.value, true)
      ;[zone.keyLow, zone.keyHigh, zone.velocityLow, zone.velocityHigh, zone.rootNote].forEach((value, integerIndex) => view.setUint32(offset - allocation + 8 + integerIndex * 4, value, true))
      view.setFloat32(offset - allocation + 28, zone.tuneCents, true)
      view.setFloat32(offset - allocation + 32, zone.gain, true)
      view.setFloat32(offset - allocation + 36, zone.pan, true)
      ;[zone.roundRobinGroup, zone.roundRobinIndex, zone.playbackMode === 'one-shot' ? 0 : zone.playbackMode === 'forward-loop' ? 1 : 2, zone.startFrame, zone.endFrame, zone.loopStartFrame, zone.loopEndFrame, zone.crossfadeFrameCount, zone.chokeGroup]
        .forEach((value, integerIndex) => view.setUint32(offset - allocation + 40 + integerIndex * 4, value, true))
      view.setUint32(offset - allocation + 76, zone.envelopeMode === 'trigger' ? 1 : 0, true)
      // A pad's own envelope (a null Hold is infinite), the velocity floor, Reverse and the AHD flag.
      const envelope = zone.padEnvelope
      view.setFloat32(offset - allocation + 80, envelope?.attackMs ?? 0, true)
      view.setFloat32(offset - allocation + 84, envelope === undefined ? 0 : envelope.holdMs ?? Infinity, true)
      view.setFloat32(offset - allocation + 88, envelope?.decayMs ?? 0, true)
      view.setFloat32(offset - allocation + 92, zone.velocityFloor ?? 0, true)
      view.setUint32(offset - allocation + 96, zone.reverse ? 1 : 0, true)
      view.setUint32(offset - allocation + 100, envelope === undefined ? 0 : 1, true)
    }

    const result = this.samplerConfigure(node, allocation, allocation + 96) === 0
    this.free(allocation)

    return result
  }

  pagedAssetRegistrationResult(message, result, handle) {
    this.postMessage({
      version: PROTOCOL_VERSION,
      type: 'paged-asset-registered',
      requestId: message.requestId,
      generation: message.generation,
      assetId: isString(message.asset?.assetId) ? message.asset.assetId : '',
      result,
      handle: result === 'registered' && handle ? { slot: handle.slot, generation: handle.generation } : undefined,
    })
  }

  registerPagedAsset(message) {
    if (!this.ready || !this.pagedAssetCreate || !this.memory
      || !Number.isInteger(message.requestId) || !Number.isInteger(message.generation)
      || !message.asset) return this.pagedAssetRegistrationResult(message, 'invalid-asset')

    if (message.generation < this.assetGeneration) return this.pagedAssetRegistrationResult(message, 'stale-generation')

    if (message.generation > this.assetGeneration) {
      this.releaseAllAssets()
      this.assetGeneration = message.generation
    }

    const asset = message.asset

    if (!Number.isInteger(asset.frameCount) || asset.frameCount < 1
      || !Number.isInteger(asset.sampleRateHz) || asset.sampleRateHz < 1
      || !Number.isInteger(asset.channelCount) || asset.channelCount < 1
      || asset.channelCount > PAGED_MAX_CHANNELS || !isString(asset.assetId) || asset.assetId.length === 0) {
      return this.pagedAssetRegistrationResult(message, 'invalid-asset')
    }

    const existing = this.pagedAssets.get(asset.assetId)

    if (existing) {
      existing.retainCount += 1

      return this.pagedAssetRegistrationResult(message, 'registered', existing.handle)
    }

    const frameCount = unsignedI64(asset.frameCount)

    if (frameCount === null) return this.pagedAssetRegistrationResult(message, 'invalid-asset')
    const result = this.pagedAssetCreate(frameCount, asset.sampleRateHz, asset.channelCount, this.pagedHandleOffset)

    if (result !== CORE_OK) return this.pagedAssetRegistrationResult(message, result === CORE_CAPACITY ? 'capacity-exceeded' : 'invalid-asset')
    const handleValue = new DataView(this.memory.buffer, this.pagedHandleOffset, 8).getBigUint64(0, true)
    const handle = handleFromValue(handleValue)

    if (handle === null) return this.pagedAssetRegistrationResult(message, 'invalid-asset')
    this.pagedAssets.set(asset.assetId, { asset, handle, retainCount: 1 })

    return this.pagedAssetRegistrationResult(message, 'registered', handle)
  }

  pageWriteResult(message, result) {
    this.postMessage({
      version: PROTOCOL_VERSION,
      type: 'asset-page-written',
      requestId: message.requestId,
      generation: message.generation,
      assetId: isString(message.assetId) ? message.assetId : '',
      pageIndex: message.pageIndex,
      result,
    })
  }

  writeAssetPage(message) {
    const asset = this.pagedAssets.get(message.assetId)

    if (!this.ready || !asset || message.generation !== this.assetGeneration
      || !Number.isSafeInteger(message.pageIndex) || message.pageIndex < 0
      || !Number.isSafeInteger(message.validFrames) || message.validFrames < 1
      || message.validFrames > this.pagedPageFrames
      || !Array.isArray(message.planes) || message.planes.length !== asset.asset.channelCount
      || !message.planes.every((plane) => plane instanceof Float32Array && plane.length === message.validFrames)) {
      return this.pageWriteResult(message, message.generation !== this.assetGeneration ? 'stale-generation' : 'invalid-page')
    }

    const pageIndex = unsignedI64(message.pageIndex)

    if (pageIndex === null) return this.pageWriteResult(message, 'invalid-page')
    const pageOffset = message.pageIndex * this.pagedPageFrames

    if (!isSafeInteger(pageOffset)) return this.pageWriteResult(message, 'invalid-page')
    const expectedFrames = Math.min(this.pagedPageFrames, asset.asset.frameCount - pageOffset)

    if (message.validFrames !== expectedFrames) return this.pageWriteResult(message, 'invalid-page')

    for (let channel = 0; channel < asset.asset.channelCount; channel += 1) {
      this.pagedStagePlanes[channel].set(message.planes[channel])
    }

    const result = this.pagedAssetWrite(
      asset.handle.value,
      pageIndex,
      message.validFrames,
      asset.asset.channelCount,
      this.pagedStageAllocation,
    )

    return this.pageWriteResult(message,
      result === CORE_OK ? 'written' : result === CORE_CAPACITY ? 'capacity-exceeded' : result === CORE_ASSET_IN_USE ? 'asset-in-use' : 'invalid-page')
  }

  rangePreparationResult(message, result, preparationId, firstMissingPage) {
    this.postMessage({
      version: PROTOCOL_VERSION,
      type: 'asset-range-prepared',
      requestId: message.requestId,
      generation: message.generation,
      assetId: isString(message.assetId) ? message.assetId : '',
      result,
      preparationId,
      firstMissingPage,
    })
  }

  prepareAssetRange(message) {
    const asset = this.pagedAssets.get(message.assetId)

    if (!this.ready || !asset || message.generation !== this.assetGeneration) {
      return this.rangePreparationResult(message, message.generation !== this.assetGeneration ? 'stale-generation' : 'invalid-range')
    }

    const sourceOffsetFrame = unsignedI64(message.sourceOffsetFrame)
    const sourceFrameCount = unsignedI64(message.sourceFrameCount)

    if (sourceOffsetFrame === null || sourceFrameCount === null) {
      return this.rangePreparationResult(message, 'invalid-range')
    }

    const preparationId = this.nextPreparationId
    this.nextPreparationId += 1

    const result = this.pagedAssetPrepare(
      asset.handle.value,
      sourceOffsetFrame,
      sourceFrameCount,
      message.interpolationGuardFrames,
      this.pagedHandleOffset,
      this.pagedMissingPageOffset,
    )

    if (result === CORE_OK) {
      const handleValue = new DataView(this.memory.buffer, this.pagedHandleOffset, 8).getBigUint64(0, true)

      if (handleFromValue(handleValue) === null) return this.rangePreparationResult(message, 'invalid-range')
      this.pagedPreparations.set(preparationId, { handle: handleValue, assetId: message.assetId })

      return this.rangePreparationResult(message, 'prepared', preparationId)
    }

    if (result === CORE_NO_DATA) {
      const firstMissingPageValue = new DataView(this.memory.buffer, this.pagedMissingPageOffset, 8).getBigUint64(0, true)
      const firstMissingPage = Number(firstMissingPageValue)

      if (!isSafeInteger(firstMissingPage)) return this.rangePreparationResult(message, 'invalid-range')

      return this.rangePreparationResult(message, 'missing-page', undefined, firstMissingPage)
    }

    return this.rangePreparationResult(message, result === CORE_CAPACITY ? 'capacity-exceeded' : 'invalid-range')
  }

  preparedSourcesResult(message, result) {
    this.postMessage({
      version: PROTOCOL_VERSION,
      type: 'prepared-sources-scheduled',
      requestId: message.requestId,
      revision: message.revision,
      epoch: message.epoch,
      result,
    })
  }

  schedulePreparedSources(message) {
    if (!this.ready || !this.pagedSourceSchedule || message.revision !== this.revision
      || message.epoch !== this.transportEpoch || !Array.isArray(message.events) || message.events.length > 256) {
      return this.preparedSourcesResult(message, 'rejected')
    }

    let previousSequence = 0

    for (const event of message.events) {
      const preparation = this.pagedPreparations.get(event.preparationId)

      if (!preparation || event.epoch !== message.epoch || event.sequence <= previousSequence) {
        return this.preparedSourcesResult(message, 'rejected')
      }

      const sequence = unsignedI64(event.sequence)
      const startFrame = signedI64(event.startFrame)
      const stopFrame = signedI64(event.stopFrame)
      const sourceOffsetFrame = unsignedI64(event.sourceOffsetFrame)
      const sourceFrameCount = unsignedI64(event.sourceFrameCount)
      const fadeInStartFrame = signedI64(event.fadeInStartFrame)
      const fadeInEndFrame = signedI64(event.fadeInEndFrame)
      const fadeOutStartFrame = signedI64(event.fadeOutStartFrame)
      const fadeOutEndFrame = signedI64(event.fadeOutEndFrame)

      if ([sequence, startFrame, stopFrame, sourceOffsetFrame, sourceFrameCount,
        fadeInStartFrame, fadeInEndFrame, fadeOutStartFrame, fadeOutEndFrame]
        .some((value) => value === null)) {
        return this.preparedSourcesResult(message, 'rejected')
      }

      const result = this.pagedSourceSchedule(
        event.epoch,
        sequence,
        stableId(event.sourceNodeId),
        preparation.handle,
        startFrame,
        stopFrame,
        sourceOffsetFrame,
        sourceFrameCount,
        event.sourceOffsetFraction || 0,
        event.gain,
        fadeInStartFrame,
        fadeInEndFrame,
        fadeOutStartFrame,
        fadeOutEndFrame,
        event.fadeInCurve || 0,
        event.fadeInCurvePosition ?? 0.5,
        event.fadeOutCurve || 0,
        event.fadeOutCurvePosition ?? 0.5,
        event.playbackRate ?? 1,
      )

      if (result !== CORE_OK) return this.preparedSourcesResult(message, 'rejected')
      previousSequence = event.sequence
    }

    return this.preparedSourcesResult(message, 'scheduled')
  }

  sourcesReplacedResult(message, result) {
    this.postMessage({
      version: PROTOCOL_VERSION,
      type: 'sources-replaced',
      requestId: message.requestId,
      revision: message.revision,
      epoch: message.epoch,
      result,
    })
  }

  replaceSources(message) {
    const bytes = this.ready && message.revision === this.revision ? this.encodeSources(message) : null
    const applied = bytes !== null && this.applySources(bytes, message.revision, message.epoch)
    this.sourcesReplacedResult(message, applied ? 'replaced' : 'rejected')
  }

  // The core's byte table for a set of sources, or null when the set is invalid for the transport epoch or the assets and
  // preparations registered now. `nodeIds` names the source nodes of a graph that is not published yet, which a table
  // held for its publication must target.
  encodeSources(message, nodeIds) {
    const all = [
      ...(Array.isArray(message.ordinary) ? message.ordinary.map((event) => ({ kind: 0, event })) : []),
      ...(Array.isArray(message.prepared) ? message.prepared.map((event) => ({ kind: 1, event })) : []),
    ].sort((left, right) => left.event.sequence - right.event.sequence)

    if (!this.sourceReplace || message.epoch !== this.transportEpoch || all.length > 256) return null
    const handles = []
    let previousSequence = 0

    for (const entry of all) {
      const event = entry.event
      const preparation = entry.kind === 1 ? this.pagedPreparations.get(event.preparationId) : null

      if (!event || event.version !== 1 || event.epoch !== message.epoch
        || !Number.isSafeInteger(event.sequence) || event.sequence <= previousSequence
        || !isString(event.sourceNodeId) || event.sourceNodeId.length === 0 || nodeIds && !nodeIds.has(event.sourceNodeId)
        || entry.kind === 0 && (!isString(event.assetId) || !this.assets.has(event.assetId))
        || entry.kind === 1 && !preparation
        || !Number.isSafeInteger(event.startFrame) || !Number.isSafeInteger(event.stopFrame) || event.stopFrame <= event.startFrame
        || !Number.isSafeInteger(event.sourceOffsetFrame) || event.sourceOffsetFrame < 0
        || !Number.isSafeInteger(event.sourceFrameCount) || event.sourceFrameCount < 1 || !isPlaybackRate(event.playbackRate) || !Number.isFinite(event.gain)
        || !Number.isSafeInteger(event.fadeInStartFrame) || !Number.isSafeInteger(event.fadeInEndFrame) || event.fadeInEndFrame < event.fadeInStartFrame
        || !Number.isSafeInteger(event.fadeOutStartFrame) || !Number.isSafeInteger(event.fadeOutEndFrame) || event.fadeOutEndFrame < event.fadeOutStartFrame
        || event.sourceOffsetFraction !== undefined && (!Number.isFinite(event.sourceOffsetFraction) || event.sourceOffsetFraction < 0 || event.sourceOffsetFraction >= 1)
        || event.fadeInCurve !== undefined && (!Number.isFinite(event.fadeInCurve) || event.fadeInCurve < -1 || event.fadeInCurve > 1)
        || event.fadeInCurvePosition !== undefined && (!Number.isFinite(event.fadeInCurvePosition) || event.fadeInCurvePosition < 0 || event.fadeInCurvePosition > 1)
        || event.fadeOutCurve !== undefined && (!Number.isFinite(event.fadeOutCurve) || event.fadeOutCurve < -1 || event.fadeOutCurve > 1)
        || event.fadeOutCurvePosition !== undefined && (!Number.isFinite(event.fadeOutCurvePosition) || event.fadeOutCurvePosition < 0 || event.fadeOutCurvePosition > 1)) {
        return null
      }

      const asset = entry.kind === 0 ? this.assets.get(event.assetId) : null
      handles.push({ entry, handle: entry.kind === 0 ? asset.handle.value : preparation.handle })
      previousSequence = event.sequence
    }

    const bytes = new ArrayBuffer(4 + all.length * 128)
    const view = new DataView(bytes)
    view.setUint32(0, all.length, true)
    let offset = 4

    for (const { entry, handle } of handles) {
      const event = entry.event
      view.setUint32(offset, entry.kind, true)
      view.setUint32(offset + 4, 0, true)
      view.setBigUint64(offset + 8, BigInt(event.sequence), true)
      view.setBigUint64(offset + 16, stableId(event.sourceNodeId), true)
      view.setBigUint64(offset + 24, handle, true)
      view.setBigInt64(offset + 32, BigInt(event.startFrame), true)
      view.setBigInt64(offset + 40, BigInt(event.stopFrame), true)
      view.setBigUint64(offset + 48, BigInt(event.sourceOffsetFrame), true)
      view.setBigUint64(offset + 56, BigInt(event.sourceFrameCount), true)
      view.setFloat32(offset + 64, event.gain, true)
      view.setBigInt64(offset + 68, BigInt(event.fadeInStartFrame), true)
      view.setBigInt64(offset + 76, BigInt(event.fadeInEndFrame), true)
      view.setBigInt64(offset + 84, BigInt(event.fadeOutStartFrame), true)
      view.setBigInt64(offset + 92, BigInt(event.fadeOutEndFrame), true)
      view.setFloat32(offset + 100, event.sourceOffsetFraction || 0, true)
      view.setFloat32(offset + 104, event.fadeInCurve || 0, true)
      view.setFloat32(offset + 108, event.fadeInCurvePosition ?? 0.5, true)
      view.setFloat32(offset + 112, event.fadeOutCurve || 0, true)
      view.setFloat32(offset + 116, event.fadeOutCurvePosition ?? 0.5, true)
      view.setFloat64(offset + 120, event.playbackRate ?? 1, true)
      offset += 128
    }

    return new Uint8Array(bytes)
  }

  // Swaps the core's source table for an encoded one. The core validates it against the graph published now.
  applySources(bytes, revision, epoch) {
    const allocation = this.malloc(bytes.byteLength)

    if (!allocation) return false
    new Uint8Array(this.memory.buffer, allocation, bytes.byteLength).set(bytes)
    const result = this.sourceReplace(revision, epoch, allocation, bytes.byteLength)
    this.free(allocation)

    return result === CORE_OK
  }

  releaseAssetPreparation(message) {
    const preparation = this.pagedPreparations.get(message.preparationId)

    const result = preparation && message.generation === this.assetGeneration
      ? this.pagedPreparationRelease(preparation.handle)
      : -1

    const mapped = result === CORE_OK ? 'released' : result === CORE_ASSET_IN_USE ? 'asset-in-use' : 'stale-preparation'

    if (result === CORE_OK) this.pagedPreparations.delete(message.preparationId)
    this.postMessage({
      version: PROTOCOL_VERSION,
      type: 'asset-preparation-released',
      requestId: message.requestId,
      generation: message.generation,
      preparationId: message.preparationId,
      result: mapped,
    })
  }

  trimAssetPages(message) {
    const asset = this.pagedAssets.get(message.assetId)

    const result = asset && message.generation === this.assetGeneration
      ? (() => {
        const firstPage = unsignedI64(message.firstPage)

        return firstPage === null
          ? -1
          : this.pagedAssetTrim(asset.handle.value, firstPage, message.pageCount)
      })()
      : -1

    this.postMessage({
      version: PROTOCOL_VERSION,
      type: 'asset-pages-trimmed',
      requestId: message.requestId,
      generation: message.generation,
      assetId: isString(message.assetId) ? message.assetId : '',
      firstPage: message.firstPage,
      pageCount: message.pageCount,
      result: result === CORE_OK ? 'trimmed' : result === CORE_ASSET_IN_USE ? 'asset-in-use' : 'stale-generation',
    })
  }

  registerAsset(message) {
    if (!this.ready || !this.memory || !this.assetRegister || !this.free || !Number.isInteger(message.requestId) || !Number.isInteger(message.generation) || !message.asset || !Array.isArray(message.planes)) return this.assetRegistrationResult(message, 'invalid-pcm')

    if (message.generation < this.assetGeneration) return this.assetRegistrationResult(message, 'stale-generation')

    if (message.generation > this.assetGeneration) {
      this.releaseAllAssets()
      this.assetGeneration = message.generation
    }

    const asset = message.asset

    if (!Number.isInteger(asset.frameCount) || asset.frameCount < 1 || !Number.isInteger(asset.sampleRateHz) || asset.sampleRateHz < 1 || !Number.isInteger(asset.channelCount) || asset.channelCount < 1 || asset.channelCount > 64 || !isString(asset.assetId) || asset.assetId.length === 0 || message.planes.length !== asset.channelCount || !message.planes.every((plane) => plane instanceof Float32Array && plane.length === asset.frameCount)) return this.assetRegistrationResult(message, 'invalid-pcm')
    const existing = this.assets.get(asset.assetId)

    if (existing) {
      existing.retainCount += 1

      return this.assetRegistrationResult(message, 'registered', existing.handle)
    }

    const planeBytes = asset.frameCount * Float32Array.BYTES_PER_ELEMENT
    const pointersBytes = asset.channelCount * Uint32Array.BYTES_PER_ELEMENT
    const allocation = this.assetRegisterAllocation(planeBytes * asset.channelCount + pointersBytes + 8)

    if (!allocation) return this.assetRegistrationResult(message, 'capacity-exceeded')
    const pointers = new Uint32Array(this.memory.buffer, allocation, asset.channelCount)
    const planeStart = allocation + pointersBytes

    for (let channel = 0; channel < asset.channelCount; channel += 1) {
      const pointer = planeStart + planeBytes * channel
      pointers[channel] = pointer
      new Float32Array(this.memory.buffer, pointer, asset.frameCount).set(message.planes[channel])
    }

    const outHandle = planeStart + planeBytes * asset.channelCount
    const result = this.assetRegister(asset.frameCount, asset.sampleRateHz, asset.channelCount, allocation, outHandle)

    if (result !== 0) {
      this.free(allocation)

      return this.assetRegistrationResult(message, result === 3 ? 'capacity-exceeded' : 'invalid-pcm')
    }

    const handleValue = new DataView(this.memory.buffer, outHandle, 8).getBigUint64(0, true)
    const handle = handleFromValue(handleValue)

    if (handle === null) {
      this.free(allocation)

      return this.assetRegistrationResult(message, 'invalid-pcm')
    }

    this.assets.set(asset.assetId, {
      handle,
      allocation,
      retainCount: 1,
    })
    this.assetRegistrationResult(message, 'registered', handle)
  }

  assetRegisterAllocation(byteLength) {
    return this.malloc ? this.malloc(byteLength) : 0
  }

  releaseAsset(message) {
    if (!Number.isInteger(message.requestId) || !Number.isInteger(message.generation) || !isString(message.assetId)) return this.assetReleaseResult(message, 'stale-generation')

    if (message.generation !== this.assetGeneration) return this.assetReleaseResult(message, 'stale-generation')
    const paged = this.pagedAssets.get(message.assetId)

    if (paged) {
      paged.retainCount -= 1

      if (paged.retainCount > 0) return this.assetReleaseResult(message, 'released')
      const result = this.pagedAssetRelease(paged.handle.value)

      if (result === CORE_ASSET_IN_USE) {
        paged.retainCount = 1

        return this.assetReleaseResult(message, 'asset-in-use')
      }

      this.pagedAssets.delete(message.assetId)

      return this.assetReleaseResult(message, result === CORE_OK ? 'released' : 'stale-generation')
    }

    const existing = this.assets.get(message.assetId)

    if (!existing) return this.assetReleaseResult(message, 'stale-generation')
    existing.retainCount -= 1

    // The core reads a registered asset until its last source, voice or instrument zone has let go (a source fades out
    // over its termination ramp), so the storage stays while the core says it is in use.
    if (existing.retainCount === 0 && !this.releaseStoredAsset(message.assetId, existing)) {
      existing.retainCount = 1

      return this.assetReleaseResult(message, 'asset-in-use')
    }

    this.assetReleaseResult(message, 'released')
  }

  releaseAllAssets() {
    for (const preparation of this.pagedPreparations.values()) this.pagedPreparationRelease(preparation.handle)
    this.pagedPreparations.clear()

    for (const [assetId, asset] of this.pagedAssets) {
      this.pagedAssetRelease(asset.handle.value)
      this.pagedAssets.delete(assetId)
    }

    for (const [assetId, asset] of this.assets) this.releaseStoredAsset(assetId, asset)
  }

  // Whether the storage went: the core refuses to release an asset something still reads.
  releaseStoredAsset(assetId, asset) {
    if (this.assetRelease && this.assetRelease(asset.handle.value) === CORE_ASSET_IN_USE) return false

    if (this.free) this.free(asset.allocation)
    this.assets.delete(assetId)

    return true
  }

  assetRegistrationResult(message, result, handle) {
    if (Number.isInteger(message && message.requestId)) this.postMessage({
      version: PROTOCOL_VERSION,
      type: 'asset-registered',
      requestId: message.requestId,
      generation: message.generation,
      assetId: isString(message.asset?.assetId) ? message.asset.assetId : '',
      result,
      handle: result === 'registered' && handle ? { slot: handle.slot, generation: handle.generation } : undefined,
    })
  }

  assetReleaseResult(message, result) {
    if (Number.isInteger(message && message.requestId)) this.postMessage({ version: PROTOCOL_VERSION, type: 'asset-released', requestId: message.requestId, generation: message.generation, assetId: isString(message.assetId) ? message.assetId : '', result })
  }

  scheduleSources(message) {
    if (!this.ready || !this.sourceSchedule || !Number.isInteger(message.requestId) || !Number.isInteger(message.revision)
      || message.revision !== this.revision || !Number.isInteger(message.epoch) || message.epoch !== this.transportEpoch
      || !Array.isArray(message.events) || message.events.length > 256) {
      return this.sourceScheduleResult(message, 'rejected')
    }

    let previousSequence = 0

    for (const event of message.events) {
      if (!event || event.version !== 1 || event.epoch !== message.epoch || !Number.isInteger(event.sequence)
        || event.sequence <= previousSequence || !isString(event.sourceNodeId) || event.sourceNodeId.length === 0
        || !isString(event.assetId) || !this.assets.has(event.assetId)
        || !Number.isSafeInteger(event.startFrame) || !Number.isSafeInteger(event.stopFrame) || event.stopFrame <= event.startFrame
        || !Number.isSafeInteger(event.sourceOffsetFrame) || event.sourceOffsetFrame < 0
        || event.sourceOffsetFraction !== undefined && (!Number.isFinite(event.sourceOffsetFraction)
          || event.sourceOffsetFraction < 0 || event.sourceOffsetFraction >= 1)
        || !Number.isSafeInteger(event.sourceFrameCount)
        || event.sourceFrameCount < 1 || !isPlaybackRate(event.playbackRate) || !Number.isFinite(event.gain)
        || !Number.isSafeInteger(event.fadeInStartFrame) || !Number.isSafeInteger(event.fadeInEndFrame)
        || event.fadeInEndFrame < event.fadeInStartFrame || !Number.isSafeInteger(event.fadeOutStartFrame)
        || !Number.isSafeInteger(event.fadeOutEndFrame) || event.fadeOutEndFrame < event.fadeOutStartFrame
        || event.fadeInCurve !== undefined && (!Number.isFinite(event.fadeInCurve) || event.fadeInCurve < -1 || event.fadeInCurve > 1)
        || event.fadeInCurvePosition !== undefined && (!Number.isFinite(event.fadeInCurvePosition) || event.fadeInCurvePosition < 0 || event.fadeInCurvePosition > 1)
        || event.fadeOutCurve !== undefined && (!Number.isFinite(event.fadeOutCurve) || event.fadeOutCurve < -1 || event.fadeOutCurve > 1)
        || event.fadeOutCurvePosition !== undefined && (!Number.isFinite(event.fadeOutCurvePosition) || event.fadeOutCurvePosition < 0 || event.fadeOutCurvePosition > 1)) {
        return this.sourceScheduleResult(message, 'rejected')
      }

      const handle = this.assets.get(event.assetId).handle.value
      const sequence = unsignedI64(event.sequence)
      const startFrame = signedI64(event.startFrame)
      const stopFrame = signedI64(event.stopFrame)
      const sourceOffsetFrame = unsignedI64(event.sourceOffsetFrame)
      const sourceFrameCount = unsignedI64(event.sourceFrameCount)
      const fadeInStartFrame = signedI64(event.fadeInStartFrame)
      const fadeInEndFrame = signedI64(event.fadeInEndFrame)
      const fadeOutStartFrame = signedI64(event.fadeOutStartFrame)
      const fadeOutEndFrame = signedI64(event.fadeOutEndFrame)

      if ([sequence, startFrame, stopFrame, sourceOffsetFrame, sourceFrameCount,
        fadeInStartFrame, fadeInEndFrame, fadeOutStartFrame, fadeOutEndFrame]
        .some((value) => value === null)) return this.sourceScheduleResult(message, 'rejected')

      const result = this.sourceSchedule(message.epoch, sequence, stableId(event.sourceNodeId), handle,
        startFrame, stopFrame, sourceOffsetFrame, sourceFrameCount, event.gain,
        fadeInStartFrame, fadeInEndFrame, fadeOutStartFrame, fadeOutEndFrame,
        event.sourceOffsetFraction || 0, event.fadeInCurve || 0, event.fadeInCurvePosition ?? 0.5,
        event.fadeOutCurve || 0, event.fadeOutCurvePosition ?? 0.5, event.playbackRate ?? 1)

      if (result !== 0) return this.sourceScheduleResult(message, 'rejected')
      previousSequence = event.sequence
    }

    this.sourceScheduleResult(message, 'scheduled')
  }

  resetSources(message) {
    const result = this.ready && this.sourceReset
      && Number.isInteger(message.requestId)
      && Number.isInteger(message.revision)
      && message.revision === this.revision
      && Number.isInteger(message.epoch)
      && message.epoch === this.transportEpoch
      ? this.sourceReset(message.revision, message.epoch)
      : 1

    this.postMessage({
      version: PROTOCOL_VERSION,
      type: 'sources-reset',
      requestId: message.requestId,
      revision: message.revision,
      epoch: message.epoch,
      result: result === 0 ? 'reset' : 'rejected',
    })
  }

  sourceScheduleResult(message, result) {
    if (Number.isInteger(message && message.requestId)) this.postMessage({
      version: PROTOCOL_VERSION,
      type: 'sources-scheduled',
      requestId: message.requestId,
      revision: message.revision,
      epoch: message.epoch,
      result,
    })
  }

  configureRecordingCapture(message) {
    if (!this.ready || !this.memory || !this.recordingCaptureInitialize || !Number.isSafeInteger(message.generation)
      || message.generation < 0 || !Number.isSafeInteger(message.sessionId) || message.sessionId < 0
      || (message.channelCount !== 1 && message.channelCount !== 2)
      || !Array.isArray(message.inputChannels) || message.inputChannels.length !== message.channelCount
      || !message.inputChannels.every((channel) => Number.isInteger(channel) && channel >= 0 && channel < 64)
      || !Number.isFinite(message.gain) || message.gain < 0 || (message.polarity !== 1 && message.polarity !== -1)
      || !isBoolean(message.monitoring)
      || !Number.isSafeInteger(message.punchStartFrame) || message.punchStartFrame < 0
      || (message.punchEndFrame !== null && (!Number.isSafeInteger(message.punchEndFrame) || message.punchEndFrame < message.punchStartFrame))) {
      return this.fault('malformed-message')
    }

    const view = new DataView(this.memory.buffer, this.recordingCaptureConfigOffset, 56)
    view.setUint32(0, ABI_VERSION, true)
    view.setUint32(4, message.generation, true)
    view.setBigUint64(8, BigInt(message.sessionId), true)
    view.setUint32(16, message.channelCount, true)
    view.setUint32(20, message.inputChannels[0] || 0, true)
    view.setUint32(24, message.inputChannels[1] || 0, true)
    view.setFloat32(28, message.gain, true)
    view.setInt32(32, message.polarity, true)
    view.setBigInt64(40, BigInt(message.punchStartFrame), true)
    view.setBigInt64(48, BigInt(message.punchEndFrame === null ? -1 : message.punchEndFrame), true)

    if (this.recordingCaptureInitialize(this.recordingCaptureConfigOffset) !== 0) return this.fault('core-error')
    this.recordingMonitoring = message.monitoring
    this.recordingCaptureActive = true
    this.recordingInputBusCount = Math.floor(Math.max(...message.inputChannels) / CHANNEL_COUNT) + 1
    this.recordingCaptureGeneration = message.generation
    this.recordingCaptureSessionId = message.sessionId
    this.recordingCaptureNotificationPending = false
    this.recordingCaptureFinalizePending = false
    this.recordingCaptureAvailableMessage = {
      version: PROTOCOL_VERSION,
      type: 'recording-capture-available',
      generation: message.generation,
      sessionId: message.sessionId,
    }
    this.postMessage({
      version: PROTOCOL_VERSION,
      type: 'recording-capture-applied',
      generation: message.generation,
      sessionId: message.sessionId,
      action: 'configured',
      frame: this.transportFrame + this.framesProcessed - this.transportProcessOrigin,
    })
  }

  drainRecordingCapture() {
    if (!this.ready || !this.memory || !this.recordingCaptureDequeue || !this.recordingCaptureDiagnostics
      || !this.recordingCaptureOutputPlanes) return this.fault('initialization-failed')
    const metadata = new DataView(this.memory.buffer, this.recordingCaptureBlockOffset, 64)

    if (this.recordingCaptureDequeue(this.recordingCaptureOutputPointerOffset, this.recordingCaptureBlockOffset) === 0) {
      const channelCount = metadata.getUint32(32, true)
      const frameCount = metadata.getUint32(28, true)
      const sessionId = safeNumberFromUint64(metadata.getBigUint64(8, true))
      const sequence = safeNumberFromUint64(metadata.getBigUint64(16, true))

      if (sessionId === null || sequence === null) return this.fault('core-error')
      const planes = []

      for (let channel = 0; channel < channelCount; channel += 1) {
        planes.push(this.recordingCaptureOutputPlanes[channel].slice(0, frameCount))
      }

      this.postMessage({
        version: PROTOCOL_VERSION,
        type: 'recording-capture-block',
        generation: metadata.getUint32(0, true),
        sessionId,
        sequence,
        frameCount,
        channelCount,
        planes,
        rms: metadata.getFloat32(44, true),
        peak: metadata.getFloat32(48, true),
      })
    }

    this.recordingCaptureNotificationPending = false
    const diagnostics = this.postRecordingCaptureDiagnostics()

    if (this.recordingCaptureFinalizePending && diagnostics && diagnostics.getUint32(40, true) === 0) {
      this.recordingCaptureFinalizePending = false
      this.postMessage({
        version: PROTOCOL_VERSION,
        type: 'recording-capture-applied',
        generation: this.recordingCaptureGeneration,
        sessionId: this.recordingCaptureSessionId,
        action: 'finalized',
        frame: this.recordingCaptureStopFrame,
      })
    }
  }

  postRecordingCaptureDiagnostics() {
    if (!this.ready || !this.memory || !this.recordingCaptureDiagnostics
      || this.recordingCaptureDiagnostics(this.recordingCaptureDiagnosticsOffset) !== 0) return this.fault('core-error')
    const diagnostics = this.recordingCaptureDiagnosticsView

    if (!diagnostics) return this.fault('initialization-failed')
    const sessionId = safeNumberFromUint64(diagnostics.getBigUint64(8, true))
    const capturedFrames = safeNumberFromUint64(diagnostics.getBigUint64(16, true))
    const droppedFrames = safeNumberFromUint64(diagnostics.getBigUint64(24, true))

    if (sessionId === null || capturedFrames === null || droppedFrames === null) return this.fault('core-error')
    this.postMessage({
      version: PROTOCOL_VERSION,
      type: 'recording-capture-diagnostics',
      generation: diagnostics.getUint32(0, true),
      sessionId,
      capturedFrames,
      droppedFrames,
      droppedBlocks: diagnostics.getUint32(32, true),
      availableBlocks: diagnostics.getUint32(36, true),
      queuedBlocks: diagnostics.getUint32(40, true),
      rms: diagnostics.getFloat32(44, true),
      peak: diagnostics.getFloat32(48, true),
      fatal: diagnostics.getUint32(52, true) !== 0,
      active: diagnostics.getUint32(56, true) !== 0,
    })

    return diagnostics
  }

  // Appends one event to the block's processor events, kept in frame order within its stream (`first` is the stream's first
  // slot). The core takes 256 per block: past that an event overwrites the last one for the same target (or is lost when
  // the target has none), so the block still renders and ends on the right value, and only the timing inside the block is
  // lost. Each such event is counted in `droppedProcessorEvents`.
  writeProcessorEvent(count, first, instanceIdValue, frameOffset, target, value) {
    const view = this.scheduleEventView

    if (count >= MAX_PROCESSOR_EVENTS) {
      this.droppedProcessorEvents += 1

      for (let index = count - 1; index >= 0; index -= 1) {
        const offset = 4 + index * PROCESSOR_EVENT_BYTES

        if (view.getBigUint64(offset, true) === instanceIdValue && view.getUint32(offset + 8, true) === target) {
          view.setFloat32(offset + 16, value, true)

          return count
        }
      }

      return count
    }

    let index = count

    while (index > first && view.getUint32(4 + (index - 1) * PROCESSOR_EVENT_BYTES + 12, true) > frameOffset) {
      for (let word = 0; word < PROCESSOR_EVENT_BYTES; word += 4) {
        view.setUint32(4 + index * PROCESSOR_EVENT_BYTES + word, view.getUint32(4 + (index - 1) * PROCESSOR_EVENT_BYTES + word, true), true)
      }

      index -= 1
    }

    const offset = 4 + index * PROCESSOR_EVENT_BYTES
    view.setBigUint64(offset, instanceIdValue, true)
    view.setUint32(offset + 8, target, true)
    view.setUint32(offset + 12, frameOffset, true)
    view.setFloat32(offset + 16, value, true)

    return count + 1
  }

  // A ramp writes its value every `stride` frames and its end value where it lands. The core takes 256 events per block, so
  // the stride is the smallest power of two that keeps the block's ramp and set events (and the live events merged in
  // after) inside it: one ramp is sample-exact in a 128-frame block, and many ramps degrade evenly instead of losing events.
  // The native host expands each linear processor segment per callback block the same way (see expand_processor_ramps).
  processorRampStride(startFrame, endFrame) {
    const liveCount = this.eventOffset && this.eventByteCount ? this.eventBufferView.getUint32(0, true) : 0
    const budget = MAX_PROCESSOR_EVENTS - liveCount
    let stride = 1

    while (stride < endFrame - startFrame) {
      let count = 0

      for (const stream of this.scheduleParameterStreams) {
        for (const active of stream.activeRamps) {
          if (active.event) count += rampEventCount(active.event, startFrame, endFrame, stride)
        }

        for (let index = stream.cursor; index < stream.events.length && stream.events[index].frame < endFrame; index += 1) {
          const event = stream.events[index]
          count += event.ramp ? rampEventCount(event, startFrame, endFrame, stride) : 1
        }
      }

      if (count <= budget) break
      stride *= 2
    }

    return stride
  }

  writeRamp(count, first, instanceIdValue, ramp, startFrame, endFrame, stride) {
    if (ramp.endFrame <= startFrame) {
      return this.writeProcessorEvent(count, first, instanceIdValue, 0, ramp.target, rampValue(ramp, ramp.endFrame))
    }

    const to = Math.min(endFrame, ramp.endFrame)
    let written = count

    for (let frame = Math.max(startFrame, ramp.startFrame); frame < to; frame += stride) {
      written = this.writeProcessorEvent(written, first, instanceIdValue, frame - startFrame, ramp.target, rampValue(ramp, frame))
    }

    return ramp.endFrame < endFrame
      ? this.writeProcessorEvent(written, first, instanceIdValue, ramp.endFrame - startFrame, ramp.target, rampValue(ramp, ramp.endFrame))
      : written
  }

  materializeSchedule(startFrame, frameCount) {
    if (!this.schedule || this.schedule.transportEpoch !== this.transportEpoch || this.schedule.revision !== this.revision
      || !this.scheduleEventView || !this.scheduleInstrumentEventView
      || !this.scheduleParameterStreams || !this.scheduleInstrumentEvents) return false
    let processorCount = 0
    let instrumentCount = 0
    // A pending framed publish takes over at its seam: this schedule plays every event before it and none from it on.
    const endFrame = Math.min(startFrame + frameCount, this.pendingPublication ? this.pendingPublication.seam : Infinity)

    for (const stream of this.scheduleParameterStreams) {
      while (stream.cursor < stream.events.length && stream.events[stream.cursor].frame < startFrame) {
        const expired = stream.events[stream.cursor]

        if (expired.ramp && expired.endFrame > startFrame) {
          stream.activeRamps[expired.rampIndex].event = expired
        }

        stream.cursor += 1
        this.scheduleCursor += 1
      }
    }

    const stride = this.processorRampStride(startFrame, endFrame)

    for (const stream of this.scheduleParameterStreams) {
      const first = processorCount

      for (const active of stream.activeRamps) {
        const ramp = active.event

        if (!ramp) continue
        processorCount = this.writeRamp(processorCount, first, stream.instanceIdValue, ramp, startFrame, endFrame, stride)

        if (ramp.endFrame < endFrame) active.event = null
      }

      while (stream.cursor < stream.events.length && stream.events[stream.cursor].frame < endFrame) {
        const event = stream.events[stream.cursor]
        stream.cursor += 1
        this.scheduleCursor += 1

        if (!event.ramp) {
          processorCount = this.writeProcessorEvent(processorCount, first, stream.instanceIdValue, event.frame - startFrame, event.target, event.value)
          continue
        }

        processorCount = this.writeRamp(processorCount, first, stream.instanceIdValue, event, startFrame, endFrame, stride)

        if (event.endFrame >= endFrame) stream.activeRamps[event.rampIndex].event = event
      }
    }

    // The host renders while the transport is stopped, with the block start frozen: scheduled notes are held for the
    // transport to start, as a stopped transport plays none of the clip, and only live events sound.
    const instrumentEndFrame = this.transportStopped ? -Infinity : endFrame
    const liveView = this.instrumentEventByteCount > 0 ? this.instrumentEventView : null
    const liveCount = liveView ? liveView.getUint32(0, true) : 0
    // A full scheduled quantum owns all 256 slots. Defer the entire live
    // envelope without moving its cursor or acknowledging it.
    let scheduledEnd = this.scheduleInstrumentCursor

    while (scheduledEnd < this.scheduleInstrumentEvents.length
      && scheduledEnd - this.scheduleInstrumentCursor <= 256
      && this.scheduleInstrumentEvents[scheduledEnd].frame < instrumentEndFrame) scheduledEnd += 1
    const liveLimit = this.instrumentLiveDeferred || scheduledEnd - this.scheduleInstrumentCursor + liveCount <= 256 ? liveCount : 0
    this.materializedLiveInstrumentCount = liveLimit
    let liveCursor = 0

    while (this.scheduleInstrumentCursor < this.scheduleInstrumentEvents.length || liveCursor < liveLimit) {
      if (instrumentCount >= 256) break
      const event = this.scheduleInstrumentEvents[this.scheduleInstrumentCursor]
      const liveFrame = liveCursor < liveLimit ? liveView.getUint32(4 + liveCursor * 48 + 28, true) : Infinity

      // Merge immediate instrument controls with the schedule, rather than
      // discarding them whenever a timeline schedule is materialized.
      if (liveCursor < liveLimit && (!event || event.frame >= instrumentEndFrame || liveFrame < Math.max(0, event.frame - startFrame)
        || 256 - instrumentCount <= liveLimit - liveCursor)) {
        for (let word = 0; word < 48; word += 4) {
          this.scheduleInstrumentEventView.setUint32(4 + instrumentCount * 48 + word, liveView.getUint32(4 + liveCursor * 48 + word, true), true)
        }

        liveCursor += 1
        instrumentCount += 1
        continue
      }

      if (!event || event.frame >= instrumentEndFrame) break
      const offset = 4 + instrumentCount * 48
      this.scheduleInstrumentEventView.setBigUint64(offset, event.nodeId, true)
      this.scheduleInstrumentEventView.setBigUint64(offset + 8, event.noteId, true)
      this.scheduleInstrumentEventView.setBigUint64(offset + 16, event.sequence, true)
      this.scheduleInstrumentEventView.setUint32(offset + 24, this.transportEpoch, true)
      this.scheduleInstrumentEventView.setUint32(offset + 28, Math.max(0, event.frame - startFrame), true)
      this.scheduleInstrumentEventView.setUint32(offset + 32, event.type, true)
      this.scheduleInstrumentEventView.setUint32(offset + 36, 0, true)
      this.scheduleInstrumentEventView.setUint32(offset + 40, event.pitch, true)
      this.scheduleInstrumentEventView.setFloat32(offset + 44, event.value, true)
      this.scheduleInstrumentCursor += 1
      this.scheduleCursor += 1
      instrumentCount += 1
    }

    this.scheduleEventView.setUint32(0, processorCount, true)

    // Live and timeline events have independent sequence domains. The core
    // requires one increasing sequence for the merged render block.
    for (let index = 0; index < instrumentCount; index += 1) {
      this.scheduleInstrumentEventView.setUint32(4 + index * 48 + 16, index + 1, true)
      this.scheduleInstrumentEventView.setUint32(4 + index * 48 + 20, 0, true)
    }

    this.scheduleInstrumentEventView.setUint32(0, instrumentCount, true)
    this.scheduleEventCount = processorCount
    this.scheduleInstrumentEventCount = instrumentCount

    return true
  }

  flushPendingTransport(result) {
    if (this.pendingTransportRequestId === 0) return
    this.postMessage({
      version: PROTOCOL_VERSION,
      type: 'transport-applied',
      requestId: this.pendingTransportRequestId,
      epoch: this.pendingTransportEpoch,
      result,
    })
    this.pendingTransportRequestId = 0
    this.pendingTransportEpoch = 0
    this.pendingTransportRendered = false
  }

  // Folds the block the core just measured and posts the fold at TAP_POST_HZ. The core's block stays at one address for its life.
  postDeviceTap() {
    if (!this.deviceTapView) {
      const address = this.deviceTapBlock()

      if (!address) return
      this.deviceTapView = new DataView(this.memory.buffer, address, TAP_BYTES)
    }

    // A node the graph does not render reports node 0.
    if (this.deviceTapView.getUint32(0, true) === 0 && this.deviceTapView.getUint32(4, true) === 0) return
    const fold = this.deviceTapFold
    fold.add(this.deviceTapView)

    if (fold.frames >= this.sampleRate / TAP_POST_HZ) this.postMessage({ version: PROTOCOL_VERSION, type: 'device-tap', bytes: fold.take() })
  }

  // Folds the block the core just measured and posts the fold at METER_POST_HZ. The core's block stays at one address for its life.
  postOutputMeters() {
    if (!this.metersView) {
      const address = this.metersBlock()

      if (!address) return
      this.metersView = new DataView(this.memory.buffer, address, METER_BYTES)
    }

    // A core that renders no graph reports no frames.
    if (this.metersView.getUint32(0, true) === 0) return
    const fold = this.metersFold
    fold.add(this.metersView)

    if (fold.frames >= this.sampleRate / METER_POST_HZ) {
      const bytes = fold.take()

      if (bytes) this.postMessage({ version: PROTOCOL_VERSION, type: 'output-meters', bytes })
    }
  }

  // `contextFrame` is the audio context's frame at the start of the block (the worklet's `currentFrame`), the clock live
  // instrument events name their frame on. Without a context, as when rendering offline, it is the host's own frame count.
  process(inputs, outputs, contextFrame = this.framesProcessed) {
    const output = outputs[0]

    if (this.disposed) return false

    if (!output || output.length === 0 || !this.ready || !this.coreProcess) return true

    if (this.pendingTransportRendered) this.flushPendingTransport('applied')
    const frames = output[0] ? output[0].length : 0

    if (frames > this.maxFramesPerBlock) {
      this.flushInstrumentAcks('rejected')
      this.flushPendingTransport('rejected')

      for (let channel = 0; channel < output.length; channel += 1) output[channel].fill(0)

      return true
    }

    const inputBusCount = Math.min(inputs.length, MAX_INPUT_BUSES)

    const stagedInputBusCount = Math.min(
      Math.max(inputBusCount, this.recordingCaptureActive ? this.recordingInputBusCount : 0),
      MAX_INPUT_BUSES,
    )

    const busesToWrite = Math.max(stagedInputBusCount, this.stagedInputBusCount)

    for (let bus = 0; bus < busesToWrite; bus += 1) {
      const input = bus < inputBusCount ? inputs[bus] : null

      for (let channel = 0; channel < CHANNEL_COUNT; channel += 1) {
        const target = this.inputPlanes[bus * CHANNEL_COUNT + channel]
        const source = input && (input[channel] || input[0])

        for (let frame = 0; frame < frames; frame += 1) target[frame] = source ? source[frame] : 0
      }
    }

    this.stagedInputBusCount = stagedInputBusCount
    const startFrame = this.currentTransportFrame()

    if (this.recordingCaptureActive && this.recordingCaptureProcessMonitor && this.recordingMonitorPlanes) {
      const captureResult = this.recordingCaptureProcessMonitor(
        this.inputPointerOffset,
        stagedInputBusCount * CHANNEL_COUNT,
        this.recordingMonitorPointerOffset,
        CHANNEL_COUNT,
        frames,
        BigInt(startFrame),
      )

      if (captureResult !== 0) {
        this.recordingCaptureActive = false
        this.recordingInputBusCount = 0

        if (!this.recordingCaptureNotificationPending && this.recordingCaptureAvailableMessage) {
          this.recordingCaptureNotificationPending = true
          this.postMessage(this.recordingCaptureAvailableMessage)
        }
      }
    }

    if (this.pendingPublication && startFrame >= this.pendingPublication.seam) {
      const pending = this.pendingPublication
      this.pendingPublication = null

      if (!this.publishPrepared(pending)) this.keepScheduleAt(startFrame, pending.seam)
    }

    if (!this.prepareLiveProcessorEvents()) {
      this.flushInstrumentAcks('rejected')
      this.flushPendingTransport('rejected')
      this.fault('event-overflow')

      for (let channel = 0; channel < output.length; channel += 1) output[channel].fill(0)

      return true
    }

    const dueLiveCount = this.dueLiveInstrumentEvents(contextFrame, frames)
    const materialized = this.materializeSchedule(startFrame, frames)

    if (materialized && !this.mergeLiveProcessorEvents()) {
      this.flushInstrumentAcks('rejected')
      this.flushPendingTransport('rejected')
      this.resetScheduleCursors(startFrame)
      this.flushProcessorEventAcks('rejected')
      this.flushProcessorAutomationAcks('rejected')
      this.fault('event-overflow')

      for (let channel = 0; channel < output.length; channel += 1) output[channel].fill(0)

      return true
    }

    if (!materialized) this.sortProcessorEvents(this.eventBufferView)
    // The core rejects a buffer pointer that comes with no bytes.
    const eventOffset = materialized ? this.scheduleEventOffset : this.eventByteCount ? this.eventOffset : 0
    const eventByteCount = materialized ? 4 + this.scheduleEventCount * 20 : this.eventByteCount
    const instrumentEventOffset = materialized ? this.scheduleInstrumentEventOffset : this.instrumentEventByteCount ? this.instrumentEventOffset : 0
    const instrumentEventByteCount = materialized ? 4 + this.scheduleInstrumentEventCount * 48 : this.instrumentEventByteCount
    const result = this.coreProcess(frames, stagedInputBusCount, CHANNEL_COUNT, this.inputPointerOffset, this.outputPointerOffset, this.revision, this.parameterOffset, this.parameterByteCount, eventOffset, eventByteCount, instrumentEventOffset, instrumentEventByteCount)

    if (result !== 0) {
      this.flushInstrumentAcks('rejected')
      this.instrumentEventByteCount = 0
      this.liveInstrumentEvents.length = 0
      this.flushPendingTransport('rejected')
      this.flushProcessorEventAcks('rejected')
      this.flushProcessorAutomationAcks('rejected')

      for (let channel = 0; channel < output.length; channel += 1) output[channel].fill(0)

      return true
    }

    this.eventByteCount = 0
    // At most one full scheduled block may defer controls. On the next block,
    // reserve their slots and retain excess scheduled notes at their cursor.
    this.instrumentLiveDeferred = materialized && dueLiveCount > 0 && this.materializedLiveInstrumentCount === 0

    if (!materialized || this.materializedLiveInstrumentCount > 0 || dueLiveCount === 0) {
      this.releaseDueLiveInstrumentEvents(dueLiveCount)
      this.flushInstrumentAcks('applied')
    }

    this.flushProcessorEventAcks('applied')
    this.flushProcessorAutomationAcks('applied')

    if (this.deviceTapSelected) this.postDeviceTap()

    if (this.metersEnabled) this.postOutputMeters()

    for (let frame = 0; frame < frames; frame += 1) {
      output[0][frame] = this.leftOutput[frame] + (
        this.recordingCaptureActive && this.recordingMonitoring ? this.recordingMonitorPlanes[0][frame] : 0
      )

      if (output[1]) output[1][frame] = this.rightOutput[frame] + (
        this.recordingCaptureActive && this.recordingMonitoring ? this.recordingMonitorPlanes[1][frame] : 0
      )
    }

    if (this.pendingTransportRequestId !== 0) this.pendingTransportRendered = true
    this.framesProcessed += frames

    if (this.transportRunning) {
      const frame = this.currentTransportFrame()
      const cadenceFrames = Math.max(frames, Math.floor(this.sampleRate / 20))

      const publishPosition = this.transportPositionSequence === 0
        || frame >= this.lastTransportPositionFrame + cadenceFrames

      if (publishPosition) {
        this.lastTransportPositionFrame = frame
      this.postMessage({
        version: PROTOCOL_VERSION,
        type: 'transport-position',
        sessionId: this.transportSessionId,
        epoch: this.transportEpoch,
        sequence: ++this.transportPositionSequence,
        running: true,
        frame,
      })
      }
    }

    if (this.recordingCaptureActive && !this.recordingCaptureNotificationPending && this.recordingCaptureDiagnostics
      && this.recordingCaptureDiagnostics(this.recordingCaptureDiagnosticsOffset) === 0) {
      const diagnostics = this.recordingCaptureDiagnosticsView

      if (!diagnostics) return true

      if (diagnostics.getUint32(40, true) > 0) {
        this.recordingCaptureNotificationPending = true
        this.postMessage(this.recordingCaptureAvailableMessage)
      }

      if (diagnostics.getUint32(52, true) !== 0
        && !this.recordingCaptureNotificationPending && this.recordingCaptureAvailableMessage) {
        this.recordingCaptureNotificationPending = true
        this.postMessage(this.recordingCaptureAvailableMessage)
      }
    }

    return true
  }
}
