import { isJsonBoolean, isJsonNumber, isJsonObject, type JsonValue, type SpectrumSettings } from '@daw-browser/shared'
import { disconnectAudioNodes } from './effects/chain'
import { loadWorkletModule } from './worklet-loader'
import { resolveWorkletModuleUrl, trackMeterWorklet } from './worklet-manifest'
import { observeResource, type ResourceObserver } from './runtime-diagnostics'
import { safeDisconnect } from './safe-disconnect'
import { createSpectrumTap } from './spectrum-analyser'

export type SpectrumFrame = {
  data: Float32Array
  sampleRate: number
  graphRevision?: number
  transportEpoch?: number
  sequence?: bigint
  nodeId?: bigint
  fftSize?: number
  binCount?: number
}

export type TrackStereoLevels = {
  left: number
  right: number
  // Absent from sources that only report RMS (the native host).
  clipped?: boolean
}

export type TrackStereoLevelsBatch = ReadonlyMap<string, TrackStereoLevels>

export type TrackStereoLevelsListener = (levels: TrackStereoLevelsBatch) => void

export type MasterStereoLevelsListener = (levels: TrackStereoLevels) => void

export type TrackMeterChannelFrame = {
  samplePeak: number
  rms: number
  clipping: boolean
  dcMean: number
  truePeak: number | null
}

export type TrackMeterFrame = {
  frameCount: number
  channels: readonly [TrackMeterChannelFrame, TrackMeterChannelFrame]
  correlation: number
}

export type TrackMeterFrameBatch = ReadonlyMap<string, TrackMeterFrame>

export type TrackMeterFrameListener = (frames: TrackMeterFrameBatch) => void

const readChannelFrame = (value: JsonValue): TrackMeterChannelFrame | null => {
  if (!isJsonObject(value)) return null

  if (!('samplePeak' in value) || !isJsonNumber(value.samplePeak) || !Number.isFinite(value.samplePeak) || value.samplePeak < 0) return null

  if (!('rms' in value) || !isJsonNumber(value.rms) || !Number.isFinite(value.rms) || value.rms < 0) return null

  if (!('clipping' in value) || !isJsonBoolean(value.clipping)) return null

  if (!('dcMean' in value) || !isJsonNumber(value.dcMean) || !Number.isFinite(value.dcMean)) return null

  if (!('truePeak' in value) || (value.truePeak !== null
    && (!isJsonNumber(value.truePeak) || !Number.isFinite(value.truePeak) || value.truePeak < 0))) return null

  return {
    samplePeak: value.samplePeak,
    rms: value.rms,
    clipping: value.clipping,
    dcMean: value.dcMean,
    truePeak: value.truePeak,
  }
}

export function readTrackMeterFrame(data: JsonValue): TrackMeterFrame | null {
  if (!isJsonObject(data) || !('type' in data) || data.type !== 'meter-frame') return null

  if (!('frameCount' in data) || !isJsonNumber(data.frameCount)
    || !Number.isInteger(data.frameCount) || data.frameCount < 0) return null

  if (!('channels' in data) || !Array.isArray(data.channels) || data.channels.length !== 2) return null

  if (!('correlation' in data) || !isJsonNumber(data.correlation)
    || !Number.isFinite(data.correlation) || data.correlation < -1 || data.correlation > 1) return null
  const left = readChannelFrame(data.channels[0])
  const right = readChannelFrame(data.channels[1])

  if (!left || !right) return null

  return { frameCount: data.frameCount, channels: [left, right], correlation: data.correlation }
}

export function createMeteringRuntime(options: {
  getFaultGeneration?: () => number
  onWorkletFault?: (generation: number, trackId: string) => void
  resourceObserver?: ResourceObserver
} = {}) {
  const spectrumTaps = new Map<string, ReturnType<typeof createSpectrumTap>>()
  const workletNodes = new Map<string, AudioWorkletNode>()
  const workletGenerations = new Map<string, number>()
  const retriedWorkletGenerations = new Map<string, number>()
  const workletLevels = new Map<string, TrackStereoLevels>()
  const pendingLevels = new Map<string, TrackStereoLevels>()
  let masterWorkletNode: AudioWorkletNode | undefined
  let masterWorkletGeneration = 0
  let masterWorkletRetryGeneration: number | undefined
  let masterLevels: TrackStereoLevels | undefined
  let pendingMasterLevels: TrackStereoLevels | undefined
  const workletFrames = new Map<string, TrackMeterFrame>()
  const pendingFrames = new Map<string, TrackMeterFrame>()
  const listeners = new Set<TrackStereoLevelsListener>()
  const masterListeners = new Set<MasterStereoLevelsListener>()
  const frameListeners = new Set<TrackMeterFrameListener>()
  const levelListenerReleases = new Map<TrackStereoLevelsListener, Set<() => void>>()
  const masterListenerReleases = new Map<MasterStereoLevelsListener, Set<() => void>>()
  const frameListenerReleases = new Map<TrackMeterFrameListener, Set<() => void>>()
  const workletReleases = new Map<string, () => void>()
  const workletGains = new Map<string, GainNode>()
  let releaseMasterWorkletResource: () => void = () => undefined
  const zeroTrackStereoLevels: TrackStereoLevels = { left: 0, right: 0 }
  let flushHandle: number | null = null
  let releaseFlush: () => void = () => undefined
  let closed = false

  const emit = (levels: TrackStereoLevelsBatch) => {
    for (const listener of listeners) listener(levels)
  }

  // Justified requestAnimationFrame: worklet meter messages arrive faster than the display repaints, and listeners draw. One frame
  // callback is armed per batch (never re-armed from inside itself), so levels reach listeners at most once per display frame and
  // nothing runs while no meter message is pending. close() cancels a pending frame.
  const scheduleFlush = () => {
    if (flushHandle !== null) return
    flushHandle = requestAnimationFrame(() => {
      flushHandle = null
      releaseFlush()
      releaseFlush = () => undefined

      if (pendingLevels.size > 0) {
        const batch = new Map(pendingLevels)
        pendingLevels.clear()
        emit(batch)
      }

      if (pendingMasterLevels) {
        const next = pendingMasterLevels
        pendingMasterLevels = undefined

        for (const listener of masterListeners) listener(next)
      }

      if (pendingFrames.size > 0) {
        const frames = new Map(pendingFrames)
        pendingFrames.clear()

        for (const listener of frameListeners) listener(frames)
      }
    })
    releaseFlush = observeResource(options.resourceObserver, 'animation-frames', `track-meter-flush`)
  }

  const queueLevels = (trackId: string, levels: TrackStereoLevels) => {
    pendingLevels.set(trackId, levels)
    scheduleFlush()
  }

  const queueMasterLevels = (levels: TrackStereoLevels) => {
    pendingMasterLevels = levels
    scheduleFlush()
  }

  const updateWorkletSubscriptionState = () => {
    const active = listeners.size > 0 || masterListeners.size > 0 || frameListeners.size > 0

    for (const node of workletNodes.values()) node.port.postMessage({ active, truePeak: frameListeners.size > 0 })
    masterWorkletNode?.port.postMessage({ active, truePeak: false })
  }

  const ensureWorkletModule = (ctx: AudioContext) => {
    try {
      return loadWorkletModule(ctx, resolveWorkletModuleUrl(trackMeterWorklet.modulePath))
        .then(() => true)
        .catch(() => false)
    } catch {
      return Promise.resolve(false)
    }
  }

  const releaseTrackMeterWorklet = (trackId: string, expected?: AudioWorkletNode) => {
    const node = workletNodes.get(trackId)

    if (!node || (expected && node !== expected)) return
    const gain = workletGains.get(trackId)

    safeDisconnect(gain, node)

    node.port.onmessage = null
    node.onprocessorerror = null

    try { node.port.close() } catch {}

    disconnectAudioNodes([node])
    workletNodes.delete(trackId)
    workletGains.delete(trackId)
    workletReleases.get(trackId)?.()
    workletReleases.delete(trackId)
  }

  const constructTrackMeterWorklet = (
    ctx: AudioContext,
    trackId: string,
    gain: GainNode,
    isCurrentOutput: () => boolean,
    generation: number,
  ) => {
    void ensureWorkletModule(ctx).then((ready) => {
      if (!ready || closed || workletGenerations.get(trackId) !== generation || workletNodes.has(trackId) || !isCurrentOutput()) return
      let node: AudioWorkletNode

      try {
        node = new AudioWorkletNode(ctx, trackMeterWorklet.processorName, {
          numberOfInputs: 1,
          numberOfOutputs: 0,
          channelCount: 2,
          channelCountMode: 'explicit',
          channelInterpretation: 'speakers',
        })
      } catch {
        return
      }

      node.port.postMessage({ active: listeners.size > 0 || frameListeners.size > 0, truePeak: frameListeners.size > 0 })
      const faultGeneration = options.getFaultGeneration?.() ?? 0
      node.port.onmessage = (event) => {
        const frame = readTrackMeterFrame(event.data)

        if (!frame) return
        // Late frame subscribers replay workletFrames, so the latest frame is always kept current.
        workletFrames.set(trackId, frame)

        if (frameListeners.size > 0) pendingFrames.set(trackId, frame)
        const left = Math.min(1, Math.max(0, frame.channels[0].rms))
        const right = Math.min(1, Math.max(0, frame.channels[1].rms))
        const clipped = frame.channels[0].clipping || frame.channels[1].clipping
        const previous = workletLevels.get(trackId)

        // Published level records are shared with listeners, so a changed level gets a new record instead of a mutated one.
        // A clipped frame is always published: it is an event the clip indicator latches, even when the level is unchanged.
        if (!clipped && previous?.left === left && previous.right === right && previous.clipped === clipped) {
          if (frameListeners.size > 0) scheduleFlush()

          return
        }

        const next = { left, right, clipped }
        workletLevels.set(trackId, next)
        queueLevels(trackId, next)
      }

      node.onprocessorerror = () => {
        if (workletNodes.get(trackId) !== node || workletGenerations.get(trackId) !== generation) return
        releaseTrackMeterWorklet(trackId, node)
        workletLevels.delete(trackId)
        pendingLevels.delete(trackId)
        queueLevels(trackId, zeroTrackStereoLevels)
        options.onWorkletFault?.(faultGeneration, trackId)

        if (retriedWorkletGenerations.get(trackId) === generation || closed || !isCurrentOutput()) return
        retriedWorkletGenerations.set(trackId, generation)
        constructTrackMeterWorklet(ctx, trackId, gain, isCurrentOutput, generation)
      }

      gain.connect(node)
      workletNodes.set(trackId, node)
      workletGains.set(trackId, gain)
      workletReleases.set(trackId, observeResource(options.resourceObserver, 'audio-worklet-nodes', node))
    })
  }

  const ensureTrackMeterWorklet = (ctx: AudioContext, trackId: string, gain: GainNode, isCurrentOutput: () => boolean) => {
    const existing = workletNodes.get(trackId)

    if (existing) {
      gain.connect(existing)

      return
    }

    const generation = (workletGenerations.get(trackId) ?? 0) + 1
    workletGenerations.set(trackId, generation)
    constructTrackMeterWorklet(ctx, trackId, gain, isCurrentOutput, generation)
  }

  const releaseMasterMeterWorklet = (expected?: AudioWorkletNode) => {
    const node = masterWorkletNode

    if (!node || (expected && node !== expected)) return

    try { node.port.close() } catch {}

    node.port.onmessage = null
    node.onprocessorerror = null
    disconnectAudioNodes([node])
    masterWorkletNode = undefined
    releaseMasterWorkletResource()
    releaseMasterWorkletResource = () => undefined
  }

  const ensureMasterMeterWorklet = (
    ctx: AudioContext,
    input: GainNode,
    isCurrentOutput: () => boolean,
    retryGeneration?: number,
  ) => {
    if (masterWorkletNode) {
      input.connect(masterWorkletNode)

      return
    }

    const generation = retryGeneration ?? masterWorkletGeneration + 1

    if (retryGeneration === undefined) masterWorkletGeneration = generation
    void ensureWorkletModule(ctx).then((ready) => {
      if (!ready || closed || masterWorkletGeneration !== generation || masterWorkletNode || !isCurrentOutput()) return
      let node: AudioWorkletNode

      try {
        node = new AudioWorkletNode(ctx, trackMeterWorklet.processorName, {
          numberOfInputs: 1,
          numberOfOutputs: 0,
          channelCount: 2,
          channelCountMode: 'explicit',
          channelInterpretation: 'speakers',
        })
      } catch {
        return
      }

      node.port.postMessage({ active: masterListeners.size > 0, truePeak: false })
      const faultGeneration = options.getFaultGeneration?.() ?? 0
      node.port.onmessage = (event) => {
        const frame = readTrackMeterFrame(event.data)

        if (!frame) return

        const next = {
          left: Math.min(1, Math.max(0, frame.channels[0].rms)),
          right: Math.min(1, Math.max(0, frame.channels[1].rms)),
          clipped: frame.channels[0].clipping || frame.channels[1].clipping,
        }

        masterLevels = next
        queueMasterLevels(next)
      }

      node.onprocessorerror = () => {
        if (masterWorkletNode !== node || masterWorkletGeneration !== generation) return
        releaseMasterMeterWorklet(node)
        masterLevels = undefined
        queueMasterLevels(zeroTrackStereoLevels)
        options.onWorkletFault?.(faultGeneration, 'master')

        if (masterWorkletRetryGeneration === generation || closed || !isCurrentOutput()) return
        masterWorkletRetryGeneration = generation
        ensureMasterMeterWorklet(ctx, input, isCurrentOutput, generation)
      }

      input.connect(node)
      masterWorkletNode = node
      releaseMasterWorkletResource = observeResource(options.resourceObserver, 'audio-worklet-nodes', node)
    })
  }

  return {
    subscribeTrackStereoLevels: (listener: TrackStereoLevelsListener) => {
      listeners.add(listener)
      const release = observeResource(options.resourceObserver, 'event-listeners', listener)
      const releases = levelListenerReleases.get(listener) ?? new Set<() => void>()
      releases.add(release)
      levelListenerReleases.set(listener, releases)

      // A clip is an event, not a state: a listener that joins late must not re-latch a light the user already reset.
      if (workletLevels.size > 0) listener(new Map([...workletLevels].map(([id, entry]) => [id, { ...entry, clipped: false }])))
      updateWorkletSubscriptionState()
      let released = false

      return () => {
        if (released) return
        released = true
        release()
        releases.delete(release)

        if (releases.size === 0) {
          levelListenerReleases.delete(listener)
          listeners.delete(listener)
        }

        updateWorkletSubscriptionState()
      }
    },
    subscribeMasterStereoLevels: (listener: MasterStereoLevelsListener) => {
      masterListeners.add(listener)
      const release = observeResource(options.resourceObserver, 'event-listeners', listener)
      const releases = masterListenerReleases.get(listener) ?? new Set<() => void>()
      releases.add(release)
      masterListenerReleases.set(listener, releases)
      listener(masterLevels ? { ...masterLevels, clipped: false } : zeroTrackStereoLevels)
      updateWorkletSubscriptionState()
      let released = false

      return () => {
        if (released) return
        released = true
        release()
        releases.delete(release)

        if (releases.size === 0) {
          masterListenerReleases.delete(listener)
          masterListeners.delete(listener)
        }

        updateWorkletSubscriptionState()
      }
    },
    subscribeTrackMeterFrames: (listener: TrackMeterFrameListener) => {
      frameListeners.add(listener)
      const release = observeResource(options.resourceObserver, 'event-listeners', listener)
      const releases = frameListenerReleases.get(listener) ?? new Set<() => void>()
      releases.add(release)
      frameListenerReleases.set(listener, releases)

      if (workletFrames.size > 0) listener(new Map(workletFrames))
      updateWorkletSubscriptionState()
      let released = false

      return () => {
        if (released) return
        released = true
        release()
        releases.delete(release)

        if (releases.size === 0) {
          frameListenerReleases.delete(listener)
          frameListeners.delete(listener)
        }

        updateWorkletSubscriptionState()
      }
    },
    resetTrackMeters: () => {
      for (const node of workletNodes.values()) node.port.postMessage({ type: 'reset' })
      masterWorkletNode?.port.postMessage({ type: 'reset' })
    },
    reconnectTrackMeters: (ctx: AudioContext, trackId: string, output: GainNode, isCurrentOutput: () => boolean) => {
      ensureTrackMeterWorklet(ctx, trackId, output, isCurrentOutput)
    },
    reconnectMasterMeter: (ctx: AudioContext, input: GainNode, isCurrentOutput: () => boolean) => {
      ensureMasterMeterWorklet(ctx, input, isCurrentOutput)
    },
    getTrackSpectrum: (ctx: AudioContext | null, trackId: string, output: GainNode | undefined, settings: SpectrumSettings) => {
      if (!ctx || !output) return null
      let tap = spectrumTaps.get(trackId)

      // The mixer rebuilds a track's output node; the tap follows the current one.
      if (tap && tap.source !== output) {
        tap.dispose()
        tap = undefined
      }

      if (!tap) {
        tap = createSpectrumTap(ctx, output, (node) => observeResource(options.resourceObserver, 'audio-nodes', node))
        spectrumTaps.set(trackId, tap)
      }

      return tap.read(settings)
    },
    disposeTrack: (trackId: string) => {
      workletGenerations.set(trackId, (workletGenerations.get(trackId) ?? 0) + 1)
      releaseTrackMeterWorklet(trackId)
      retriedWorkletGenerations.delete(trackId)

      if (workletLevels.has(trackId) || pendingLevels.has(trackId)) {
        queueLevels(trackId, zeroTrackStereoLevels)
      }

      workletLevels.delete(trackId)
      workletFrames.delete(trackId)
      pendingFrames.delete(trackId)
      spectrumTaps.get(trackId)?.dispose()
      spectrumTaps.delete(trackId)
    },
    close: () => {
      closed = true

      for (const trackId of Array.from(workletNodes.keys())) releaseTrackMeterWorklet(trackId)
      releaseMasterMeterWorklet()
      workletGenerations.clear()
      retriedWorkletGenerations.clear()
      workletLevels.clear()
      masterLevels = undefined
      workletFrames.clear()
      pendingLevels.clear()
      pendingMasterLevels = undefined
      pendingFrames.clear()

      for (const listener of masterListeners) listener(zeroTrackStereoLevels)
      listeners.clear()
      masterListeners.clear()
      frameListeners.clear()

      for (const releases of levelListenerReleases.values()) {
        for (const release of releases) release()
      }

      for (const releases of frameListenerReleases.values()) {
        for (const release of releases) release()
      }

      levelListenerReleases.clear()

      for (const releases of masterListenerReleases.values()) {
        for (const release of releases) release()
      }

      masterListenerReleases.clear()
      frameListenerReleases.clear()

      if (flushHandle !== null) {
        cancelAnimationFrame(flushHandle)
        flushHandle = null
        releaseFlush()
        releaseFlush = () => undefined
      }

      for (const tap of spectrumTaps.values()) tap.dispose()
      spectrumTaps.clear()
    },
  }
}
