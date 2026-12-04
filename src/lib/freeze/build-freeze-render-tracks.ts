import type { ExportSampleRate } from '~/lib/export/export-settings'
import type { ExportNormalization, ExportTailPolicy, WavEncodingSettings } from '@daw-browser/audio-engine/export-fidelity'
import type { ExportFx } from '@daw-browser/audio-engine/export-mixdown'
import { isMixerAutomationParameter, type AutomationEnvelope } from '@daw-browser/shared'
import type { ExternalSidechainRoute, Track } from '@daw-browser/timeline-core/types'

export const FREEZE_RENDER_SETTINGS = {
  sampleRate: 48_000,
  channelCount: 2,
  normalization: { mode: 'none' },
  tail: { mode: 'automatic', thresholdDbfs: -60, holdSec: 1, maximumSec: 10 },
  encoding: { codec: 'pcm-f32', dither: 'none' },
} satisfies {
  sampleRate: ExportSampleRate
  channelCount: 1 | 2
  normalization: ExportNormalization
  tail: ExportTailPolicy
  encoding: WavEncodingSettings
}

/**
 * The input of a one-track mixdown that captures the track after its instrument and effects and before the
 * mixer. Volume, mute, solo, sends and routing are neutralised, and volume automation is left out so the
 * mixer stays live over the frozen file. Routes that target the track are the eligibility check's concern.
 */
export const buildFreezeRenderTracks = <Buffer>(input: {
  track: Track<Buffer>
  fx: ExportFx
  automationEnvelopes: readonly AutomationEnvelope[]
  sidechainRoutes: readonly ExternalSidechainRoute[]
}) => {
  const { track, fx } = input
  const { outputTargetId: _output, groupId: _group, ...rest } = track
  const targetFx = fx.trackFx?.[track.id]

  return {
    tracks: [{ ...rest, volume: 1, pan: 0, muted: false, soloed: false, sends: [] }] satisfies Track<Buffer>[],
    fx: {
      ...fx,
      masterFxInstances: [],
      masterVolume: 1,
      trackFx: targetFx ? { [track.id]: targetFx } : {},
    } satisfies ExportFx,
    automationEnvelopes: input.automationEnvelopes.filter((envelope) => (
      envelope.target.kind === 'track' && envelope.target.trackId === track.id && !isMixerAutomationParameter(envelope.parameterId)
    )),
    sidechainRoutes: input.sidechainRoutes.filter((route) => route.sourceTrackId === track.id),
  }
}
