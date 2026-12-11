import { nativeGraphNodeId, nativeMasterNodeId } from "@daw-browser/audio-engine/native-host-wire"
import type { NativeHostDeviceTapFrame, NativeHostMeterBatch, NativeHostSpectrumFrame } from "@daw-browser/audio-engine/native-host-wire"
import { createDeviceTapHub } from "@daw-browser/audio-engine/device-tap"
import type { SpectrumFrame, TrackStereoLevels, TrackStereoLevelsBatch } from "@daw-browser/audio-engine/audio-engine"
import { createDefaultSpectrumSettings, type SpectrumSettings } from "@daw-browser/shared"
import type { DesktopBridge } from "~/types/desktop-bridge"
import type { NativeSessionReply } from "./native-publication-transaction"

type NativeSessionBridge = NonNullable<DesktopBridge["audioHost"]>["session"]

type NativeObservationSession = {
  onMeterBatch?: NativeSessionBridge["onMeterBatch"]
  onSpectrumFrame?: NativeSessionBridge["onSpectrumFrame"]
  setSpectrumNode?: NativeSessionBridge["setSpectrumNode"]
  onDeviceTapFrame?: NativeSessionBridge["onDeviceTapFrame"]
  setDeviceTapNode?: NativeSessionBridge["setDeviceTapNode"]
}

type NativeObservationHost = {
  session: NativeObservationSession | undefined
  transportEpoch: () => number
  // The controller's session facts as they stand now; a spectrum selection reply is judged against them.
  state: () => {
    sessionStarted: boolean
    sessionGeneration: number
    prepared: boolean
    preparedProjectId: string | undefined
    preparedProjectGeneration: number | undefined
    projectId: string | undefined
    projectGeneration: number
  }
}

type NativeObservationMaps = {
  meters: Map<bigint, string>
  spectrum: Map<string, bigint>
}

// Native track meters, the spectrum analyser and the device tap as one observation: the node maps of the prepared graph,
// the latest levels and frame, and which node the host has been asked to select for the analyser and for the tap.
export const createNativeObservation = (host: NativeObservationHost) => {
  const meterListeners = new Set<(levels: TrackStereoLevelsBatch) => void>()
  const masterMeterListeners = new Set<(levels: TrackStereoLevels) => void>()
  const spectrumListeners = new Set<(frame: SpectrumFrame | null) => void>()
  let unsubscribeMeters: (() => void) | undefined
  let unsubscribeSpectrum: (() => void) | undefined
  let unsubscribeDeviceTap: (() => void) | undefined
  let latestDeviceTapSequence = 0n

  // The host measures the chain of one track; a refused selection (the graph is not published yet) is asked again at the next publication.
  const deviceTap = createDeviceTapHub((nodeId) => {
    if (host.state().sessionStarted) void host.session?.setDeviceTapNode?.(nodeId).catch(() => undefined)
  })

  let meterNodeIds = new Map<bigint, string>()
  let meterRevision = 0
  let latestMeterSequence = 0n
  let levels: TrackStereoLevelsBatch = new Map()
  let masterLevels: TrackStereoLevels = { left: 0, right: 0 }
  let spectrumNodeIds = new Map<string, bigint>()
  let spectrumTarget: string | undefined
  let spectrumSettings = createDefaultSpectrumSettings()
  let spectrumDesiredNodeId: bigint | null | undefined
  // The host's analyser runs with the settings it last accepted along with its node.
  let spectrumSelectedNodeId: bigint | null | undefined
  let spectrumSelectedSettings: SpectrumSettings | undefined
  let spectrumSelectionGeneration = 0
  let spectrumSelectionRequest: { generation: number; nodeId: bigint | null; settings: SpectrumSettings } | undefined
  let latestSpectrumSequence = 0n

  const resetMeters = () => {
    const next = new Map<string, TrackStereoLevels>()

    for (const nodeId of meterNodeIds.values()) {
      if (nodeId !== "master") next.set(nodeId, { left: 0, right: 0 })
    }

    levels = next
    masterLevels = { left: 0, right: 0 }

    for (const listener of meterListeners) listener(next)

    for (const listener of masterMeterListeners) listener(masterLevels)
  }

  const reconcileSpectrumSelection = (ownershipReleased = false) => {
    if (!host.state().sessionStarted) return
    const target = spectrumTarget
    spectrumDesiredNodeId = target === undefined ? null : spectrumNodeIds.get(target)
    // A target absent from the active map may be a candidate-only node. Keep
    // the request pending until publication promotes its observation map.
    const nodeId = spectrumDesiredNodeId

    if (nodeId === undefined) return

    const settings = spectrumSettings

    const sameSettings = (other: SpectrumSettings | undefined) =>
      other?.block === settings.block && other.channel === settings.channel

    const supersedesRequest = spectrumSelectionRequest !== undefined
      && (spectrumSelectionRequest.nodeId !== nodeId || !sameSettings(spectrumSelectionRequest.settings))

    if (nodeId === spectrumSelectedNodeId && sameSettings(spectrumSelectedSettings) && !supersedesRequest) return

    if (!ownershipReleased && spectrumSelectionRequest?.nodeId === nodeId && sameSettings(spectrumSelectionRequest.settings)) return
    const session = host.session
    const requested = host.state()
    const selectionGeneration = ++spectrumSelectionGeneration
    spectrumSelectionRequest = { generation: selectionGeneration, nodeId, settings }

    const finish = (reply: NativeSessionReply | undefined) => {
      if (spectrumSelectionRequest?.generation !== selectionGeneration) {
        // A stale successful command still changed the host. Reassert the
        // desired target after that reply, not merely the renderer cache.
        if (reply?.ok && requested.sessionGeneration === host.state().sessionGeneration
          && nodeId !== spectrumDesiredNodeId) {
          spectrumSelectedNodeId = undefined
          spectrumSelectedSettings = undefined
          reconcileSpectrumSelection(true)
        }

        return
      }

      spectrumSelectionRequest = undefined
      const now = host.state()

      if (!reply?.ok || selectionGeneration !== spectrumSelectionGeneration
        || requested.sessionGeneration !== now.sessionGeneration || !now.prepared || !now.sessionStarted
        || now.preparedProjectId !== requested.projectId || now.preparedProjectGeneration !== requested.projectGeneration
        || requested.projectId !== now.projectId || requested.projectGeneration !== now.projectGeneration) return
      spectrumSelectedNodeId = nodeId
      spectrumSelectedSettings = settings
    }

    void session?.setSpectrumNode?.(nodeId, settings).then(finish, () => finish(undefined))
  }

  const handleSpectrumFrame = (frame: NativeHostSpectrumFrame) => {
    const nodeId = spectrumNodeIds.get(spectrumTarget ?? "")

    if (
      !nodeId || frame.graphRevision !== meterRevision
      || frame.transportEpoch !== host.transportEpoch() || frame.nodeId !== nodeId
      || frame.sequence <= latestSpectrumSequence
    ) return
    latestSpectrumSequence = frame.sequence

    const next: SpectrumFrame = {
      data: frame.data,
      sampleRate: frame.sampleRateHz,
      graphRevision: frame.graphRevision,
      transportEpoch: frame.transportEpoch,
      sequence: frame.sequence,
      nodeId: frame.nodeId,
      fftSize: frame.fftSize,
      binCount: frame.binCount,
    }

    for (const listener of spectrumListeners) listener(next)
  }

  const handleDeviceTapFrame = (frame: NativeHostDeviceTapFrame) => {
    if (frame.graphRevision !== meterRevision || frame.transportEpoch !== host.transportEpoch()
      || frame.sequence <= latestDeviceTapSequence) return
    latestDeviceTapSequence = frame.sequence
    deviceTap.push(frame.block)
  }

  const handleMeterBatch = (batch: NativeHostMeterBatch) => {
    if (batch.graphRevision !== meterRevision || batch.transportEpoch !== host.transportEpoch()
      || batch.sequence <= latestMeterSequence) return
    latestMeterSequence = batch.sequence
    const changed = new Map<string, TrackStereoLevels>()
    let master: TrackStereoLevels | undefined

    for (const entry of batch.entries) {
      const nodeId = meterNodeIds.get(entry.nodeId)

      if (!nodeId) continue

      const next = {
        left: Math.min(1, Math.max(0, entry.leftRms)),
        right: Math.min(1, Math.max(0, entry.rightRms)),
        clipped: Math.max(entry.leftPeak, entry.rightPeak) >= 1,
      }

      if (nodeId === "master") master = next
      else changed.set(nodeId, next)
    }

    if (changed.size > 0) {
      levels = new Map([...levels, ...changed])

      for (const listener of meterListeners) listener(changed)
    }

    if (master) {
      masterLevels = master

      for (const listener of masterMeterListeners) listener(master)
    }
  }

  const clearSpectrumFrame = () => {
    latestSpectrumSequence = 0n

    for (const listener of spectrumListeners) listener(null)
  }

  return {
    maps: (tracks: readonly { id: string }[]): NativeObservationMaps => ({
      meters: new Map<bigint, string>([
        ...tracks.map((track) => [nativeGraphNodeId(track.id), track.id] as const),
        [nativeMasterNodeId, "master"],
      ]),
      spectrum: new Map<string, bigint>([
        ...tracks.map((track) => [track.id, nativeGraphNodeId(track.id)] as const),
        ["master", nativeMasterNodeId] as const,
      ]),
    }),
    promote: (revision: number, candidate: NativeObservationMaps) => {
      const previousTracks = new Set([...meterNodeIds.values()].filter((id) => id !== "master"))
      const nextTracks = new Set([...candidate.meters.values()].filter((id) => id !== "master"))
      const changed = new Map<string, TrackStereoLevels>()
      const next = new Map(levels)

      for (const id of previousTracks) {
        if (nextTracks.has(id)) continue
        next.delete(id)
        changed.set(id, { left: 0, right: 0 })
      }

      for (const id of nextTracks) {
        if (previousTracks.has(id)) continue
        next.set(id, { left: 0, right: 0 })
        changed.set(id, { left: 0, right: 0 })
      }

      const target = spectrumTarget
      const wasSelected = target !== undefined && spectrumNodeIds.has(target)
      const nextNodeId = target === undefined ? undefined : candidate.spectrum.get(target)
      meterRevision = revision
      meterNodeIds = candidate.meters
      spectrumNodeIds = candidate.spectrum
      const nodes = new Set(candidate.spectrum.values())
      deviceTap.reset((nodeId) => nodes.has(nodeId))

      if (target !== undefined && candidate.spectrum.has(target)) {
        spectrumDesiredNodeId = candidate.spectrum.get(target)
        reconcileSpectrumSelection(true)
      }

      levels = next

      if (changed.size > 0) {
        for (const listener of meterListeners) listener(changed)
      }

      if (target === undefined) return

      if (nextNodeId !== undefined) return

      if (!wasSelected) return
      spectrumTarget = undefined
      spectrumDesiredNodeId = null
      latestSpectrumSequence = 0n

      for (const listener of spectrumListeners) listener(null)

      if (host.state().sessionStarted) reconcileSpectrumSelection(true)
    },
    // A new prepared graph: its meters start at zero and its analyser has no frame yet.
    configure: (revision: number, tracks: readonly { id: string }[]) => {
      meterRevision = revision
      latestMeterSequence = 0n
      meterNodeIds = new Map([
        ...tracks.map((track) => [nativeGraphNodeId(track.id), track.id] as const),
        [nativeMasterNodeId, "master"],
      ])
      resetMeters()
      spectrumNodeIds = new Map([
        ...tracks.map((track) => [track.id, nativeGraphNodeId(track.id)] as const),
        ["master", nativeMasterNodeId] as const,
      ])
      latestSpectrumSequence = 0n
      latestDeviceTapSequence = 0n

      for (const listener of spectrumListeners) listener(null)
    },
    attach: () => {
      unsubscribeMeters?.()
      unsubscribeMeters = host.session?.onMeterBatch?.(handleMeterBatch)
      unsubscribeSpectrum?.()
      unsubscribeSpectrum = host.session?.onSpectrumFrame?.(handleSpectrumFrame)
      unsubscribeDeviceTap?.()
      unsubscribeDeviceTap = host.session?.onDeviceTapFrame?.(handleDeviceTapFrame)
    },
    forgetSpectrumSelection: () => { spectrumSelectedNodeId = undefined; spectrumSelectedSettings = undefined },
    clear: () => {
      unsubscribeMeters?.()
      unsubscribeMeters = undefined
      resetMeters()
      meterNodeIds = new Map()
      meterRevision = 0
      latestMeterSequence = 0n
      unsubscribeSpectrum?.()
      unsubscribeSpectrum = undefined
      spectrumNodeIds = new Map()
      latestSpectrumSequence = 0n
      spectrumSelectionGeneration += 1
      spectrumDesiredNodeId = undefined
      spectrumSelectedNodeId = undefined
      spectrumSelectedSettings = undefined
      spectrumSelectionRequest = undefined
      unsubscribeDeviceTap?.()
      unsubscribeDeviceTap = undefined
      latestDeviceTapSequence = 0n
      deviceTap.reset()

      for (const listener of spectrumListeners) listener(null)
    },
    setMeterRevision: (revision: number) => { meterRevision = revision },
    clearSpectrumFrame,
    reconcileSpectrumSelection,
    subscribeTrackMeters: (listener: (levels: TrackStereoLevelsBatch) => void) => {
      meterListeners.add(listener)

      // A clip is an event, not a state: a listener that joins late must not re-latch a light the user already reset.
      if (levels.size > 0) listener(new Map([...levels].map(([id, entry]) => [id, { ...entry, clipped: false }])))

      return () => meterListeners.delete(listener)
    },
    subscribeMasterMeter: (listener: (levels: TrackStereoLevels) => void) => {
      masterMeterListeners.add(listener)
      listener({ ...masterLevels, clipped: false })

      return () => masterMeterListeners.delete(listener)
    },
    subscribeDeviceChainLevels: deviceTap.subscribeChain,
    subscribeInstrumentActivity: deviceTap.subscribeActivity,
    subscribeSpectrum: (targetId: string, listener: (frame: SpectrumFrame | null) => void, settings: SpectrumSettings = createDefaultSpectrumSettings()) => {
      spectrumListeners.add(listener)
      spectrumTarget = targetId
      spectrumSettings = settings

      if (host.state().prepared) reconcileSpectrumSelection()
      listener(null)

      return () => {
        spectrumListeners.delete(listener)

        if (spectrumListeners.size === 0) {
          spectrumTarget = undefined
          reconcileSpectrumSelection(true)
        }
      }
    },
  }
}
