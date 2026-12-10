import { portableWasmProtocolVersion } from "@daw-browser/audio-engine/portable-wasm-protocol"
import type {
  LivePlaybackCompileContext,
  LivePlaybackSnapshot,
  LivePlaybackSnapshotCompilation,
  LivePlaybackTransport,
} from "~/lib/live-playback-snapshot"
import { preparePortablePagedStretchAssets } from "@daw-browser/audio-engine/portable-stretch-paging"
import { isPagedStretchAsset } from "~/lib/portable-playback-assets"
import type { PortablePreparedStretch } from "~/lib/portable-playback-assets"
import {
  withLiveContentOf,
  hasStretchClips,
  withSeamContentOf,
  onSharedTracks,
  onKeptEffects,
  inSessionOrder,
} from "~/lib/portable-snapshot-reconcile"
import { releasePreparations } from "~/lib/portable-paged-sources"
import type { PortableSession } from "~/lib/portable-paged-sources"
import { type PortableRecordingSession, type PreparedRuntime, type PortableControllerContext, safeProjectGeneration } from "~/lib/portable-playback-state"

export const createSessionLifecycle = ({ input, stretchRepository, playback, deviceTap, meters }: PortableControllerContext) => {
// A paused preview that fails the same way again (a live note per key press) says so once; a Play always does.
  const reportFault = (message: string, runTransport: boolean) => {
    if (runTransport || message !== playback.lastUnavailableMessage) input.reportFault?.(message)
    playback.lastUnavailableMessage = message
  }

const reportUnavailable = (reasons: readonly string[], runTransport: boolean) => reportFault(`Playback is unavailable: ${reasons.join(" ")}`, runTransport)

const releasePreparedStretchAssets = async (assets: readonly PortablePreparedStretch[]) => {
    const leases = new Set(assets.flatMap((asset) => isPagedStretchAsset(asset) ? [asset.lease] : []))
    await Promise.all([...leases].map((lease) => lease.release().catch(() => undefined)))
  }

const prepareStretch = (snapshot: LivePlaybackSnapshot, projectGeneration: number, signal?: AbortSignal) => preparePortablePagedStretchAssets({
    tracks: snapshot.tracks,
    projectBpm: snapshot.bpm,
    projectGeneration: safeProjectGeneration(projectGeneration),
    repository: stretchRepository,
    resolveSource: input.resolveSource,
    signal,
  })

const prepareCandidateStretch = async (snapshot: LivePlaybackSnapshot, projectGeneration: number) => {
    if (!hasStretchClips(snapshot)) return []
    const preparation = await prepareStretch(snapshot, projectGeneration)

    // A preparation a newer edit invalidated has no assets and is no failure: the adoption that carries that edit follows.
    return preparation.supported ? preparation.assets : undefined
  }

const disposeAdoptionCache = async (session: PortableSession | undefined) => {
    const cache = playback.adoptionCache
    playback.adoptionCache = undefined

    if (!cache) return

    if (session) {
      await releasePreparations(session, cache.preparations, playback.assetGeneration)
      await Promise.all(cache.assets.map((assetId) => session.releaseAsset?.(assetId, playback.assetGeneration).catch(() => undefined)))
    }

    await releasePreparedStretchAssets(cache.stretch ?? [])
  }

const clearActiveSessionState = () => {
    const session = playback.active
    const cleanup: Promise<unknown>[] = [disposeAdoptionCache(session)]
    playback.active = undefined
    deviceTap.attach(undefined)
    meters.attach(undefined)
    playback.activeProjectGeneration = undefined
    playback.activeTransport = undefined
    playback.positionSegments = []
    playback.seamRoundTripsMs = []
    playback.activeScheduleRange = undefined
    playback.activeRevision = undefined
    playback.activeGraph = undefined
    playback.activeSnapshot = undefined
    playback.activeFrameSchedule = undefined
    playback.retries.clear()

    if (session?.releaseAssetPreparation) {
      for (const preparation of playback.activePreparations) {
        if (!preparation.released) {
          cleanup.push(session.releaseAssetPreparation(preparation.id, playback.assetGeneration).then((result) => {
            if (result === "released") preparation.released = true
          }).catch(() => undefined))
        }
      }
    }

    playback.activePreparations = []
    playback.retiredAssets = []
    cleanup.push(releasePreparedStretchAssets(playback.retiredStretch.flatMap((retired) => retired.assets)))
    playback.retiredStretch = []
    playback.activeOrdinarySources = []
    playback.activeOrdinaryDescriptors = new Map()
    playback.activePreparedSources = []
    cleanup.push(releasePreparedStretchAssets(playback.activePreparedStretchAssets))
    playback.activePreparedStretchAssets = []
    playback.playing = false

    return Promise.all(cleanup)
  }

// The session owns its graph revision: an adoption advances it past the Timeline's nativePlaybackRevision, so a
  // compile made while a session is active carries the revision that session publishes. That holds only for content the
  // session can carry, what it plays apart from what it takes live; any other content needs a rebuild. A refresh or
  // adoption never installs it on this session (the worklet rejects a schedule for nodes it lacks).
  const compileSnapshot = async (
    transport: LivePlaybackTransport,
    context?: LivePlaybackCompileContext,
  ): Promise<LivePlaybackSnapshotCompilation> => {
    const compilation = await input.compileSnapshot(transport, context)
    const fingerprint = input.fingerprintSnapshot

    if (!compilation.supported || playback.activeRevision === undefined || !playback.activeSnapshot || !fingerprint) return compilation
    const next = inSessionOrder(compilation.snapshot, playback.activeSnapshot)

    // An adoption installs its schedule and sources at a seam, so it also takes tempo, loop, clip and track-set edits; a
    // refresh or a start does not: they extend the graph that plays.
    const [compared, installed] = context?.liveAdoption
      ? [onKeptEffects(onSharedTracks(withSeamContentOf(next, playback.activeSnapshot), playback.activeSnapshot), playback.activeSnapshot),
        onKeptEffects(onSharedTracks(playback.activeSnapshot, next), next)]
      : [next, playback.activeSnapshot]

    if (fingerprint(withLiveContentOf(compared, playback.activeSnapshot)) !== fingerprint(installed)) {
      return { supported: false, reasons: ["Portable playback requires a schedule rebuild."] }
    }

    return { ...compilation, snapshot: { ...next, revision: playback.activeRevision } }
  }

const releaseRuntime = async (runtime: PreparedRuntime | undefined) => {
    if (!runtime || runtime.released) return
    runtime.released = true
    const releases: Promise<unknown>[] = []

    for (const preparation of runtime.preparations) {
      if (!preparation.released) {
        const release = runtime.session.releaseAssetPreparation?.(preparation.id, runtime.assetGeneration)

        if (release) {
          releases.push(release.then((result) => {
            if (result === "released") preparation.released = true
          }).catch(() => undefined))
        }
      }
    }

    await Promise.all(releases)
    await releasePreparedStretchAssets(runtime.preparedStretchAssets)
    runtime.unsubscribeFault()
    runtime.session.dispose()
  }

const releaseExpiredPreparations = async (session: PortableSession, frame: number) => {
    const expired = playback.activePreparations.filter((preparation) => !preparation.released && preparation.stopFrame <= frame)

    if (session.releaseAssetPreparation && expired.length > 0) {
      const results = await Promise.all(expired.map(async (preparation) => ({
        preparation,
        result: await session.releaseAssetPreparation?.(preparation.id, playback.assetGeneration),
      })))

      const released = new Set(
        results.filter((entry) => entry.result === "released").map((entry) => entry.preparation.id),
      )

      for (const preparation of expired) {
        if (released.has(preparation.id)) preparation.released = true
      }

      playback.activePreparations = playback.activePreparations.filter((preparation) => !released.has(preparation.id))
    }

    // After the preparations: a paged asset answers asset-in-use while one holds it, and a release that throws is still
    // owed. Both are asked again at the next report.
    const due = playback.retiredAssets.filter((retired) => retired.seamFrame <= frame)
    playback.retiredAssets = playback.retiredAssets.filter((retired) => !due.includes(retired))

    const answers = await Promise.all(due.map(async (retired) => {
      try {
        return { retired, owed: (await session.releaseAsset?.(retired.assetId, playback.assetGeneration))?.status === "asset-in-use" }
      } catch {
        return { retired, owed: true }
      }
    }))

    playback.retiredAssets = [...playback.retiredAssets, ...answers.filter((answer) => answer.owed).map((answer) => answer.retired)]
    // The leases go with the assets: nothing reads the old artifacts once the position is past the seam.
    const expiredStretch = playback.retiredStretch.filter((retired) => retired.seamFrame <= frame)
    playback.retiredStretch = playback.retiredStretch.filter((retired) => !expiredStretch.includes(retired))
    await releasePreparedStretchAssets(expiredStretch.flatMap((retired) => retired.assets))
  }

const teardownSession = () => {
    // The session's voices go with it; a note still waiting for its turn must not start on the next session.
    for (const note of playback.liveNotes.values()) note.cancelled = true
    playback.liveNotes.clear()
    playback.unsubscribeFault?.()
    playback.unsubscribeFault = undefined
    const session = playback.active
    const cleanup = clearActiveSessionState()
    session?.dispose()

    return cleanup
  }

const clearRecording = (session: PortableRecordingSession) => {
    if (playback.recording === session) playback.recording = undefined
    session.unsubscribeStatus()
    session.unsubscribeTrack()

    try { session.disconnectInput() } catch {}

    try { session.source.disconnect() } catch {}
  }

const failRecording = (session: PortableRecordingSession, error: Error) => {
    if (session.terminal) return
    session.terminal = true

    try {
      playback.active?.postRecordingControl({ version: portableWasmProtocolVersion, type: "recording-capture-cancel" })
    } catch {}

    void session.writer.abort().catch(() => undefined)
    session.writer.terminate()

    if (session.phase === "configuring" && session.configurationPending) session.configured.reject(error)
    else if (session.phase === "finalizing") session.finalized.reject(error)
    else if (session.phase === "cancelling") session.cancelled.reject(error)

    if (session.phase !== "configuring") session.onFailure?.(error)
    clearRecording(session)
  }

  const retireSession = () => {
    playback.lifecycleGeneration += 1
    playback.transportIntent += 1
    playback.pendingStart = undefined
    playback.pendingStartMode = undefined
    playback.refreshPromise = undefined
    playback.startupAbortController?.abort()
    playback.startupAbortController = undefined
    const recordingSession = playback.recording

    if (recordingSession) failRecording(recordingSession, new Error("Portable recording stopped with playback."))

    return teardownSession()
  }

  // Retires the session but keeps the prepared-Stretch store: the controller starts again after a rebuild, a stop or a locate.
  const dispose = () => { void retireSession() }

  // The controller's end of life: the store is disposed for good, so nothing may start on it afterwards.
  const destroy = () => {
    const sessionCleanup = retireSession()

    if (!playback.repositoryDisposed) {
      playback.repositoryDisposed = true
      void sessionCleanup
        .catch(() => undefined)
        .then(() => stretchRepository.dispose?.())
        .catch(() => undefined)
    }
  }

  return { releaseExpiredPreparations, teardownSession, compileSnapshot, reportFault, reportUnavailable, prepareStretch, failRecording, clearActiveSessionState, releasePreparedStretchAssets, releaseRuntime, disposeAdoptionCache, prepareCandidateStretch, clearRecording, dispose, destroy }
}

export type SessionLifecycle = ReturnType<typeof createSessionLifecycle>
