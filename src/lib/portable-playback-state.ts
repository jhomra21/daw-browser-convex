import {
  portableWasmPagedPreparationCount,
  type PortableWasmCapability,
  type PortableWasmBackendSelection,
} from "@daw-browser/audio-engine/wasm-audio-worklet-backend"
import type { AudioCoreGraphSnapshot } from "@daw-browser/audio-core-contract"
import type { PreparedPortableSession, PortablePreparedQualification } from "@daw-browser/audio-engine/portable-session-compiler"
import type { UnplayableItem } from "@daw-browser/audio-engine/portable-clip-projector"
import type { PortableWasmStatusMessage } from "@daw-browser/audio-engine/portable-wasm-protocol"
import { arrangementFrameForLoop, loopFramesForTransport, type LoopFrames } from "@daw-browser/audio-engine/loop-frame-schedule"
import type {
  LivePlaybackCompileContext,
  LivePlaybackSnapshot,
  LivePlaybackSnapshotCompilation,
  LivePlaybackTransport,
} from "~/lib/live-playback-snapshot"
import type { createPortableRecordingWriter } from "~/lib/recording/portable-recording-writer"
import type { PreparedStretchArtifactRepository } from "@daw-browser/audio-engine/prepared-stretch-store"
import type { AudioPcmSourceResolver } from "~/lib/audio-pcm-source-resolver"
import type { PortablePreparedStretch, PortableOrdinaryDescriptor } from "~/lib/portable-playback-assets"
import type { PortableSession, PortablePagedPreparation, PortablePreparedSource } from "~/lib/portable-paged-sources"
import type { PlaybackDeviceTap } from "~/lib/portable-playback-device-tap"
import type { PlaybackMeters } from "~/lib/portable-playback-meters"

export type PortableStartResult = "started" | "unavailable"

// A locate the session cannot take without having failed (nothing was touched) is the caller's to rebuild.
export type PortableSeekResult = PortableStartResult | "rebuild"

export type PortableAdoptionResult = "adopted" | "unchanged" | "failed" | "unavailable"

// Content the session cannot carry at a seam fails without a resubmit; callers see it as "failed".
export type PortableAdoptionAttemptResult = PortableAdoptionResult | "unsupported"

export type PortableLiveNoteHandle = {
  backend: "portable"
  trackId: string
  pitch: number
  noteId: number
}

// A note that waits for its session is played late: `requestedAt` is when it was asked for, `startedAt` when its note-on went out
// in place of that time, and `playedSec` how long it was held before that, which its note-off keeps after the note-on.
export type PortableLiveNoteState = {
  cancelled: boolean
  released: boolean
  sent?: { session: PortableSession; epoch: number }
  requestedAt?: number
  startedAt?: number
  playedSec?: number
}

type PortableScheduleRange = Extract<PreparedPortableSession, { supported: true }>["scheduleRange"]

export type PortableSessionFault = {
  error?: Error
}

export type PortableRecordingDiagnostics = Extract<PortableWasmStatusMessage, { type: "recording-capture-diagnostics" }>

export type PortableRecordingSession = {
  numericSessionId: number
  source: MediaStreamAudioSourceNode
  disconnectInput: () => void
  unsubscribeStatus: () => void
  unsubscribeTrack: () => void
  writer: ReturnType<typeof createPortableRecordingWriter>
  configured: ReturnType<typeof deferred<number>>
  finalized: ReturnType<typeof deferred<void>>
  cancelled: ReturnType<typeof deferred<void>>
  diagnostics?: PortableRecordingDiagnostics
  onFailure?: (error: Error) => void
  phase: "configuring" | "recording" | "finalizing" | "cancelling"
  configurationPending: boolean
  terminal: boolean
}

export const deferred = <T>() => {
  let resolve = (_value: T) => {}
  let reject = (_error: Error) => {}

  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve
    reject = onReject
  })

  return { promise, resolve, reject }
}

// The transport counts raw frames straight on through a loop. A segment says how to read raw frames from `fromFrame` on
// as arrangement frames: the loop in raw frames, and how far raw runs ahead of the arrangement (an adopted loop edit
// moves the seam to an arrangement position that is not its raw frame).
type PositionSegment = { fromFrame: number; loop: LoopFrames | undefined; deltaFrames: number }

export const positionSegmentIndex = (segments: readonly PositionSegment[], frame: number) =>
  Math.max(0, segments.findLastIndex((segment) => segment.fromFrame <= frame))

export const arrangementFrameAt = (segments: readonly PositionSegment[], frame: number) => {
  const segment = segments[positionSegmentIndex(segments, frame)]

  return segment ? arrangementFrameForLoop(frame, segment.loop) - segment.deltaFrames : frame
}

export const initialPositionSegments = (transport: LivePlaybackTransport, sampleRateHz: number): PositionSegment[] =>
  [{ fromFrame: 0, loop: loopFramesForTransport(transport, sampleRateHz), deltaFrames: 0 }]

export type AdoptionLoop = Pick<LivePlaybackTransport, "loopEnabled" | "loopStartSec" | "loopEndSec">

export const maxAdoptionResubmits = 8

// The native portable core reserves this fixed preparation table. It is not
// part of the wire capability payload, so the backend exposes the local
// default alongside the runtime paged capabilities.
export const portablePagedPreparationCapacity = portableWasmPagedPreparationCount

type PortableBackend = {
  createPlaybackSession: (
    context: BaseAudioContext,
    capability: Extract<PortableWasmCapability, { available: true }>,
    maxFramesPerBlock: number,
  ) => Promise<PortableSession>
}

export const safeProjectGeneration = (generation: number) =>
  Number.isSafeInteger(generation) && generation > 0 ? generation : 1

// The preparations, registered assets and Stretch artifacts (with their leases) a failed adoption attempt made stay for
// the resubmit of the same desired state, so a slow preparation converges instead of starting over. They go when
// the desired state changes, when the resubmits run out, and with the session.
export type AdoptionCache = {
  fingerprint: string
  preparations: readonly PortablePagedPreparation[]
  assets: readonly string[]
  stretch: readonly PortablePreparedStretch[] | undefined
}

export type PreparedRuntime = {
  session: PortableSession
  prepared: Extract<PreparedPortableSession, { supported: true }>
  snapshot: LivePlaybackSnapshot
  projectGeneration: number
  epoch: number
  assetGeneration: number
  transport: LivePlaybackTransport
  requestedFrame: number
  unsubscribeFault: () => void
  sessionFault: PortableSessionFault
  preparedStretchAssets: readonly PortablePreparedStretch[]
  preparations: readonly PortablePagedPreparation[]
  ordinarySources: readonly Extract<PreparedPortableSession, { supported: true }>["sources"][number][]
  ordinaryDescriptors: ReadonlyMap<string, PortableOrdinaryDescriptor>
  preparedSources: readonly PortablePreparedSource[]
  released: boolean
}

// A failed instrument staging keeps the playing graph and is resubmitted after min(2^r, 16(r+1)) rendered-frame
// reports (the worklet's transport-position messages are the block boundary; no timer), up to 8 times. Exhaustion is a
// defect: the edit stays in the project and the next adoption publishes it.
export const retryWaitReports = (resubmits: number) => Math.min(2 ** resubmits, 16 * (resubmits + 1))

export type PortableBrowserPlaybackControllerInput = {
  compileSnapshot: (transport: LivePlaybackTransport, context?: LivePlaybackCompileContext) => Promise<LivePlaybackSnapshotCompilation>
  // The content identity of a compiled snapshot, as native adoption compares it; without it nothing is adopted live.
  fingerprintSnapshot?: (snapshot: LivePlaybackSnapshot) => string
  getAudioContext: () => AudioContext | null
  scheduleHorizonSec?: number
  getProjectGeneration?: () => number
  resolveSource?: AudioPcmSourceResolver
  createBuffer?: (channels: number, frames: number, sampleRate: number) => AudioBuffer
  reportFault?: (message: string) => void
  // The clips and instruments left out of the playback that just prepared (empty when none), with the reason for each.
  reportUnplayable?: (items: readonly UnplayableItem[]) => void
  // A schedule refresh that failed: the host reports it and ends playback through its own Pause. Settles when that Pause has.
  onRefreshFault?: (message: string) => Promise<void>
  onGraphContinuity?: (message: Extract<PortableWasmStatusMessage, { type: "graph-continuity" }>) => void
  // A resubmitted adoption or seek ended without failing: the caller compares its baseline against what is now playing.
  onAdoptionResubmitted?: (result: PortableAdoptionResult | PortableStartResult) => void
  backend?: PortableBackend
  select?: (project: PortablePreparedQualification) => Promise<PortableWasmBackendSelection>
  createRecordingWriter?: typeof createPortableRecordingWriter
  createPreparedStretchRepository?: () => PreparedStretchArtifactRepository
}

export type PortablePlaybackState = {
  active: PortableSession | undefined
  activeProjectGeneration: number | undefined
  activeTransport: LivePlaybackTransport | undefined
  activeScheduleRange: PortableScheduleRange | undefined
  playing: boolean
  pendingStart: Promise<PortableStartResult> | undefined
  pendingStartMode: "play" | "preview" | undefined
  lifecycleGeneration: number
  recording: PortableRecordingSession | undefined
  epoch: number
  // Paged assets and their preparations belong to the session's creation epoch. The transport epoch moves on a locate and
  // must not: the worklet answers a paged call under any other generation as stale, or releases every asset.
  assetGeneration: number
  positionFrame: number
  // Oldest first; the segment in effect is the last one that starts at or before the reported raw frame.
  positionSegments: readonly PositionSegment[]
  positionSequence: number
  activeSourceSequence: number
  refreshPromise: Promise<PortableStartResult> | undefined
  transportIntent: number
  // The transport run whose refresh faulted: its Pause is under way, so no further refresh may start in that run.
  refreshFaultedIntent: number | undefined
  activeRevision: number | undefined
  activeGraph: AudioCoreGraphSnapshot | undefined
  activeSnapshot: LivePlaybackSnapshot | undefined
  activeFrameSchedule: Extract<PreparedPortableSession, { supported: true }>["schedule"] | undefined
  activePreparedStretchAssets: readonly PortablePreparedStretch[]
  activeOrdinarySources: readonly Extract<PreparedPortableSession, { supported: true }>["sources"][number][]
  activeOrdinaryDescriptors: ReadonlyMap<string, PortableOrdinaryDescriptor>
  activePreparedSources: readonly PortablePreparedSource[]
  activePreparations: readonly PortablePagedPreparation[]
  adoptionCache: AdoptionCache | undefined
  // Assets and Stretch leases an adoption replaced: the old sources stop at the seam, so they go once the position has
  // reached it and the core no longer reads them.
  retiredAssets: readonly { assetId: string; seamFrame: number }[]
  retiredStretch: readonly { assets: readonly PortablePreparedStretch[]; seamFrame: number }[]
  nextLiveProcessorSequence: number
  adopting: boolean
  adoptionQueued: Promise<PortableAdoptionAttemptResult> | undefined
  // The newest loop an adoption was asked for: the waiting adoption compiles with it, and so does a resubmit.
  latestLoop: AdoptionLoop
  adoptionTail: Promise<unknown>
  adoptionPublish: Promise<PortableAdoptionAttemptResult> | undefined
  // Milliseconds from choosing a seam to the publish being posted or refused, for the adoptions this session made recently.
  seamRoundTripsMs: readonly number[]
  // Synth sends past the adoption barrier and not yet answered; an adoption folds the values they carry once they settle.
  readonly liveInstrumentSends: Set<Promise<unknown>>
  // Failed operations waiting for rendered-frame reports to run again: `wait` more reports, `resubmits` made so far.
  readonly retries: Map<"adoption" | "seek", { resubmits: number; wait: number; run: (resubmits: number) => Promise<void> }>
  // Locates run one after the other; the newest wins through `transportIntent`.
  seekTail: Promise<unknown>
  pendingSeeks: number
  nextRecordingSessionId: number
  unsubscribeFault: (() => void) | undefined
  startupAbortController: AbortController | undefined
  repositoryDisposed: boolean
  // Live notes keep the order they were played in through one tail, so a note started during preparation is still sent
  // before its release. `sent` records where the note-on went: a locate changes the transport epoch, the core releases every
  // voice with it, and the host faults the session on an event for any epoch but the current one.
  readonly liveNotes: Map<PortableLiveNoteHandle, PortableLiveNoteState>
  liveNoteTail: Promise<unknown>
  nextLiveNoteId: number
  // Apart from the schedule's and the parameter events' sequences.
  nextLiveNoteSequence: number
  // The last unsupported reason shown: a paused preparation repeats on every locate, so it speaks once per reason.
  lastUnavailableMessage: string | undefined
}

export const createPlaybackState = (): PortablePlaybackState => ({
  active: undefined,
  activeProjectGeneration: undefined,
  activeTransport: undefined,
  activeScheduleRange: undefined,
  playing: false,
  pendingStart: undefined,
  pendingStartMode: undefined,
  lifecycleGeneration: 0,
  recording: undefined,
  epoch: 0,
  assetGeneration: 0,
  positionFrame: 0,
  positionSegments: [],
  positionSequence: 0,
  activeSourceSequence: 0,
  refreshPromise: undefined,
  transportIntent: 0,
  refreshFaultedIntent: undefined,
  activeRevision: undefined,
  activeGraph: undefined,
  activeSnapshot: undefined,
  activeFrameSchedule: undefined,
  activePreparedStretchAssets: [],
  activeOrdinarySources: [],
  activeOrdinaryDescriptors: new Map(),
  activePreparedSources: [],
  activePreparations: [],
  adoptionCache: undefined,
  retiredAssets: [],
  retiredStretch: [],
  nextLiveProcessorSequence: 0,
  adopting: false,
  adoptionQueued: undefined,
  latestLoop: { loopEnabled: false, loopStartSec: 0, loopEndSec: 0 },
  adoptionTail: Promise.resolve(),
  adoptionPublish: undefined,
  seamRoundTripsMs: [],
  liveInstrumentSends: new Set<Promise<unknown>>(),
  retries: new Map<"adoption" | "seek", { resubmits: number; wait: number; run: (resubmits: number) => Promise<void> }>(),
  seekTail: Promise.resolve(),
  pendingSeeks: 0,
  nextRecordingSessionId: 1,
  unsubscribeFault: undefined,
  startupAbortController: undefined,
  repositoryDisposed: false,
  liveNotes: new Map<PortableLiveNoteHandle, PortableLiveNoteState>(),
  liveNoteTail: Promise.resolve(),
  nextLiveNoteId: 1,
  nextLiveNoteSequence: 1_000_000,
  lastUnavailableMessage: undefined,
})

export const arrangementFrame = (playback: PortablePlaybackState) => arrangementFrameAt(playback.positionSegments, playback.positionFrame)

export type PortableControllerContext = {
  input: PortableBrowserPlaybackControllerInput
  playback: PortablePlaybackState
  stretchRepository: PreparedStretchArtifactRepository
  deviceTap: PlaybackDeviceTap
  meters: PlaybackMeters
}
