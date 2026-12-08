import type { AudioAssetRef, PlanarPcm } from "@daw-browser/audio-core-contract"
import type { PreparedPortableSession } from "@daw-browser/audio-engine/portable-session-compiler"
import type { PortableAssetRegistryInput } from "@daw-browser/audio-engine/portable-session-types"
import { portableSourceCapacityReason, portableWasmPagedMaxChannels } from "@daw-browser/audio-engine/portable-wasm-protocol"
import { compilePreparedPortableLiveSession } from "~/lib/portable-live-session"
import type { UnplayableItem } from "@daw-browser/audio-engine/portable-clip-projector"
import type { LivePlaybackSnapshot } from "~/lib/live-playback-snapshot"
import type { PortablePreparedStretchAsset } from "@daw-browser/audio-engine/portable-stretch-preparation"
import type { PortablePagedStretchAsset } from "@daw-browser/audio-engine/portable-stretch-paging"
import type { AudioPcmSourceResolver } from "~/lib/audio-pcm-source-resolver"
import type { AudioPcmSourceDescriptor } from "@daw-browser/shared"

export type PortablePreparedStretch = PortablePreparedStretchAsset | PortablePagedStretchAsset

export type PortableOrdinaryDescriptor = {
  asset: AudioAssetRef
  descriptor: AudioPcmSourceDescriptor
}

export const isPagedStretchAsset = (
  asset: PortablePreparedStretch,
): asset is PortablePagedStretchAsset => "manifest" in asset

export const planarPcm = (buffer: AudioBuffer): PlanarPcm => ({
  frameCount: buffer.length,
  planes: Array.from({ length: buffer.numberOfChannels }, (_, channel) => buffer.getChannelData(channel)),
})

const instrumentAssetKeys = (snapshot: LivePlaybackSnapshot) => new Set(
  Object.values(snapshot.mixer.fx.trackFx ?? {}).flatMap((entry) => {
    if (entry.instrument?.kind === 'sampler') {
      return entry.instrument.params.zones.map((zone) => zone.sample.assetKey)
    }

    if (entry.instrument?.kind === 'drum-rack') {
      return entry.instrument.params.pads.flatMap((pad) => pad.sample ? [pad.sample.assetKey] : [])
    }

    if (entry.instrument?.kind === 'granular' && entry.instrument.params.zone) {
      return [entry.instrument.params.zone.sample.assetKey]
    }

    return []
  }),
)

const unavailableInstrumentAssetKeys = (snapshot: LivePlaybackSnapshot) => [
  ...new Set(Object.values(snapshot.mixer.fx.trackFx ?? {}).flatMap(
    (entry) => entry.unavailableSampleAssetKeys ?? [],
  )),
]

// A Stretch clip plays its prepared render; one without a render plays its source asset as Re-Pitch.
type SnapshotClip = LivePlaybackSnapshot["tracks"][number]["clips"][number]

const playsRender = (clip: SnapshotClip, renderedClipIds: ReadonlySet<string>) =>
  clip.audioWarp?.enabled === true && clip.audioWarp.mode === 'stretch' && renderedClipIds.has(clip.id)

const isInstalledSnapshotAsset = (
  snapshot: LivePlaybackSnapshot,
  assetId: string,
  instrumentKeys: ReadonlySet<string>,
  renderedClipIds: ReadonlySet<string>,
) => {
  const usedByStretch = snapshot.tracks.some((track) => track.clips.some((clip) => (
    clip.sourceAssetKey === assetId && playsRender(clip, renderedClipIds)
  )))

  const usedByInstalledSource = snapshot.tracks.some((track) => track.clips.some((clip) => (
    clip.sourceAssetKey === assetId && !playsRender(clip, renderedClipIds)
  )))

  return !usedByStretch || usedByInstalledSource || instrumentKeys.has(assetId)
}

const assetRegistry = (
  snapshot: LivePlaybackSnapshot,
  generation: number,
  preparedStretchAssets: readonly PortablePreparedStretch[] = [],
  ordinaryDescriptors: ReadonlyMap<string, PortableOrdinaryDescriptor> = new Map(),
): PortableAssetRegistryInput => ({
  projectGeneration: generation,
  unavailableProjectAssetIds: unavailableInstrumentAssetKeys(snapshot),
  assets: [
    ...(() => {
      const instrumentKeys = instrumentAssetKeys(snapshot)
      const renderedClipIds = new Set(preparedStretchAssets.map(({ clipId }) => clipId))

      return snapshot.assets.flatMap((asset) => {
        const buffer = asset.buffer
        const descriptor = ordinaryDescriptors.get(asset.assetId)

        if ((!buffer && !descriptor) || !isInstalledSnapshotAsset(snapshot, asset.assetId, instrumentKeys, renderedClipIds)) return []

        if (!buffer && instrumentKeys.has(asset.assetId)) return []

        return [{
          projectAssetId: asset.assetId,
          portableAssetId: asset.assetId,
          projectGeneration: generation,
          handle: { slot: 0, generation },
          decoded: {
            sampleRateHz: buffer?.sampleRate ?? descriptor?.descriptor.sampleRate ?? 0,
            channelCount: buffer?.numberOfChannels ?? descriptor?.descriptor.channelCount ?? 0,
            frameCount: buffer?.length ?? descriptor?.descriptor.frameCount ?? 0,
          },
        }]
      }).map((entry, slot) => ({ ...entry, handle: { ...entry.handle, slot } }))
    })(),
    ...[...new Map(preparedStretchAssets.map((prepared) => [prepared.portableAssetId, prepared])).values()]
      .map((prepared, slot) => ({
        projectAssetId: prepared.projectAssetId,
        portableAssetId: prepared.portableAssetId,
        projectGeneration: generation,
        handle: { slot: installedSnapshotAssetCount(snapshot, ordinaryDescriptors, preparedStretchAssets) + slot, generation },
        decoded: {
          sampleRateHz: prepared.asset.sampleRateHz,
          channelCount: prepared.asset.channelCount,
          frameCount: prepared.asset.frameCount,
        },
      })),
  ],
})

const installedSnapshotAssetCount = (
  snapshot: LivePlaybackSnapshot,
  ordinaryDescriptors: ReadonlyMap<string, PortableOrdinaryDescriptor>,
  preparedStretchAssets: readonly PortablePreparedStretch[],
) => {
  const instrumentKeys = instrumentAssetKeys(snapshot)
  const renderedClipIds = new Set(preparedStretchAssets.map(({ clipId }) => clipId))

  return snapshot.assets.reduce((count, asset) => {
    if (!asset.buffer && !ordinaryDescriptors.has(asset.assetId)) return count

    return count + (isInstalledSnapshotAsset(snapshot, asset.assetId, instrumentKeys, renderedClipIds) ? 1 : 0)
  }, 0)
}

export const resolveOrdinaryDescriptors = async (
  snapshot: LivePlaybackSnapshot,
  resolveSource: AudioPcmSourceResolver | undefined,
  signal?: AbortSignal,
  // The descriptors of the session already playing: its assets are not resolved again.
  known: ReadonlyMap<string, PortableOrdinaryDescriptor> = new Map(),
  preparedStretchAssets: readonly PortablePreparedStretch[] = [],
) => {
  const clipsByAsset = new Map<string, SnapshotClip[]>()
  const renderedClipIds = new Set(preparedStretchAssets.map(({ clipId }) => clipId))

  for (const track of snapshot.tracks) {
    for (const clip of track.clips) {
      if (clip.sourceAssetKey && !clip.midi && !playsRender(clip, renderedClipIds)) {
        clipsByAsset.set(clip.sourceAssetKey, [...clipsByAsset.get(clip.sourceAssetKey) ?? [], clip])
      }
    }
  }

  const descriptors = new Map<string, PortableOrdinaryDescriptor>()
  const unplayable: UnplayableItem[] = []

  for (const asset of snapshot.assets) {
    const clips = clipsByAsset.get(asset.assetId)
    const clip = clips?.[0]

    if (asset.buffer || !clips || !clip) continue
    const resolved = known.get(asset.assetId)

    if (resolved) {
      descriptors.set(asset.assetId, resolved)
      continue
    }

    // A file that cannot be read leaves out the clips that use it; the other files still play.
    try {
      if (!resolveSource) throw new Error("Its audio file cannot be read here.")
      signal?.throwIfAborted()
      const descriptor = await resolveSource(clip, signal)

      if (descriptor.frameCount <= 0 || descriptor.channelCount > portableWasmPagedMaxChannels) {
        throw new Error(`Its audio file has ${descriptor.channelCount} channels and ${descriptor.frameCount} frames, which the audio engine cannot page.`)
      }

      // The file decides the length; another sample rate or channel count is a different file than the stored one.
      if (asset.source && (
        descriptor.sampleRate !== asset.source.sampleRate
        || descriptor.channelCount !== asset.source.channelCount
      )) {
        throw new Error(`Its file is not the audio stored for it: the file is ${descriptor.sampleRate} Hz and ${descriptor.channelCount} channels, the project stored ${asset.source.sampleRate} Hz and ${asset.source.channelCount} channels.`)
      }

      descriptors.set(asset.assetId, {
        asset: {
          version: 1,
          assetId: asset.assetId,
          frameCount: descriptor.frameCount,
          sampleRateHz: descriptor.sampleRate,
          channelCount: descriptor.channelCount,
        },
        descriptor,
      })
    } catch (error) {
      if (signal?.aborted) throw error
      const reason = error instanceof Error ? error.message : String(error)

      for (const failed of clips) unplayable.push({ id: failed.id, reason })
    }
  }

  return { descriptors, unplayable }
}

// The worklet installs at most this many schedule events at once (installSchedule in daw-portable-audio-core-host-v2.js).
export const maxScheduleEvents = 256
export const minScheduleWindowSec = 0.1

// A window holding more sources or schedule events than the worklet takes: a shorter one holds fewer.
export const scheduleEventsTooLarge = (prepared: PreparedPortableSession) =>
  prepared.supported && prepared.schedule.events.length > maxScheduleEvents

export const windowTooLarge = (prepared: PreparedPortableSession) =>
  scheduleEventsTooLarge(prepared) || (!prepared.supported && prepared.reasons.includes(portableSourceCapacityReason))

/**
 * `compile` at `horizonSec`, halved until its sources and schedule fit the worklet's limits. A ramp costs an event every
 * 2.5 ms and notes cost two each, so a dense window holds less than a quiet one; the refill carries the rest. A compile that
 * is unsupported for another reason is returned as it is.
 */
export const fitScheduleWindow = (
  horizonSec: number,
  compile: (horizonSec: number) => PreparedPortableSession,
  isTooLarge: (prepared: PreparedPortableSession) => boolean = windowTooLarge,
) => {
  for (let window = horizonSec; ; window /= 2) {
    const prepared = compile(window)

    if (!isTooLarge(prepared)) return { prepared, horizonSec: window }

    if (window / 2 < minScheduleWindowSec) {
      if (!prepared.supported) return { prepared, horizonSec: window }

      return {
        prepared: { supported: false, reasons: [`The schedule holds ${prepared.schedule.events.length} events in ${window.toFixed(2)} s, more than the ${maxScheduleEvents} the audio engine takes.`] } satisfies PreparedPortableSession,
        horizonSec: window,
      }
    }
  }
}

export const preparedSession = (
  snapshot: LivePlaybackSnapshot,
  sampleRateHz: number,
  epoch: number,
  projectGeneration: number,
  horizonSec: number,
  sourceFirstSequence = 1,
  preparedStretchAssets: readonly PortablePreparedStretch[] = [],
  sourceRangeStartSec?: number,
  ordinaryDescriptors: ReadonlyMap<string, PortableOrdinaryDescriptor> = new Map(),
  // The raw frame that plays the playhead, when it is not the playhead's own frame (see PositionSegment).
  originFrame = Math.round(snapshot.transport.playheadSec * sampleRateHz),
  // graphOnly leaves the source window uncompiled; emitFromFrame keeps sources that began earlier from that raw frame on.
  options: { graphOnly?: boolean; emitFromFrame?: number } = {},
): PreparedPortableSession => compilePreparedPortableLiveSession(snapshot, {
  assetRegistry: assetRegistry(snapshot, projectGeneration, preparedStretchAssets, ordinaryDescriptors),
  preparedStretchAssets: new Map(preparedStretchAssets.map((asset) => [asset.clipId, asset])),
  sampleRateHz,
  transportEpoch: epoch,
  timeOrigin: {
    timelineSec: snapshot.transport.playheadSec,
    frame: originFrame,
  },
  rangeEndSec: Math.min(
    snapshot.transport.playheadSec + horizonSec,
    Number.MAX_SAFE_INTEGER / sampleRateHz,
  ),
  sourceRangeStartSec,
  clipSpanningNoteOn: true,
  // An id that depends on the note and not on the compile origin lets a seam reconcile match a sounding note to the
  // same note in a schedule compiled from a later origin.
  stableNoteIds: true,
  sourceFirstSequence,
  loop: snapshot.transport,
  graphOnly: options.graphOnly,
  sourceEmitFromFrame: options.emitFromFrame,
})
