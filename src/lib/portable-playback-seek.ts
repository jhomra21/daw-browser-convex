import { LIVE_SCHEDULE_HORIZON_SEC } from "@daw-browser/audio-engine/audio-engine"
import { portableWasmPagedPageFrames } from "@daw-browser/audio-engine/portable-wasm-protocol"
import { effectiveLoopForStart } from "@daw-browser/audio-engine/loop-frame-schedule"
import { fitScheduleWindow, preparedSession, windowTooLarge } from "~/lib/portable-playback-assets"
import { preparePagedSources, withPreparations, ordinarySourcesOf, fitPagedWindow, replaceSourcesAtomically } from "~/lib/portable-paged-sources"
import { type PortableSeekResult, initialPositionSegments, type AdoptionLoop, maxAdoptionResubmits, portablePagedPreparationCapacity, type PortableControllerContext, safeProjectGeneration, retryWaitReports, arrangementFrame } from "~/lib/portable-playback-state"
import type { SessionLifecycle } from "~/lib/portable-playback-session"
import { isPlaybackCancellation, plainEngineFaultText } from "~/lib/engine-fault-text"

export const createPlaybackSeek = ({ input, stretchRepository, playback }: PortableControllerContext, lifecycle: SessionLifecycle) => {
  const { releaseExpiredPreparations, teardownSession } = lifecycle

// A locate in place, in native's order: stop at the new position and epoch (the core clears its sources there), free the
  // old pages and prepare the target's, install the schedule and its sources, then run. It compiles the snapshot the
  // session holds, not the project: an edit that landed meanwhile is adopted by the follow after the locate.
  // `resume` is a start on the paused session: it locates, then runs the transport at the target.
  const seekAttempt = async (sec: number, loop: AdoptionLoop, intent: number, resubmits: number, resume: boolean): Promise<PortableSeekResult> => {
    while (playback.refreshPromise) await playback.refreshPromise
    await playback.adoptionTail
    const session = playback.active
    const audioContext = input.getAudioContext()
    const snapshot = playback.activeSnapshot
    const revision = playback.activeRevision

    if (!session || !audioContext || !snapshot || revision === undefined
      || playback.activeProjectGeneration !== (input.getProjectGeneration?.() ?? 0)) return "rebuild"
    const generation = playback.lifecycleGeneration
    const superseded = () => playback.active !== session || generation !== playback.lifecycleGeneration
    const sampleRate = audioContext.sampleRate
    const frame = Math.round(sec * sampleRate)
    const nextEpoch = playback.epoch + 1
    const running = playback.playing
    const target = effectiveLoopForStart({ ...snapshot.transport, ...loop, playheadSec: sec }, frame, sampleRate)
    const horizonSec = Math.max(input.scheduleHorizonSec ?? LIVE_SCHEDULE_HORIZON_SEC, portableWasmPagedPageFrames / sampleRate)

    const compileAt = (windowSec: number) => preparedSession({ ...snapshot, transport: target }, sampleRate, nextEpoch, safeProjectGeneration(playback.activeProjectGeneration ?? 0),
      windowSec, 1, playback.activePreparedStretchAssets, undefined, playback.activeOrdinaryDescriptors)

    const compile = (windowSec: number) => {
      const candidate = compileAt(windowSec)

      if (windowTooLarge(candidate)) return "too-large"

      return candidate.supported && candidate.graph.revision === revision ? candidate : undefined
    }

    const fitted = fitScheduleWindow(horizonSec, compileAt)

    const first = compile(fitted.horizonSec)

    if (!first || first === "too-large") {
      console.warn("[portable-playback] seek refused: the active snapshot does not compile at the target")

      return "rebuild"
    }

    let paged: Awaited<ReturnType<typeof preparePagedSources>> | undefined

    try {
      await session.setTransport(nextEpoch, false, frame)

      if (superseded()) return "unavailable"
      playback.epoch = nextEpoch
      playback.positionFrame = frame
      playback.positionSequence = 0
      playback.positionSegments = initialPositionSegments(target, sampleRate)
      // The core cleared its sources at the epoch change, so every preparation has ended.
      await releaseExpiredPreparations(session, Number.POSITIVE_INFINITY)
      const held = playback.activePreparations

      const fit = await fitPagedWindow({
        horizonSec: fitted.horizonSec,
        pageSec: portableWasmPagedPageFrames / sampleRate,
        compile,
        prepare: (sources) => preparePagedSources({
          session,
          sources,
          preparedStretchAssets: playback.activePreparedStretchAssets,
          ordinaryDescriptors: playback.activeOrdinaryDescriptors,
          repository: stretchRepository,
          generation: playback.assetGeneration,
          preparationCapacity: session.pagedCapabilities?.preparationCount ?? portablePagedPreparationCapacity,
          baselinePreparationCount: held.length,
          pinnedPageKeys: new Set(held.flatMap((preparation) => preparation.pageKeys)),
        }),
      })

      if (fit === "refused" || fit === "no-fit" || fit === "no-extension") throw new Error("Portable playback could not fit the window at the seek target.")
      paged = fit.paged
      await session.installSchedule(fit.candidate.schedule)
      const ordinary = ordinarySourcesOf(fit.sources, playback.activePreparedStretchAssets, playback.activeOrdinaryDescriptors)
      await replaceSourcesAtomically({ session, revision, epoch: nextEpoch, ordinary, prepared: fit.paged.events })

      if (superseded()) return "unavailable"
      playback.activeFrameSchedule = fit.candidate.schedule
      playback.activeScheduleRange = fit.candidate.scheduleRange
      playback.activeOrdinarySources = ordinary
      playback.activePreparations = [...held, ...fit.paged.preparations]
      playback.activePreparedSources = withPreparations(fit.paged.events, fit.paged.preparations)
      playback.activeSourceSequence = fit.sources.at(-1)?.sequence ?? 0
      playback.activeTransport = { ...target, state: running || resume ? "playing" : "paused" }
      playback.activeSnapshot = { ...snapshot, transport: { ...snapshot.transport, loopEnabled: target.loopEnabled, loopStartSec: target.loopStartSec, loopEndSec: target.loopEndSec } }

      // A newer locate or a pause leaves the session stopped at the schedule this one installed.
      if ((running || resume) && intent === playback.transportIntent) {
        await session.setTransport(nextEpoch, true, frame)
        session.markActive()
        playback.playing = true
      }

      return "started"
    } catch (cause) {
      if (superseded()) return "unavailable"
      // A rejected first stop changed nothing: the old position keeps playing on its old schedule and the retry targets
      // the locate. Once the transport stands at the new epoch, the old schedule belongs to the old epoch and what was
      // installed may be partial: nothing may refresh, adopt or resume on it until a locate completes.
      const stopped = playback.epoch === nextEpoch

      if (stopped) {
        playback.activeScheduleRange = undefined
        playback.activeFrameSchedule = undefined
      }

      if (paged) {
        playback.activePreparations = [...new Set([...playback.activePreparations, ...paged.preparations])]
        await releaseExpiredPreparations(session, Number.POSITIVE_INFINITY)
      }

      // A seek a newer one replaced is the user's own action: the newer locate decides where the transport stands.
      if (isPlaybackCancellation(cause)) return "unavailable"
      const failure = cause instanceof Error ? cause : new Error("Portable playback could not seek.")

      // Rendered-frame reports are the retry clock, so a running transport keeps running while it waits: after the stop,
      // it plays whatever of the target's content was installed.
      const waiting = running && resubmits < maxAdoptionResubmits
        && (!stopped || await session.setTransport(playback.epoch, true, frame).then(() => true, () => false))

      if (waiting) {
        session.markActive()
        console.warn(`[portable-playback] seek failed; resubmit ${resubmits + 1} of ${maxAdoptionResubmits} at a later block boundary`)
        playback.retries.set("seek", {
          resubmits,
          wait: retryWaitReports(resubmits),
          run: (done) => intent === playback.transportIntent && generation === playback.lifecycleGeneration
            ? queueSeek(stopped ? arrangementFrame(playback) / sampleRate : sec, loop, intent, done + 1, false).then((result) => {
              if (result === "started") input.onAdoptionResubmitted?.(result)
            })
            : Promise.resolve(),
        })

        return "unavailable"
      }

      console.error(`[portable-playback] defect: seek failed${running ? ` after ${resubmits} resubmits` : ""}: ${failure.message}`)
      input.reportFault?.(plainEngineFaultText(failure))
      void teardownSession()

      return "unavailable"
    }
  }

const queueSeek = (sec: number, loop: AdoptionLoop, intent: number, resubmits: number, resume: boolean): Promise<PortableSeekResult> => {
    playback.pendingSeeks += 1

    const run = playback.seekTail
      .then((): Promise<PortableSeekResult> | PortableSeekResult =>
        intent === playback.transportIntent ? seekAttempt(sec, loop, intent, resubmits, resume) : playback.active ? "started" : "unavailable")
      .finally(() => { playback.pendingSeeks -= 1 })

    playback.seekTail = run.catch(() => undefined)

    return run
  }

const seek = async (sec: number, loop: AdoptionLoop, resume = false): Promise<PortableSeekResult> => {
    if (playback.recording) throw new Error("Portable recording must stop before playback can seek.")
    playback.retries.delete("seek")

    return queueSeek(sec, loop, ++playback.transportIntent, 0, resume)
  }

  return { seek }
}

export type PlaybackSeek = ReturnType<typeof createPlaybackSeek>
