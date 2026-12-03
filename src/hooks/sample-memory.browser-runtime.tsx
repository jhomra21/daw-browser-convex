// Page side of the sample-memory E2E (driver: sample-memory.browser.test.ts). Drives the production WasmAudioWorkletBackend session
// directly, registering PCM as the portable startup does: planarPcm (portable-playback-assets) then session.registerAsset. A session
// is a fresh worklet node with its own WASM instance, so every scenario starts from an empty heap.
import { z } from 'zod'

import { detectPortableWasmCapability, WasmAudioWorkletBackend } from '@daw-browser/audio-engine/wasm-audio-worklet-backend'
import { LIVE_SCHEDULE_HORIZON_SEC } from '@daw-browser/audio-engine/audio-engine'
import { createDefaultSamplerParams, type SamplerZone } from '@daw-browser/shared'
import type { AudioAssetRef } from '@daw-browser/audio-core-contract'
import { compileLivePlaybackSnapshot } from '~/lib/live-playback-snapshot'
import { planarPcm, preparedSession } from '~/lib/portable-playback-assets'
import { registerGraphAsset, replaceSourcesAtomically } from '~/lib/portable-paged-sources'
import type { RuntimeTrack } from '~/lib/timeline-runtime-types'

const rate = 48_000
const channels = 2
const bytesPerSample = Float32Array.BYTES_PER_ELEMENT
const mebibyte = 1024 * 1024
const wasmHeapBytes = 268_435_456
const soundThreshold = 1e-4
const silenceThreshold = 1e-6
const trackId = 'sample-memory'
const epoch = 1

const heapSchema = z.object({ usedJSHeapSize: z.number(), totalJSHeapSize: z.number() })

const heap = () => {
  if (!('memory' in performance)) return null
  const parsed = heapSchema.safeParse(performance.memory)

  return parsed.success ? parsed.data.usedJSHeapSize : null
}

const backend = new WasmAudioWorkletBackend()

// ---- rig: one context, a tap on the way to the destination ----
type Block = { frame: number; peak: number }

const tapModule = `
class Tap extends AudioWorkletProcessor {
  constructor() { super(); this.frames = []; this.peaks = [] }
  process(inputs, outputs) {
    const input = inputs[0], output = outputs[0]
    let peak = 0
    for (let channel = 0; channel < input.length; channel++) {
      const samples = input[channel]
      for (let index = 0; index < samples.length; index++) peak = Math.max(peak, Math.abs(samples[index]))
      if (output[channel]) output[channel].set(samples)
    }
    this.frames.push(currentFrame); this.peaks.push(peak)
    if (this.frames.length >= 8) { this.port.postMessage({ frames: this.frames, peaks: this.peaks }); this.frames = []; this.peaks = [] }
    return true
  }
}
registerProcessor('sample-memory-tap', Tap)`

const createRig = async () => {
  const context = new AudioContext({ latencyHint: 'interactive', sampleRate: rate })
  const blocks: Block[] = []
  const waiters: { frame: number; resolve: () => void }[] = []
  await context.resume()
  const url = URL.createObjectURL(new Blob([tapModule], { type: 'text/javascript' }))

  try { await context.audioWorklet.addModule(url) } finally { URL.revokeObjectURL(url) }

  const node = new AudioWorkletNode(context, 'sample-memory-tap', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] })

  node.port.onmessage = (event: MessageEvent<{ frames: number[]; peaks: number[] }>) => {
    event.data.frames.forEach((frame, index) => blocks.push({ frame, peak: event.data.peaks[index] ?? 0 }))
    const last = event.data.frames[event.data.frames.length - 1] ?? 0

    for (const waiter of waiters.splice(0)) {
      if (last >= waiter.frame) waiter.resolve()
      else waiters.push(waiter)
    }
  }

  node.connect(context.destination)

  return {
    context, node, blocks,
    untilFrame: (frame: number) => new Promise<void>((resolve) => { waiters.push({ frame, resolve }) }),
  }
}

type Rig = Awaited<ReturnType<typeof createRig>>

const stereoBuffer = (rig: Rig, seconds: number) => {
  const buffer = rig.context.createBuffer(channels, Math.round(seconds * rate), rate)

  for (let channel = 0; channel < channels; channel++) {
    const samples = buffer.getChannelData(channel)

    for (let index = 0; index < samples.length; index++) samples[index] = 0.25 * Math.sin(2 * Math.PI * (110 + channel) * index / rate)
  }

  return buffer
}

const assetOf = (assetId: string, buffer: AudioBuffer): AudioAssetRef => ({
  version: 1, assetId, frameCount: buffer.length, sampleRateHz: buffer.sampleRate, channelCount: buffer.numberOfChannels,
})

const pcmBytes = (buffer: AudioBuffer) => buffer.length * buffer.numberOfChannels * bytesPerSample

const openSession = async (rig: Rig) => {
  const capability = await detectPortableWasmCapability()

  if (!capability.available) throw new Error(capability.reason)

  return backend.createPlaybackSession(rig.context, capability, 8_192, rig.node)
}

type Session = Awaited<ReturnType<typeof openSession>>

const register = async (session: Session, assetId: string, buffer: AudioBuffer) => {
  const started = performance.now()
  const result = await session.registerAsset(assetOf(assetId, buffer), planarPcm(buffer), epoch)

  return { status: result.status, ms: performance.now() - started }
}

// ---- 1: one stereo asset of 1, 10 and 60 s ----
const measureSingle = async (rig: Rig, seconds: number) => {
  const buffer = stereoBuffer(rig, seconds)
  const session = await openSession(rig)

  try {
    const before = heap()
    const started = performance.now()
    const pending = session.registerAsset(assetOf(`single-${seconds}`, buffer), planarPcm(buffer), epoch)
    // postMessage has structured-cloned the planes by now: this is the moment the sender holds both copies.
    const afterDispatch = heap()
    const result = await pending
    const wallMs = performance.now() - started
    const after = heap()
    const peak = Math.max(before ?? 0, afterDispatch ?? 0, after ?? 0)

    return { seconds, pcmBytes: pcmBytes(buffer), status: result.status, wallMs, heapBefore: before, heapAfterDispatch: afterDispatch, heapPeak: peak, heapAfter: after }
  } finally {
    session.dispose()
  }
}

// ---- 2a: how many 10 s stereo assets, with a note played afterwards ----
const samplerTrack: RuntimeTrack = { id: trackId, name: 'Sample memory', kind: 'instrument', volume: 1, clips: [] }

const heldZone = (buffer: AudioBuffer): SamplerZone => ({
  id: 'zone', keyLow: 0, keyHigh: 127, velocityLow: 1, velocityHigh: 127, rootNote: 60, tuneCents: 0, gain: 1, pan: 0,
  roundRobinGroup: 0, roundRobinIndex: 0, playbackMode: 'forward-loop', startSec: 0, crossfadeSec: 0, chokeGroup: 0, envelopeMode: 'gate',
  sample: { assetKey: 'sample-memory:held', url: 'blob:sample-memory/held', sourceKind: 'upload', source: { durationSec: buffer.duration, sampleRate: buffer.sampleRate, channelCount: 1 } },
})

// The Sampler is built and started as the portable controller does: compile, prepare the graph, register its asset through
// registerGraphAsset, publish, paused transport, schedule.
const startSampler = async (rig: Rig, session: Session) => {
  const held = rig.context.createBuffer(1, rate, rate)
  const samples = held.getChannelData(0)

  for (let index = 0; index < samples.length; index++) samples[index] = 0.5 * Math.sin(2 * Math.PI * 220 * index / rate)
  const sampler = createDefaultSamplerParams()

  const compilation = compileLivePlaybackSnapshot({
    revision: 1, bpm: 120, tracks: [samplerTrack], sidechainRoutes: [],
    transport: { state: 'stopped', playheadSec: 0, loopEnabled: false, loopStartSec: 0, loopEndSec: 0 },
    renderState: {
      fx: { masterVolume: 1, masterFxInstances: [], trackFx: { [trackId]: {
        instances: [], samplerBuffers: new Map([['zone', { buffer: held, sourceStartFrame: 0 }]]),
        instrument: { kind: 'sampler', instanceId: 'sample-memory:sampler', params: { ...sampler, zones: [heldZone(held)], ampEnvelope: { ...sampler.ampEnvelope, releaseSec: 0.05 } } },
      } } },
      automationEnvelopes: [],
    },
  })

  if (!compilation.supported) throw new Error(`compile unsupported: ${compilation.reasons.join('; ')}`)
  const prepared = preparedSession(compilation.snapshot, rate, epoch, 1, LIVE_SCHEDULE_HORIZON_SEC)

  if (!prepared.supported) throw new Error(`prepare unsupported: ${prepared.reasons.join('; ')}`)
  await session.prepareGraph(prepared.graph)

  for (const asset of prepared.graph.assets) await registerGraphAsset(session, asset, compilation.snapshot, [], new Map(), epoch)
  await session.publishGraph(prepared.graph.revision)
  session.setTempo?.(compilation.snapshot.bpm)
  await session.setTransport(epoch, false, prepared.schedule.timeOrigin.frame)
  await session.installSchedule(prepared.schedule)
  await replaceSourcesAtomically({ session, revision: prepared.graph.revision, epoch, ordinary: [], prepared: [] })
  session.markActive()

  return { registeredAssets: prepared.graph.assets.length, held }
}

const playNote = async (rig: Rig, session: Session) => {
  await rig.untilFrame(Math.round(rig.context.currentTime * rate) + Math.round(0.2 * rate))
  const noteFrame = Math.round(rig.context.currentTime * rate)
  const idle = rig.blocks.filter((block) => block.frame >= noteFrame - Math.round(0.1 * rate) && block.frame < noteFrame)
  await session.queueInstrumentEvents?.(epoch, [{ nodeId: trackId, noteId: 1, sequence: 1, frame: 0, type: 'note-on', channel: 0, note: 60, value: 1 }])
  await rig.untilFrame(noteFrame + Math.round(0.4 * rate))
  const holdEnd = Math.round(rig.context.currentTime * rate)
  await session.queueInstrumentEvents?.(epoch, [{ nodeId: trackId, noteId: 1, sequence: 2, frame: 0, type: 'note-off', channel: 0, note: 60, value: 0 }])
  await rig.untilFrame(holdEnd + Math.round(1.6 * rate))
  const held = rig.blocks.filter((block) => block.frame >= noteFrame && block.frame < holdEnd)
  const tail = rig.blocks.filter((block) => block.frame >= holdEnd + Math.round(1.2 * rate))

  return {
    idleSilent: idle.length > 0 && idle.every((block) => block.peak <= silenceThreshold),
    peakWhileHeld: Math.max(0, ...held.map((block) => block.peak)),
    silentAfterRelease: tail.length > 50 && tail.every((block) => block.peak <= silenceThreshold),
  }
}

const measureThreshold = async (rig: Rig) => {
  const session = await openSession(rig)
  const faults: string[] = []
  session.onFault((error) => faults.push(error.message))

  try {
    const sampler = await startSampler(rig, session)
    const buffer = stereoBuffer(rig, 10)
    const heapBefore = heap()
    let accepted = 0
    let acceptedBytes = 0
    let rejection = 'none'
    const startedAt = performance.now()

    for (let index = 0; index < 200; index++) {
      const result = await register(session, `fill-${index}`, buffer)

      if (result.status !== 'registered') { rejection = result.status; break }

      accepted += 1
      acceptedBytes += pcmBytes(buffer)
    }

    const fillMs = performance.now() - startedAt
    const heapAfter = heap()
    // The heap is full for 10 s assets; a short one shows whether the failure left the allocator usable.
    const small = await register(session, 'small-after-rejection', stereoBuffer(rig, 0.1))
    const note = await playNote(rig, session)

    return {
      samplerAssets: sampler.registeredAssets, accepted, acceptedBytes, rejection, fillMs, heapBefore, heapAfter,
      smallAfterRejection: small.status, note, faults,
    }
  } finally {
    session.dispose()
  }
}

// ---- 2b: the largest single asset, bisected in 1 MiB steps on an empty session ----
const probeSingle = async (rig: Rig, mebibytes: number) => {
  const frames = mebibytes * mebibyte / (channels * bytesPerSample)
  const buffer = rig.context.createBuffer(channels, frames, rate)
  const session = await openSession(rig)

  try {
    return (await register(session, 'probe', buffer)).status
  } finally {
    session.dispose()
  }
}

const measureLargest = async (rig: Rig) => {
  let low = 0
  let high = wasmHeapBytes / mebibyte
  const probes: { mebibytes: number; status: string }[] = []

  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2)
    const status = await probeSingle(rig, middle)
    probes.push({ mebibytes: middle, status })

    if (status === 'registered') low = middle
    else high = middle
  }

  return { largestAcceptedMebibytes: low, smallestRejectedMebibytes: high, probes }
}

// ---- 2c: the asset-count cap, with 64-frame mono assets so bytes cannot bind (DAW_AUDIO_CORE_MAX_ASSETS is 256 in audio_core.h; the research doc quotes a stale 64) ----
const measureCountCap = async (rig: Rig) => {
  const session = await openSession(rig)
  const tiny = rig.context.createBuffer(1, 64, rate)
  let accepted = 0
  let rejection = 'none'

  try {
    for (let index = 0; index < 300; index++) {
      const result = await register(session, `tiny-${index}`, tiny)

      if (result.status !== 'registered') { rejection = result.status; break }

      accepted += 1
    }

    return { accepted, rejection }
  } finally {
    session.dispose()
  }
}

const run = async () => {
  const rig = await createRig()

  try {
    const singles = []

    for (const seconds of [1, 10, 60]) singles.push(await measureSingle(rig, seconds))
    const threshold = await measureThreshold(rig)
    const largest = await measureLargest(rig)
    const countCap = await measureCountCap(rig)

    const results = {
      'single-1s-registered': singles[0]?.status === 'registered',
      'single-10s-registered': singles[1]?.status === 'registered',
      'single-60s-registered': singles[2]?.status === 'registered',
      'fill-stopped-on-capacity-exceeded': threshold.rejection === 'capacity-exceeded',
      'fill-accepted-some': threshold.accepted > 0,
      'sampler-sounds-after-threshold': threshold.note.peakWhileHeld > soundThreshold,
      'sampler-silent-before-and-after': threshold.note.idleSilent && threshold.note.silentAfterRelease,
      'no-session-fault': threshold.faults.length === 0,
      'largest-bisect-converged': largest.smallestRejectedMebibytes - largest.largestAcceptedMebibytes === 1,
      'count-cap-found': countCap.rejection !== 'none',
    }

    Object.defineProperty(window, '__browserFixtureData', { value: {
      sampleRate: rate, channels, wasmHeapBytes, soundThreshold, silenceThreshold,
      heapSource: heap() === null ? 'unavailable' : 'performance.memory.usedJSHeapSize',
      crossOriginIsolated: window.crossOriginIsolated,
      measureUserAgentSpecificMemory: 'measureUserAgentSpecificMemory' in performance,
      singles, threshold, largest, countCap,
    } })
    Object.defineProperty(window, '__browserFixtureResults', { value: results })
  } catch (error) {
    Object.assign(window, { __browserFixtureError: String(error instanceof Error ? error.stack : error) })
  }
}

void run()
