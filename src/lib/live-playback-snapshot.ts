import { resolveLiveMixerGraph } from "@daw-browser/audio-engine/live-mixer-runtime"
import type { ExternalProcessor } from "@daw-browser/external-plugins"
import { resolveDesiredPlaybackFx, type ExportCloudRenderRowsSnapshot, type ExportRenderStateSnapshot } from "~/lib/desired-playback-state"
import type { ExportEffectsProjection } from "~/lib/export/export-effect-rows"
import { nativeInstrumentContentKey, type DesiredInstrument } from "~/lib/live-processor-control"
import { createPortableGraphSnapshot } from "@daw-browser/audio-engine/mixer/graph-contract"
import { compileLiveNativeInstrumentConfigurations } from "@daw-browser/audio-engine/live-native-projection"
import type { UnplayableItem } from "@daw-browser/audio-engine/portable-clip-projector"
import type { RuntimeClip, RuntimeTrack } from "~/lib/timeline-runtime-types"
import type { ExternalSidechainRoute } from "@daw-browser/timeline-core/types"
import type { AutomationEnvelope, TrackInstrumentParams } from "@daw-browser/shared"
import type { NativeExternalAttachmentPlan } from "@daw-browser/plugin-host-protocol"
import type { ExportFx } from "@daw-browser/audio-engine/export-mixdown"
import { localizeInstrumentFx } from "@daw-browser/audio-engine/portable-export-snapshot"
import type { AudioSourceMetadata } from "~/lib/audio-source"
import {
  resolveSampledInstrumentRegion,
  validateSampledInstrumentBuffer,
} from "@daw-browser/audio-engine/sampled-instrument-region"

export type LivePlaybackTransport = {
  state: "playing" | "paused" | "stopped"
  playheadSec: number
  loopEnabled: boolean
  loopStartSec: number
  loopEndSec: number
}

export type LivePlaybackCompileContext = {
  liveAdoption?: true
  /** Acceptance evidence marks of this adoption's compile; present only while the evidence channel is on. */
  mark?: (name: string) => void
  instrumentOverride?: {
    targetId: string
    instrument: TrackInstrumentParams
  }
  externalProcessor?: {
    projectId: string
    processor: ExternalProcessor
  }
}

export type LivePlaybackTimeSignature = {
  numerator: number
  denominator: number
}

export type LivePlaybackAsset = {
  assetId: string
  buffer?: AudioBuffer | null
  source?: AudioSourceMetadata
  sourceKind?: "upload" | "url" | "recording"
  sampleUrl?: string
}

export type LivePlaybackSnapshot = {
  revision: number
  processorStateSequence?: number
  bpm: number
  timeSignature?: LivePlaybackTimeSignature
  transport: LivePlaybackTransport
  tracks: readonly RuntimeTrack[]
  assets: readonly LivePlaybackAsset[]
  mixer: {
    graph: ReturnType<typeof resolveLiveMixerGraph>
    fx: ExportRenderStateSnapshot["fx"]
    automationEnvelopes: readonly AutomationEnvelope[]
    sidechainRoutes: readonly ExternalSidechainRoute[]
  }
  // Clips and instruments left out of this playback, so the rest of the project plays.
  unplayable?: readonly UnplayableItem[]
  nativeExternalAttachmentPlan?: NativeExternalAttachmentPlan
  nativeExternalAttachmentStates?: readonly {
    instanceId: string
    bytes: Uint8Array
    sha256: string
  }[]
  nativeExternalAttachmentStateRequirements?: readonly string[]
  requiresNativePlayback?: boolean
}

export type LivePlaybackSnapshotInput = {
  revision: number
  processorStateSequence?: number
  bpm: number
  timeSignature?: LivePlaybackTimeSignature
  transport: LivePlaybackTransport
  tracks: readonly RuntimeTrack[]
  renderState: ExportRenderStateSnapshot
  sidechainRoutes: readonly ExternalSidechainRoute[]
}

// A clip's name, colour and waveform key reach no compile (export, control and UI code read them), so they are left out.
// An absent offset compiles as 0, and a persisted row carries 0 where a live create carries none.
export const playbackClipFingerprint = (clip: RuntimeClip) => ({
  id: clip.id,
  historyRef: clip.historyRef,
  mediaStatus: clip.mediaStatus,
  startSec: clip.startSec,
  duration: clip.duration,
  sourceAssetKey: clip.sourceAssetKey,
  sourceKind: clip.sourceKind,
  sourceDurationSec: clip.sourceDurationSec,
  sourceSampleRate: clip.sourceSampleRate,
  sourceChannelCount: clip.sourceChannelCount,
  leftPadSec: clip.leftPadSec ?? 0,
  bufferOffsetSec: clip.bufferOffsetSec ?? 0,
  audioWarp: clip.audioWarp,
  gain: clip.gain,
  fades: clip.fades,
  sampleUrl: clip.sampleUrl,
  midi: clip.midi,
  midiOffsetBeats: clip.midiOffsetBeats ?? 0,
}) satisfies Record<keyof Omit<RuntimeClip, 'name' | 'color' | 'waveformAssetKey' | 'buffer'>, RuntimeClip[keyof RuntimeClip]>

type PlaybackSourceMetadata = {
  source: AudioSourceMetadata
  sourceKind?: "upload" | "url" | "recording"
  sampleUrl?: string
}

// Stored lengths are not compared: the clips that share a file may have been stored with slightly different lengths, and
// the decoded buffer decides.
const sameAudioMetadata = (left: AudioSourceMetadata, right: AudioSourceMetadata) =>
  left.sampleRate === right.sampleRate
  && left.channelCount === right.channelCount

const addInstrumentAssets = (
  assetsById: Map<string, AudioBuffer>,
  fx: ExportFx["trackFx"],
) => {
  const unavailableSampleAssetKeys = (entry: LiveTrackFxEntry) => new Set(entry.unavailableSampleAssetKeys ?? [])

  const add = (assetId: string, buffer: AudioBuffer) => {
    const previous = assetsById.get(assetId)

    if (previous && (
      previous.length !== buffer.length
      || previous.sampleRate !== buffer.sampleRate
      || previous.numberOfChannels !== buffer.numberOfChannels
    )) throw new Error(`Audio asset "${assetId}" resolves inconsistently.`)
    assetsById.set(assetId, buffer)
  }

  for (const entry of Object.values(fx ?? {})) {
    const instrument = entry.instrument
    const unavailable = unavailableSampleAssetKeys(entry)

    if (instrument?.kind === "sampler") {
      for (const zone of instrument.params.zones) {
        const buffer = entry.samplerBuffers?.get(zone.id)

        if (!buffer) {
          if (unavailable.has(zone.sample.assetKey)) continue
          throw new Error(`Sampler zone "${zone.id}" is missing its audio.`)
        }

        add(zone.sample.assetKey, buffer.buffer)
      }
    }

    if (instrument?.kind === "drum-rack") {
      for (const pad of instrument.params.pads) {
        if (!pad.sample) continue
        const buffer = entry.drumRackBuffers?.get(pad.id)

        if (!buffer) {
          if (unavailable.has(pad.sample.assetKey)) continue
          throw new Error(`Drum Rack pad "${pad.id}" is missing its audio.`)
        }

        add(pad.sample.assetKey, buffer.buffer)
      }
    }

    if (instrument?.kind === "granular" && instrument.params.zone) {
      if (!entry.granularBuffer) {
        if (unavailable.has(instrument.params.zone.sample.assetKey)) continue
        throw new Error(`Granular zone "${instrument.params.zone.id}" is missing its audio.`)
      }

      if (entry.granularBuffer.assetKey !== instrument.params.zone.sample.assetKey) {
        throw new Error(`Audio asset "${instrument.params.zone.sample.assetKey}" resolves inconsistently.`)
      }

      add(instrument.params.zone.sample.assetKey, entry.granularBuffer.buffer)
    }
  }
}

export const validateInstrumentBuffers = (fx: ExportFx["trackFx"]) => {
  for (const entry of Object.values(fx ?? {})) {
    const instrument = entry.instrument

    if (instrument?.kind === "sampler") {
      for (const zone of instrument.params.zones) {
        const buffer = entry.samplerBuffers?.get(zone.id)

        if (!buffer) continue
        const { region, key } = resolveSampledInstrumentRegion(zone.sample, zone.startSec, zone.endSec)
        validateSampledInstrumentBuffer(buffer, zone.sample.source, region, key)
      }
    }

    if (instrument?.kind === "drum-rack") {
      for (const pad of instrument.params.pads) {
        if (!pad.sample) continue
        const buffer = entry.drumRackBuffers?.get(pad.id)

        if (!buffer) continue
        const { region, key } = resolveSampledInstrumentRegion(pad.sample, pad.startSec, pad.endSec)
        validateSampledInstrumentBuffer(buffer, pad.sample.source, region, key)
      }
    }

    if (instrument?.kind === "granular" && instrument.params.zone && entry.granularBuffer) {
      const zone = instrument.params.zone
      const { region, key } = resolveSampledInstrumentRegion(zone.sample, zone.startSec, zone.endSec)

      if (entry.granularBuffer.assetKey !== key) {
        throw new Error(`Audio asset "${zone.sample.assetKey}" resolves inconsistently.`)
      }

      validateSampledInstrumentBuffer(entry.granularBuffer, zone.sample.source, region, key)
    }
  }
}

export const compileDesiredNativeProcessorState = (
  snapshot: LivePlaybackSnapshot,
  sampleRate: number,
  sequence: number,
  projection?: ExportEffectsProjection,
  cloudRows?: ExportCloudRenderRowsSnapshot,
) => {
  const fx = resolveDesiredPlaybackFx(snapshot.mixer.fx, projection, cloudRows)
  // Snapshot instruments are already localized. Only instrument rows overlaid by the panel/cloud are raw.
  // Resolve those rows separately so unchanged snapshot regions are never localized twice.
  const overrides = resolveDesiredPlaybackFx({ masterVolume: 1, masterFxInstances: [], trackFx: {} }, projection, cloudRows)
  const instrumentReasons: string[] = []
  const invalidInstrumentNodes = new Set<string>()

  const trackFx = Object.fromEntries(Object.entries(fx.trackFx ?? {}).map(([nodeId, entry]) => {
    if (!overrides.trackFx?.[nodeId]?.instrument) return [nodeId, entry]

    try {
      const overlaid = { [nodeId]: entry }
      validateInstrumentBuffers(overlaid)
      const localized = localizeInstrumentFx({ ...fx, trackFx: overlaid })?.trackFx?.[nodeId]

      return [nodeId, localized ?? entry]
    } catch (error) {
      invalidInstrumentNodes.add(nodeId)
      instrumentReasons.push(`${nodeId}: ${error instanceof Error ? error.message : "instrument localization failed."}`)
      const { instrument: _instrument, synth: _synth, ...withoutInstrument } = entry

      return [nodeId, withoutInstrument]
    }
  }))

  // Exclude invalid targets from track fallback too, so omission cannot manufacture a default synth.
  const compiled = compileLiveNativeInstrumentConfigurations(
    snapshot.tracks.filter(track => !invalidInstrumentNodes.has(track.id)), { ...fx, trackFx },
  )

  instrumentReasons.push(...compiled.reasons)

  const instruments = new Map<string, DesiredInstrument>(compiled.configurations.map(configuration => [
    configuration.nodeId,
    configuration.state.kind === "synth"
      ? { kind: "synth", instanceId: configuration.instanceId, state: configuration.state }
      : {
          kind: "sampled", instanceId: configuration.instanceId, contentKey: nativeInstrumentContentKey(configuration.state),
          ...(configuration.state.kind !== "drum-rack" && { state: configuration.state }),
        },
  ]))

  return {
    sequence,
    graph: createPortableGraphSnapshot({
      graph: resolveLiveMixerGraph(snapshot.tracks, fx.trackFx ?? {}, {
        masterFxInstances: fx.masterFxInstances, masterVolume: fx.masterVolume,
      }),
      revision: snapshot.revision, sampleRate, bpm: snapshot.bpm, sidechainRoutes: snapshot.mixer.sidechainRoutes,
    }),
    instruments,
    instrumentReasons,
  }
}

export type LivePlaybackSnapshotCompilation =
  | { supported: true; snapshot: LivePlaybackSnapshot }
  | { supported: false; reasons: readonly string[] }

const invalid = (reasons: readonly string[]): LivePlaybackSnapshotCompilation => ({
  supported: false,
  reasons,
})

const snapshotTracks = (tracks: readonly RuntimeTrack[]): RuntimeTrack[] => tracks.map((track) => {
  const { clips, ...trackWithoutClips } = track

  return {
    ...structuredClone(trackWithoutClips),
    clips: clips.map((clip) => {
      const { buffer, ...clipWithoutBuffer } = clip

      return { ...structuredClone(clipWithoutBuffer), buffer }
    }),
  }
})

type LiveTrackFxMap = NonNullable<ExportFx["trackFx"]>

type LiveTrackFxEntry = LiveTrackFxMap[string]

const cloneAudioBufferMap = <Value,>(buffers: ReadonlyMap<string, Value>): Map<string, Value> => {
  const clone = new Map<string, Value>()

  for (const [key, buffer] of buffers) clone.set(key, buffer)

  return clone
}

const cloneLiveTrackFxEntry = (entry: LiveTrackFxEntry): LiveTrackFxEntry => {
  const { drumRackBuffers, samplerBuffers, granularBuffer, ...serializableEntry } = entry

  return {
    ...structuredClone(serializableEntry),
    drumRackBuffers: drumRackBuffers === undefined ? undefined : cloneAudioBufferMap(drumRackBuffers),
    samplerBuffers: samplerBuffers === undefined ? undefined : cloneAudioBufferMap(samplerBuffers),
    granularBuffer: granularBuffer === undefined ? undefined : {
      assetKey: granularBuffer.assetKey,
      buffer: granularBuffer.buffer,
      sourceStartFrame: granularBuffer.sourceStartFrame,
      sourceIdentity: granularBuffer.sourceIdentity,
    },
  }
}

const cloneLiveFx = (fx: ExportFx): ExportFx => {
  const { trackFx, ...serializableFx } = fx

  return {
    ...structuredClone(serializableFx),
    trackFx: trackFx === undefined ? undefined : Object.fromEntries(
      Object.entries(trackFx).map(([trackId, entry]) => [trackId, cloneLiveTrackFxEntry(entry)]),
    ),
  }
}

/**
 * Timeline owns this portable playback input. The caller supplies the already
 * resolved project render state so this boundary neither reads persistence nor
 * reimplements effects, mixer, or sidechain resolution.
 */
export const compileLivePlaybackSnapshot = (
  input: LivePlaybackSnapshotInput,
): LivePlaybackSnapshotCompilation => {
  const reasons: string[] = []

  if (!Number.isSafeInteger(input.revision) || input.revision <= 0) reasons.push("Playback revision must be a positive safe integer.")

  if (!Number.isFinite(input.bpm) || input.bpm <= 0) reasons.push("Playback BPM must be positive and finite.")
  const timeSignature = input.timeSignature ?? { numerator: 4, denominator: 4 }

  if (!Number.isSafeInteger(timeSignature.numerator) || timeSignature.numerator <= 0
    || !Number.isSafeInteger(timeSignature.denominator) || timeSignature.denominator <= 0) {
    reasons.push("Playback time signature must contain positive integer values.")
  }

  if (!Number.isFinite(input.transport.playheadSec)) reasons.push("Playback playhead must be finite.")

  // A loop with no range or a playhead before zero has an obvious repair, so the project plays instead of stopping.
  const loopRangeIsValid = input.transport.loopStartSec >= 0 && input.transport.loopEndSec > input.transport.loopStartSec

  if (input.transport.loopEnabled && !loopRangeIsValid) console.warn("[playback] an enabled loop with an empty range plays without the loop")

  const transport: LivePlaybackTransport = {
    ...input.transport,
    playheadSec: Math.max(0, input.transport.playheadSec),
    loopEnabled: input.transport.loopEnabled && loopRangeIsValid,
  }

  if (reasons.length > 0) return invalid(reasons)

  const trackIds = new Set<string>()
  const clipIds = new Set<string>()
  const assetsById = new Map<string, AudioBuffer>()
  const sourceMetadataById = new Map<string, PlaybackSourceMetadata>()
  const unplayable: UnplayableItem[] = []

  // Why an audio clip cannot join the snapshot, or undefined once its source is recorded.
  const addSourceMetadata = (
    assetId: string,
    clip: typeof input.tracks[number]["clips"][number],
    buffer: AudioBuffer | null | undefined,
  ): string | undefined => {
    const resolvedSource = buffer
      ? {
        durationSec: buffer.duration,
        sampleRate: buffer.sampleRate,
        channelCount: buffer.numberOfChannels,
      }
      : clip.sourceDurationSec !== undefined
        && clip.sourceSampleRate !== undefined
        && clip.sourceChannelCount !== undefined
        ? {
          durationSec: clip.sourceDurationSec,
          sampleRate: clip.sourceSampleRate,
          channelCount: clip.sourceChannelCount,
        }
        : undefined

    if (!resolvedSource) {
      if (clip.audioWarp?.enabled === true
        && clip.audioWarp.mode === 'stretch'
        && clip.sourceDurationSec !== undefined
        && clip.sourceSampleRate !== undefined
        && clip.sourceChannelCount !== undefined) {
        sourceMetadataById.set(assetId, {
          source: {
            durationSec: clip.sourceDurationSec,
            sampleRate: clip.sourceSampleRate,
            channelCount: clip.sourceChannelCount,
          },
          sourceKind: clip.sourceKind,
          sampleUrl: clip.sampleUrl,
        })

        return
      }

      return "Its audio is not loaded."
    }

    // The decoded buffer is the authority on length. Another sample rate or channel count is a different file than the
    // one the project stored for this clip.
    if (buffer && (
      clip.sourceSampleRate !== undefined && clip.sourceSampleRate !== buffer.sampleRate
      || clip.sourceChannelCount !== undefined && clip.sourceChannelCount !== buffer.numberOfChannels
    )) {
      return `Its file is not the audio stored for it: the file is ${buffer.sampleRate} Hz and ${buffer.numberOfChannels} channels, the project stored ${clip.sourceSampleRate ?? buffer.sampleRate} Hz and ${clip.sourceChannelCount ?? buffer.numberOfChannels} channels.`
    }

    const previous = sourceMetadataById.get(assetId)

    if (previous && (
      !sameAudioMetadata(previous.source, resolvedSource)
      || previous.sourceKind !== undefined && clip.sourceKind !== undefined && previous.sourceKind !== clip.sourceKind
      || previous.sampleUrl !== undefined && clip.sampleUrl !== undefined && previous.sampleUrl !== clip.sampleUrl
    )) {
      return "Its file is not the same audio as the other clips that use this file."
    }

    const metadata: PlaybackSourceMetadata = {
      source: previous?.source ?? resolvedSource,
      sourceKind: previous?.sourceKind ?? clip.sourceKind,
      sampleUrl: previous?.sampleUrl ?? clip.sampleUrl,
    }

    sourceMetadataById.set(assetId, metadata)
  }

  // A clip that cannot play is left out and named; the rest of the project still plays. A row that repeats an id keeps
  // its first occurrence.
  const playableClip = (clip: RuntimeClip): string | undefined => {
    if (clip.midi) return undefined

    if (!clip.sourceAssetKey) return "It has no audio file."

    const problem = addSourceMetadata(clip.sourceAssetKey, clip, clip.buffer)

    if (problem || !clip.buffer) return problem
    const previous = assetsById.get(clip.sourceAssetKey)

    if (previous && (
      previous.length !== clip.buffer.length
      || previous.sampleRate !== clip.buffer.sampleRate
      || previous.numberOfChannels !== clip.buffer.numberOfChannels
    )) return "Its file is not the same audio as the other clips that use this file."
    assetsById.set(clip.sourceAssetKey, clip.buffer)

    return undefined
  }

  const keptTracks: RuntimeTrack[] = []

  for (const track of input.tracks) {
    if (trackIds.has(track.id)) {
      console.warn(`[playback] track ${track.id} appears twice; the first row plays`)
      continue
    }

    trackIds.add(track.id)
    const clips: RuntimeClip[] = []

    for (const clip of track.clips) {
      if (clipIds.has(clip.id)) {
        console.warn(`[playback] clip ${clip.id} appears twice; the first row plays`)
        continue
      }

      clipIds.add(clip.id)
      const problem = playableClip(clip)

      if (problem) unplayable.push({ id: clip.id, reason: problem })
      else clips.push(clip)
    }

    keptTracks.push({ ...track, clips })
  }

  const tracks = snapshotTracks(keptTracks)

  // A sampled instrument whose audio is missing or does not fit its region is silenced and named, as the device already
  // does for a sample over the memory budget; the other tracks keep playing.
  const instrumentProblems = new Map<string, string>()

  for (const [trackId, entry] of Object.entries(input.renderState.fx.trackFx ?? {})) {
    try {
      validateInstrumentBuffers({ [trackId]: entry })
    } catch (error) {
      instrumentProblems.set(trackId, error instanceof Error ? error.message : "Its instrument audio does not fit its region.")
    }
  }

  const withoutInstrument = (entry: LiveTrackFxEntry): LiveTrackFxEntry => {
    const { instrument: _instrument, synth: _synth, ...rest } = entry

    return rest
  }

  const localized = localizeInstrumentFx(cloneLiveFx({
    ...input.renderState.fx,
    trackFx: input.renderState.fx.trackFx && Object.fromEntries(Object.entries(input.renderState.fx.trackFx).map(
      ([trackId, entry]) => [trackId, instrumentProblems.has(trackId) ? withoutInstrument(entry) : entry],
    )),
  })) ?? { masterFxInstances: [], trackFx: {} }

  const fx = {
    ...localized,
    trackFx: Object.fromEntries(Object.entries(localized.trackFx ?? {}).map(([trackId, entry]) => {
      let problem = instrumentProblems.get(trackId)

      if (!problem) {
        const attempt = new Map(assetsById)

        try {
          addInstrumentAssets(attempt, { [trackId]: entry })

          for (const [assetId, buffer] of attempt) assetsById.set(assetId, buffer)
        } catch (error) {
          problem = error instanceof Error ? error.message : "Its instrument audio resolves inconsistently."
        }
      }

      if (!problem) return [trackId, entry]
      unplayable.push({ id: trackId, reason: problem })

      return [trackId, withoutInstrument(entry)]
    })),
  }

  for (const [assetId, buffer] of assetsById) {
    if (sourceMetadataById.has(assetId)) continue
    sourceMetadataById.set(assetId, {
      source: {
        durationSec: buffer.duration,
        sampleRate: buffer.sampleRate,
        channelCount: buffer.numberOfChannels,
      },
    })
  }

  const sidechainRoutes = structuredClone(input.sidechainRoutes)

  return {
    supported: true,
    snapshot: {
      revision: input.revision,
      processorStateSequence: input.processorStateSequence,
      bpm: input.bpm,
      timeSignature: structuredClone(timeSignature),
      transport,
      tracks,
      assets: [...sourceMetadataById.entries()].map(([assetId, metadata]) => {
        const buffer = assetsById.get(assetId)

        return buffer ? { assetId, buffer } : { assetId, ...metadata }
      }),
      mixer: {
        graph: resolveLiveMixerGraph(tracks, fx.trackFx ?? {}, {
          masterFxInstances: fx.masterFxInstances,
          masterVolume: fx.masterVolume,
        }),
        fx,
        automationEnvelopes: structuredClone(input.renderState.automationEnvelopes),
        sidechainRoutes,
      },
      ...(unplayable.length > 0 && { unplayable }),
    },
  }
}
