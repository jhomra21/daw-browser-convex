import {
  compilePreparedPortableSession,
} from '@daw-browser/audio-engine/portable-session-compiler'
import type { PortableAssetRegistryInput } from '@daw-browser/audio-engine/portable-session-types'
import type { PortablePreparedStretchAsset } from "@daw-browser/audio-engine/portable-stretch-preparation"
import type { PortablePagedStretchAsset } from "@daw-browser/audio-engine/portable-stretch-paging"
import type { LivePlaybackSnapshot } from '~/lib/live-playback-snapshot'
import {
  compilePortableFrameSchedule,
  type PortableFrameScheduleAdapterInput,
} from '~/lib/portable-frame-schedule'
import type { LoopTransport } from '@daw-browser/audio-engine/loop-frame-schedule'
import { instrumentIdentities } from '@daw-browser/audio-engine/instrument-automation'

const compilePortableLiveFrameSchedule = (
  snapshot: LivePlaybackSnapshot,
  input: Omit<PortableFrameScheduleAdapterInput, 'revision' | 'bpm' | 'tracks' | 'automationEnvelopes' | 'instruments' | 'noteTrackIds' | 'arpeggiators'>,
) => {
  const instruments = instrumentIdentities(snapshot.mixer.fx.trackFx)

  return compilePortableFrameSchedule({
    ...input,
    revision: snapshot.revision,
    bpm: snapshot.bpm,
    tracks: snapshot.tracks,
    automationEnvelopes: snapshot.mixer.automationEnvelopes,
    instruments,
    noteTrackIds: new Set(instruments.keys()),
    arpeggiators: new Map(Object.entries(snapshot.mixer.fx.trackFx ?? {}).map(([trackId, fx]) => [trackId, fx.arp])),
    loop: snapshot.transport,
  })
}

type PortableLiveSessionAdapterInput = Omit<
  PortableFrameScheduleAdapterInput,
  'revision' | 'bpm' | 'tracks' | 'automationEnvelopes' | 'instruments' | 'noteTrackIds' | 'arpeggiators'
> & {
  assetRegistry: PortableAssetRegistryInput
  preparedStretchAssets?: ReadonlyMap<string, PortablePreparedStretchAsset | PortablePagedStretchAsset>
  sourceFirstSequence: number
  sourceRangeStartSec?: number
  loop?: LoopTransport
  graphOnly?: boolean
  sourceEmitFromFrame?: number
}

/**
 * App-only assembly: browser timeline authorities produce the schedule while
 * the engine owns every portable graph, asset, and target validation rule.
 */
export const compilePreparedPortableLiveSession = (
  snapshot: LivePlaybackSnapshot,
  input: PortableLiveSessionAdapterInput,
) => compilePreparedPortableSession({
  mixer: snapshot.mixer.graph,
  fx: snapshot.mixer.fx,
  automationEnvelopes: snapshot.mixer.automationEnvelopes,
  tracks: snapshot.tracks,
  assetRegistry: input.assetRegistry,
  preparedStretchAssets: input.preparedStretchAssets,
  revision: snapshot.revision,
  sampleRateHz: input.sampleRateHz,
  bpm: snapshot.bpm,
  sidechainRoutes: snapshot.mixer.sidechainRoutes,
  sourceRangeEndSec: input.rangeEndSec,
  sourceRangeStartSec: input.sourceRangeStartSec,
  loop: input.loop,
  graphOnly: input.graphOnly,
  sourceEmitFromFrame: input.sourceEmitFromFrame,
  schedule: compilePortableLiveFrameSchedule(snapshot, input),
  sourceFirstSequence: input.sourceFirstSequence,
})
