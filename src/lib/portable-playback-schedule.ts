import { LIVE_SCHEDULE_HORIZON_SEC } from "@daw-browser/audio-engine/audio-engine"
import type { AudioCoreGraphSnapshot } from "@daw-browser/audio-core-contract"
import type { PreparedPortableSession } from "@daw-browser/audio-engine/portable-session-compiler"
import { portableWasmMaxPendingEvents, portableWasmPagedPageFrames } from "@daw-browser/audio-engine/portable-wasm-protocol"
import { effectiveLoopForStart, loopFramesForTransport, shiftLoopByFrames } from "@daw-browser/audio-engine/loop-frame-schedule"
import type { LivePlaybackTransport } from "~/lib/live-playback-snapshot"
import { instrumentLiveParameters } from "@daw-browser/audio-engine/instrument-live-state"
import {
  fitScheduleWindow,
  maxScheduleEvents,
  scheduleEventsTooLarge,
  windowTooLarge,
  minScheduleWindowSec,
  resolveOrdinaryDescriptors,
  preparedSession,
} from "~/lib/portable-playback-assets"
import { unplayableOf } from "@daw-browser/audio-engine/portable-clip-projector"
import { withAcceptedLiveInstrumentValues, keepsInstrumentVoices, reconcileAtSeam } from "~/lib/portable-snapshot-reconcile"
import {
  registerGraphAsset,
  releasePreparations,
  preparePagedSources,
  withPreparations,
  ordinarySourcesOf,
  fitPagedWindow,
  replaceSourcesAtomically,
} from "~/lib/portable-paged-sources"
import { type PortableStartResult, type PortableAdoptionResult, type PortableAdoptionAttemptResult, positionSegmentIndex, arrangementFrameAt, type AdoptionLoop, maxAdoptionResubmits, portablePagedPreparationCapacity, type AdoptionCache, type PortableControllerContext, safeProjectGeneration, retryWaitReports, arrangementFrame } from "~/lib/portable-playback-state"
import type { SessionLifecycle } from "~/lib/portable-playback-session"
import { editNotAppliedText, isPlaybackCancellation, plainEngineFaultText } from "~/lib/engine-fault-text"

// The worklet rendered past the end of the window a refresh extends: the extension would have missed its first events.
class LateRefreshError extends Error {}

// A late refresh runs again from where the playhead is. The second one starts past the old window's end, which is not late, so
// the count only guards the day that stops being true.
const maxLateRefreshRetries = 2

const scheduleLeadSec = (horizonSec: number) => Math.min(5, Math.max(0.05, horizonSec * 0.25))

// Rendered frames between the last position report and the seam an adoption publishes at. The playing position is up to a
// report interval past the last report (the worklet reports every sampleRate / 20 rendered frames); on top of that the seam
// covers the slowest recent round trip from choosing a seam to the publish reaching the worklet, and two render quanta for
// the message itself. A seam that is still too near answers late, and the resubmit chooses a later one.
const maxAdoptionSeamLeadSec = 0.25

const renderQuantumFrames = 128

const recentSeamRoundTripCount = 32

// What a session's first adoption assumes, as the native bound lead does (25 ms).
const coldSeamRoundTripMs = 25

const adoptionSeamLeadFrames = (sampleRate: number, roundTripsMs: readonly number[]) => {
  const slowest = [...roundTripsMs].sort((a, b) => a - b)[Math.ceil(0.99 * roundTripsMs.length) - 1] ?? coldSeamRoundTripMs

  return Math.min(
    Math.round(maxAdoptionSeamLeadSec * sampleRate),
    Math.floor(sampleRate / 20) + Math.ceil(slowest * sampleRate / 1000) + 2 * renderQuantumFrames,
  )
}

export const createPlaybackSchedule = ({ input, stretchRepository, playback }: PortableControllerContext, lifecycle: SessionLifecycle) => {
  const { releaseExpiredPreparations, compileSnapshot, teardownSession, disposeAdoptionCache, prepareCandidateStretch, releasePreparedStretchAssets } = lifecycle

const refresh = (lateRetriesLeft: number): Promise<PortableStartResult> => {
    // An adoption in flight owns the session's revision and schedule; the next tick refreshes after it.
    if (!playback.playing || !playback.active || playback.refreshPromise || playback.adopting || playback.pendingSeeks > 0) return playback.refreshPromise ?? Promise.resolve<PortableStartResult>("started")

    if (playback.refreshFaultedIntent === playback.transportIntent) return Promise.resolve("started")
    const context = input.getAudioContext()

    if (!context) return Promise.resolve("started")
    const horizonSec = input.scheduleHorizonSec ?? LIVE_SCHEDULE_HORIZON_SEC
    const leadSec = scheduleLeadSec(horizonSec)
    const currentFrame = playback.positionFrame
    const range = playback.activeScheduleRange

    // A window that dense notes or a ramp cut short is refilled once half of it has played.
    if (!range || range.endFrame - currentFrame > Math.min(Math.round(leadSec * context.sampleRate), Math.floor((range.endFrame - range.startFrame) / 2))) {
      return Promise.resolve("started")
    }

    const previousSession = playback.active
    const generation = playback.lifecycleGeneration
    const projectGeneration = input.getProjectGeneration?.() ?? 0
    const intent = playback.transportIntent
    const refreshAbortController = new AbortController()
    playback.startupAbortController = refreshAbortController
    const owned = () => generation === playback.lifecycleGeneration && projectGeneration === (input.getProjectGeneration?.() ?? 0) && playback.active === previousSession
    // A Pause or a newer Play since the refresh began made it a refresh of a transport that no longer exists.
    const current = () => owned() && intent === playback.transportIntent && playback.playing

    // The host's Pause settles a take and keeps the position the audio stopped at. It runs on its own: a seek queued behind
    // this refresh would make a Pause awaited here wait on the refresh that waits on it.
    // oxlint-disable-next-line anti-slop/no-unknown-parameters -- a caught value is unknown by construction; this is where it is read
    const fault = (error: unknown): Promise<void> => {
      if (!current() || isPlaybackCancellation(error, refreshAbortController.signal)) return Promise.resolve()
      playback.refreshFaultedIntent = intent
      console.error("[portable-playback] schedule refresh failed", error)
      const message = plainEngineFaultText(error)

      if (!input.onRefreshFault) {
        input.reportFault?.(message)

        return Promise.resolve()
      }

      return input.onRefreshFault(message).catch(() => undefined)
    }

    const arrangementNow = arrangementFrame(playback)

    const transport: LivePlaybackTransport = {
      ...(playback.activeTransport ?? {
        state: "playing",
        loopEnabled: false,
        loopStartSec: 0,
        loopEndSec: 0,
      }),
      state: "playing",
      playheadSec: arrangementNow / context.sampleRate,
    }

    // The window plays the arrangement from here at the raw frame the session stands on, with the loop shifted by how far
    // raw runs ahead of the arrangement, as an adoption's schedule does.
    const runLoop = effectiveLoopForStart(transport, arrangementNow, context.sampleRate)
    const windowTransport: LivePlaybackTransport = { ...transport, ...shiftLoopByFrames(runLoop, currentFrame - arrangementNow, context.sampleRate) }

    const request: Promise<PortableStartResult | "late"> = (async (): Promise<PortableStartResult | "late"> => {
      const nextEpoch = playback.epoch
      await releaseExpiredPreparations(previousSession, currentFrame)
      playback.activeOrdinarySources = playback.activeOrdinarySources.filter((source) => source.stopFrame > currentFrame)
      playback.activePreparedSources = playback.activePreparedSources.filter((source) => !source.preparation.released)
      const baselineOrdinarySources = playback.activeOrdinarySources
      const baselinePreparedSources = playback.activePreparedSources
      const baselineSchedule = playback.activeFrameSchedule
      const baselineScheduleRange = playback.activeScheduleRange
      const baselinePreparations = playback.activePreparations
      const baselineEndFrame = playback.activeScheduleRange?.endFrame ?? currentFrame
      const compilation = await compileSnapshot(transport)

      if (
        !current()
        || !compilation.supported
        || compilation.snapshot.revision !== playback.activeRevision
      ) return "unavailable"
      const extensionStartFrame = baselineEndFrame
      const pageSec = portableWasmPagedPageFrames / context.sampleRate
      const requestedExtensionSec = horizonSec + (extensionStartFrame - currentFrame) / context.sampleRate
      // An adoption shortens the window its schedule covers, not the sources the session holds: those reach past
      // `extensionStartFrame`, and the compile from there lists them again.
      const held = new Set([...baselineOrdinarySources, ...baselinePreparedSources].map((source) => `${source.sourceNodeId}:${source.startFrame}`))

      const restoreBaseline = async () => {
        if (!baselineSchedule) throw new Error("Portable scheduler cannot roll back a failed refresh.")
        await replaceSourcesAtomically({
          session: previousSession,
          revision: baselineSchedule.revision,
          epoch: nextEpoch,
          ordinary: baselineOrdinarySources,
          prepared: baselinePreparedSources,
        })
        await previousSession.installSchedule(baselineSchedule)
      }

      let prepared: Extract<PreparedPortableSession, { supported: true }> | undefined
      let paged: Awaited<ReturnType<typeof preparePagedSources>> | undefined
      let extensionSources: Extract<PreparedPortableSession, { supported: true }>["sources"] = []

      try {
        const compileWindow = (candidateHorizonSec: number) => preparedSession(
          { ...compilation.snapshot, transport: windowTransport },
          context.sampleRate,
          nextEpoch,
          safeProjectGeneration(projectGeneration),
          candidateHorizonSec,
          playback.activeSourceSequence + 1,
          playback.activePreparedStretchAssets,
          undefined,
          playback.activeOrdinaryDescriptors,
          currentFrame,
          // A clip or loop slice the old window cut goes on past its end: the rest is listed from there.
          { emitFromFrame: extensionStartFrame },
        )

        const fitted = fitScheduleWindow(requestedExtensionSec, compileWindow, scheduleEventsTooLarge)

        const fit = await fitPagedWindow({
          horizonSec: fitted.horizonSec,
          pageSec,
          maxSources: portableWasmMaxPendingEvents - baselineOrdinarySources.length - baselinePreparedSources.length,
          minEndFrame: extensionStartFrame,
          isNew: (source) => source.startFrame >= extensionStartFrame && !held.has(`${source.sourceNodeId}:${source.startFrame}`),
          compile: (candidateHorizonSec) => {
            const candidate = compileWindow(candidateHorizonSec)

            // A shorter window holds fewer sources and events: the worklet takes at most that many of each.
            if (windowTooLarge(candidate)) return "too-large"

            return candidate.supported
              && candidate.graph.revision === playback.activeRevision
              && !candidate.graph.assets.some((asset) => !playback.activeGraph?.assets.some((current) => current.assetId === asset.assetId))
              ? candidate : undefined
          },
          prepare: (sources) => preparePagedSources({
            session: previousSession,
            sources,
            preparedStretchAssets: playback.activePreparedStretchAssets,
            ordinaryDescriptors: playback.activeOrdinaryDescriptors,
            repository: stretchRepository,
            generation: playback.assetGeneration,
            preparationCapacity: previousSession.pagedCapabilities?.preparationCount ?? portablePagedPreparationCapacity,
            baselinePreparationCount: baselinePreparations.length,
            signal: refreshAbortController.signal,
            pinnedPageKeys: new Set(baselinePreparations.flatMap((preparation) => preparation.pageKeys)),
          }),
        })

        if (fit === "refused") return "unavailable"

        // Nothing was installed: the next tick tries again, with the pages released since, until the old window is within
        // the rollover margin and an extension could no longer land before it ends.
        if (fit === "no-extension" && baselineEndFrame - currentFrame > adoptionSeamLeadFrames(context.sampleRate, playback.seamRoundTripsMs)) return "started"

        if (fit === "no-fit" || fit === "no-extension") throw new Error("Portable schedule refresh could not fit the pinned page horizon.")
        prepared = fit.candidate
        paged = fit.paged
        extensionSources = fit.sources
        const ordinarySources = ordinarySourcesOf(extensionSources, playback.activePreparedStretchAssets, playback.activeOrdinaryDescriptors)
        await replaceSourcesAtomically({
          session: previousSession,
          revision: prepared.graph.revision,
          epoch: nextEpoch,
          ordinary: [...baselineOrdinarySources, ...ordinarySources],
          prepared: [...baselinePreparedSources.map((source) => ({
            ...source,
            preparationId: source.preparation.id,
          })), ...paged.events],
        })

        // The worklet rendered past the old end while the refresh worked: the extension would miss its first events. A refresh
        // that starts already past it is a late tick (a throttled tab), and refreshing from the current position recovers it.
        if (currentFrame <= baselineEndFrame && playback.positionFrame > baselineEndFrame) throw new LateRefreshError()
        await previousSession.installSchedule(prepared.schedule)

        if (!current()) throw new Error("Portable schedule refresh was cancelled.")
        playback.activeScheduleRange = prepared.scheduleRange
        playback.activeFrameSchedule = prepared.schedule
        playback.activePreparations = [...baselinePreparations, ...paged.preparations]
        playback.activeOrdinarySources = [...baselineOrdinarySources, ...ordinarySources]
        playback.activePreparedSources = [...baselinePreparedSources, ...withPreparations(paged.events, paged.preparations)]
        playback.activeSourceSequence = extensionSources.length === 0
          ? playback.activeSourceSequence
          : extensionSources[extensionSources.length - 1]?.sequence ?? playback.activeSourceSequence
        playback.activeTransport = { ...transport }

        return "started"
      } catch (error) {
        // A session another transport or lifecycle owns holds its own schedule.
        if (!owned()) return "unavailable"

        try {
          await restoreBaseline()
          playback.activePreparations = baselinePreparations
          playback.activeOrdinarySources = baselineOrdinarySources
          playback.activePreparedSources = baselinePreparedSources
          playback.activeScheduleRange = baselineScheduleRange
          playback.activeFrameSchedule = baselineSchedule
        } catch (rollbackError) {
          if (!owned()) return "unavailable"
          // The fault's Pause settles a take on this session before the session goes.
          void fault(rollbackError)
            .then(() => owned() ? teardownSession() : undefined)

          return "unavailable"
        }

        if (paged) {
          await Promise.all(paged.preparations.map(async (preparation) => {
            if (!preparation.released) {
              const result = await previousSession.releaseAssetPreparation?.(preparation.id, playback.assetGeneration)

              if (result === "released") preparation.released = true
            }
          }))
        }

        if (error instanceof LateRefreshError && lateRetriesLeft > 0) return "late"
        void fault(error)

        return "unavailable"
      }
    })().catch((cause: unknown): PortableStartResult => {
      void fault(cause)

      return "unavailable"
    }).finally(() => {
      if (playback.startupAbortController === refreshAbortController) {
        playback.startupAbortController = undefined
      }
    })

    const settled: Promise<PortableStartResult> = request.then((result) => {
      if (result !== "late") return result
      playback.refreshPromise = undefined

      return refresh(lateRetriesLeft - 1)
    })

    playback.refreshPromise = settled
    void settled.finally(() => {
      if (playback.refreshPromise === settled) playback.refreshPromise = undefined
    })

    return settled
  }

const refreshSchedule = () => refresh(maxLateRefreshRetries)

// Native adoption on the portable session: compile the newest desired state from a seam a quarter second ahead of the
  // rendered position, reconcile the notes sounding at the seam against the schedule they started in, then prepare,
  // install and publish at exactly that frame on the same core. A refused or late publication is retryable; content the
  // session cannot carry is unsupported. A paused session adopts the same way at the frame it stands on.
  const adoptLive = async (loop: AdoptionLoop): Promise<PortableAdoptionAttemptResult> => {
    // A locate rebuilds the schedule the adoption would reconcile against; the follow adopts again after it.
    if (playback.pendingSeeks > 0) return "unavailable"

    while (playback.refreshPromise) await playback.refreshPromise
    const session = playback.active
    const audioContext = input.getAudioContext()
    const previous = playback.activeSnapshot
    const schedule = playback.activeFrameSchedule
    const range = playback.activeScheduleRange
    const transport = playback.activeTransport
    const revision = playback.activeRevision
    const fingerprint = input.fingerprintSnapshot

    if (!session || !audioContext || !previous || !schedule || !range || !transport || revision === undefined) return "unavailable"

    if (!fingerprint) {
      console.error("[portable-playback] defect: the controller has no fingerprintSnapshot, so no edit can be adopted")

      return "unavailable"
    }

    const generation = playback.lifecycleGeneration
    const intent = playback.transportIntent
    const wasPlaying = playback.playing
    const current = () => playback.active === session && playback.playing === wasPlaying && generation === playback.lifecycleGeneration && intent === playback.transportIntent

    // A compile that throws has changed nothing, and an edit that cannot be installed leaves the old graph playing for
    // the next adoption to retry; a rebuild would end the take and gap the audio for an edit the user expects to hear
    // without either.
    const failed = (result: "failed" | "unsupported" = "failed"): PortableAdoptionAttemptResult =>
      current() ? result : "unavailable"

    const sampleRate = audioContext.sampleRate
    const projectGeneration = safeProjectGeneration(playback.activeProjectGeneration ?? 0)
    const publishing = Promise.withResolvers<PortableAdoptionAttemptResult>()
    let attempt: AdoptionCache | undefined
    let committed = false
    playback.adopting = true

    try {
      // A run keeps its loop off while the playhead is at or past the loop's end, as a start would. A take keeps the loop
      // it runs with: its refresh reads raw frames as arrangement frames and stops at a loop, so the follow adopts the
      // loop edit once the take has ended.
      const arrangementNow = arrangementFrame(playback)

      const compilation = await compileSnapshot({
        ...transport, ...effectiveLoopForStart(playback.recording ? previous.transport : loop, arrangementNow, sampleRate), state: wasPlaying ? "playing" : "paused", playheadSec: arrangementNow / sampleRate,
      }, { liveAdoption: true })

      if (!current()) return "unavailable"

      if (!compilation.supported) return failed("unsupported")
      const next = compilation.snapshot
      const desired = fingerprint(next)

      if (playback.adoptionCache && playback.adoptionCache.fingerprint !== desired) await disposeAdoptionCache(session)

      if (desired === fingerprint(previous)) return "unchanged"
      // This attempt owns what the failed one kept; a failed attempt hands it on again.
      const owned: AdoptionCache = { fingerprint: desired, preparations: playback.adoptionCache?.preparations ?? [], assets: playback.adoptionCache?.assets ?? [], stretch: playback.adoptionCache?.stretch, stretchUnplayable: playback.adoptionCache?.stretchUnplayable ?? [] }
      playback.adoptionCache = undefined
      attempt = owned
      // The candidate's Stretch artifacts are prepared at its tempo and placement, as native prepares them. The
      // seam is chosen after this, so a slow preparation spends none of its lead.

      if (!owned.stretch) {
        const stretch = await prepareCandidateStretch(next, projectGeneration)
        owned.stretch = stretch?.assets
        owned.stretchUnplayable = stretch?.unplayable ?? []
      }

      if (!owned.stretch || !current()) return "unavailable"

      // The candidate's assets: the Stretch artifacts it prepared, and the session's own with what the edit added.
      const resolved = await resolveOrdinaryDescriptors(next, input.resolveSource, undefined, playback.activeOrdinaryDescriptors)
      const resources = { preparedStretchAssets: owned.stretch, ordinaryDescriptors: resolved.descriptors }

      if (!current()) return "unavailable"
      input.reportUnplayable?.(unplayableOf(next.unplayable, owned.stretchUnplayable, resolved.unplayable))
      // From here live sends wait for the publish and so reach the revision that carries them; sends already in
      // flight settle first, so the candidate holds every live value the session accepted while the compile ran.
      playback.adoptionPublish = publishing.promise
      await Promise.all(playback.liveInstrumentSends)

      if (!current()) return "unavailable"
      const folded = withAcceptedLiveInstrumentValues(next, previous, playback.activeSnapshot ?? previous)

      // The schedule plays the arrangement from `arrangementAt` at raw frame `rawFrame`, with the loop as given.
      const compileFrom = (rawFrame: number, arrangementAt: number, scheduleLoop: AdoptionLoop, horizonFrames: number, graphOnly = false) => preparedSession(
        { ...folded, revision: revision + 1, transport: { ...folded.transport, ...scheduleLoop, playheadSec: arrangementAt / sampleRate } },
        sampleRate, playback.epoch, projectGeneration, horizonFrames / sampleRate, 1, resources.preparedStretchAssets, undefined, resources.ordinaryDescriptors, rawFrame, { graphOnly })

      // The graph does not depend on the origin, so it is prepared first and the seam is chosen after that round trip. No source
      // window is compiled for it: the seam decides which sources play.
      const provisional = compileFrom(playback.positionFrame, arrangementNow, folded.transport, range.endFrame - playback.positionFrame, true)

      if (!provisional.supported) return failed("unsupported")
      await session.prepareGraph(provisional.graph)

      if (!current()) return "unavailable"
      // The worklet resolves instrument zones and sources by asset id when it publishes, so what the edit added is
      // registered before the seam is chosen: registering takes time the seam's lead must not lose. The old assets stay
      // registered while the old sources play, and are released after the seam (retiredAssets).
      const registered = new Set([...(playback.activeGraph?.assets ?? []).map((asset) => asset.assetId), ...owned.assets])

      for (const asset of provisional.graph.assets) {
        if (registered.has(asset.assetId)) continue
        await registerGraphAsset(session, asset, next, resources.preparedStretchAssets, resources.ordinaryDescriptors, playback.assetGeneration)
        owned.assets = [...owned.assets, asset.assetId]

        if (!current()) return "unavailable"
      }

      const leadFrames = Math.round(scheduleLeadSec(input.scheduleHorizonSec ?? LIVE_SCHEDULE_HORIZON_SEC) * sampleRate)
      const minWindowFrames = Math.round(minScheduleWindowSec * sampleRate)
      // A stopped transport has no publish race: the seam is where it stands and the publish below is immediate.
      const seamLeadFrames = adoptionSeamLeadFrames(sampleRate, playback.seamRoundTripsMs)
      const seamChosenAt = performance.now()
      const seamFrame = wasPlaying ? playback.positionFrame + seamLeadFrames : playback.positionFrame

      const recordSeamRoundTrip = () => {
        playback.seamRoundTripsMs = [...playback.seamRoundTripsMs, performance.now() - seamChosenAt].slice(-recentSeamRoundTripCount)
      }

      if (wasPlaying) console.debug(`[portable-playback] adoption seam ${seamLeadFrames} frames ahead of the last report (clamp ${Math.round(maxAdoptionSeamLeadSec * sampleRate)})`)

      const keepsVoices = (trackId: string) =>
        keepsInstrumentVoices(previous.mixer.fx.trackFx?.[trackId]?.instrument, folded.mixer.fx.trackFx?.[trackId]?.instrument)

      const knobsOf = (graph: AudioCoreGraphSnapshot, trackId: string) => {
        const instrument = graph.nodes.find((node) => node.id === trackId)?.instrument

        return instrument ? instrumentLiveParameters(instrument) : []
      }

      const candidateTrackIds = new Set(folded.tracks.map((track) => track.id))
      const hasTrack = (trackId: string) => candidateTrackIds.has(trackId)
      // Raw frames run on through a loop, so the seam's arrangement position is rarely its raw frame. The schedule is
      // compiled in raw frames: its loop is shifted by the difference, and the loop is off for the run when the
      // arrangement position at the seam is at or past the loop's end.
      const seamArrangement = arrangementFrameAt(playback.positionSegments, seamFrame)
      const deltaFrames = seamFrame - seamArrangement
      const runLoop = effectiveLoopForStart(folded.transport, seamArrangement, sampleRate)
      const scheduleLoop: AdoptionLoop = shiftLoopByFrames(runLoop, deltaFrames, sampleRate)

      // The recording refresh reads raw frames as arrangement frames.
      if (playback.recording && deltaFrames !== 0) return failed()
      // The window shrinks until the schedule fits what the worklet installs and its paged sources fit the pages and
      // preparations the session holds beside the active ones; the next refresh extends it. It starts at the old end, or
      // at a full horizon when the seam is within the lead of it: that is where an edit the refresh refused lands, and
      // no refresh can extend the schedule until this adoption has carried the edit. A graph that depends on the origin
      // leaves nothing to publish.
      const reusable = owned.preparations
      const oldWindowFrames = range.endFrame - seamFrame
      const startWindowFrames = oldWindowFrames > leadFrames ? oldWindowFrames : Math.round((input.scheduleHorizonSec ?? LIVE_SCHEDULE_HORIZON_SEC) * sampleRate)
      let unsupported = false

      const fitted = await (async () => {
        for (let horizonFrames = startWindowFrames; horizonFrames > minWindowFrames; horizonFrames = Math.floor(horizonFrames / 2)) {
          const compiled = compileFrom(seamFrame, seamArrangement, scheduleLoop, horizonFrames)

          if (!compiled.supported) {
            unsupported = true

            return undefined
          }

          if (JSON.stringify(compiled.graph) !== JSON.stringify(provisional.graph)) return undefined
          const reconciled = reconcileAtSeam({ previous: schedule, next: compiled.schedule, seamFrame, keepsVoices, hasTrack, knobs: (trackId) => knobsOf(compiled.graph, trackId) })

          if (reconciled.events.length > maxScheduleEvents) continue

          try {
            const paged = await preparePagedSources({
              session,
              sources: compiled.sources,
              ...resources,
              repository: stretchRepository,
              generation: playback.assetGeneration,
              preparationCapacity: session.pagedCapabilities?.preparationCount ?? portablePagedPreparationCapacity,
              baselinePreparationCount: playback.activePreparations.length,
              pinnedPageKeys: new Set(playback.activePreparations.flatMap((preparation) => preparation.pageKeys)),
              reusable,
            })

            return { candidate: compiled, adopted: reconciled, paged }
          } catch (error) {
            if (!(error instanceof Error) || !error.message.includes("requires ")) throw error
          }
        }

        return undefined
      })()

      if (!fitted) return failed(unsupported ? "unsupported" : "failed")
      const { candidate, adopted, paged } = fitted
      // The commit keeps these preparations; a failed attempt leaves them to the resubmit.
      owned.preparations = paged.preparations
      const reusedIds = new Set(paged.preparations.map((preparation) => preparation.id))
      await releasePreparations(session, reusable.filter((preparation) => !reusedIds.has(preparation.id)), playback.assetGeneration)
      await session.installSchedule(adopted)

      if (!current()) return "unavailable"
      // Once posted, the publish decides which revision the worklet plays, whatever the transport did meanwhile.
      const graph = playback.activeGraph
      playback.activeRevision = candidate.graph.revision
      playback.activeGraph = candidate.graph
      const ordinary = ordinarySourcesOf(candidate.sources, resources.preparedStretchAssets, resources.ordinaryDescriptors)
      // The sources travel with the publish: the worklet swaps them in with the graph, so no block plays one without the other.
      const sources = { epoch: playback.epoch, ordinary, prepared: paged.events }
      recordSeamRoundTrip()

      const published = session.publishGraph(candidate.graph.revision, wasPlaying ? { requireContinuity: true, publicationFrame: seamFrame, sources } : { requireContinuity: true, sources }).then((): PortableAdoptionAttemptResult => {
        if (playback.active !== session) return "unavailable"

        // Tempo-synced effects follow the project tempo the transport carries, as native restates it with an adopted tempo edit.
        if (folded.bpm !== playback.activeSnapshot?.bpm) session.setTempo?.(folded.bpm)

        // The compiled schedule, not the installed one: it still holds the note-on of a voice that continues from before
        // the seam, which the next reconcile needs to know that voice sounds.
        playback.activeFrameSchedule = candidate.schedule
        playback.activeScheduleRange = candidate.scheduleRange
        playback.activeSnapshot = {
          ...folded,
          revision: candidate.graph.revision,
          transport: { ...folded.transport, loopEnabled: runLoop.loopEnabled },
        }
        playback.activeTransport = { ...transport, loopEnabled: runLoop.loopEnabled, loopStartSec: runLoop.loopStartSec, loopEndSec: runLoop.loopEndSec }
        playback.positionSegments = [
          ...playback.positionSegments.slice(positionSegmentIndex(playback.positionSegments, playback.positionFrame)),
          { fromFrame: seamFrame, loop: loopFramesForTransport(scheduleLoop, sampleRate), deltaFrames },
        ]
        // The old sources stop at the seam, so their preparations end there; the position reports release them once the
        // position reaches it, and a paused session is at it already.
        playback.activePreparations = [
          ...playback.activePreparations.map((preparation) => ({ ...preparation, stopFrame: Math.min(preparation.stopFrame, seamFrame) })),
          ...paged.preparations,
        ]
        const candidateAssets = new Set(candidate.graph.assets.map((asset) => asset.assetId))
        playback.retiredAssets = [
          ...playback.retiredAssets,
          ...(graph?.assets ?? []).filter((asset) => !candidateAssets.has(asset.assetId)).map((asset) => ({ assetId: asset.assetId, seamFrame })),
        ]
        playback.activeOrdinarySources = ordinary
        playback.activePreparedSources = withPreparations(paged.events, paged.preparations)
        playback.activeSourceSequence = candidate.sources.at(-1)?.sequence ?? 0
        playback.retiredStretch = [...playback.retiredStretch, { assets: playback.activePreparedStretchAssets, seamFrame }]
        playback.activePreparedStretchAssets = resources.preparedStretchAssets
        playback.activeOrdinaryDescriptors = resources.ordinaryDescriptors
        committed = true
        void releaseExpiredPreparations(session, playback.positionFrame).catch(() => undefined)

        return "adopted"
      }, (): PortableAdoptionAttemptResult => {
        // A refusal, or a publication that came too late, leaves the worklet on the revision it plays; so does the session.
        // A late answer arrives after the seam: the time it took is what the seam had to cover, so the resubmit's seam
        // is chosen with it.
        recordSeamRoundTrip()

        if (playback.active === session) {
          playback.activeRevision = revision
          playback.activeGraph = graph
        }

        return failed()
      })

      publishing.resolve(published)

      return await published
    } catch (error) {
      return isPlaybackCancellation(error) ? "unavailable" : failed()
    } finally {
      if (attempt && !committed) {
        if (playback.active === session) playback.adoptionCache = attempt
        else void releasePreparedStretchAssets(attempt.stretch ?? [])
      }

      playback.adopting = false
      publishing.resolve("unavailable")
      playback.adoptionPublish = undefined
    }
  }

// At most one adoption runs and one waits; the waiting one compiles when it starts, so it carries the newest edit.
  const adoptQueued = (loop: AdoptionLoop): Promise<PortableAdoptionAttemptResult> => {
    playback.latestLoop = loop

    if (playback.adoptionQueued) return playback.adoptionQueued

    const run = playback.adoptionTail.then(() => {
      playback.adoptionQueued = undefined

      return adoptLive(playback.latestLoop)
    })

    playback.adoptionQueued = run
    playback.adoptionTail = run.catch(() => undefined)

    return run
  }

const settleAdoption = (result: PortableAdoptionAttemptResult, resubmits: number) => {
    playback.retries.delete("adoption")

    if (result !== "failed") return

    if (resubmits >= maxAdoptionResubmits) {
      const message = `instrument adoption failed after ${maxAdoptionResubmits} resubmits; the edit applies on the next successful publication`
      console.error(`[portable-playback] defect: ${message}`)
      input.reportFault?.(editNotAppliedText)
      void disposeAdoptionCache(playback.active)

      return
    }

    console.warn(`[portable-playback] instrument adoption failed; resubmit ${resubmits + 1} of ${maxAdoptionResubmits} at a later block boundary`)
    playback.retries.set("adoption", { resubmits, wait: retryWaitReports(resubmits), run: resubmitAdoption })
  }

const adoptSchedule = async (loop: AdoptionLoop): Promise<PortableAdoptionResult> => {
    const result = await adoptQueued(loop)
    settleAdoption(result, 0)

    return result === "unsupported" ? "failed" : result
  }

const resubmitAdoption = async (resubmits: number) => {
    const result = await adoptQueued(playback.latestLoop)
    settleAdoption(result, resubmits + 1)

    if (result !== "failed" && result !== "unsupported") input.onAdoptionResubmitted?.(result)
  }

  return { refreshSchedule, adoptSchedule }
}
