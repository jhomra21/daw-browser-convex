import { canonicalJson, hashRecoveryPayloadSyncV1 } from '@daw-browser/control'
import { isMixerAutomationParameter, type AutomationEnvelope } from '@daw-browser/shared'
import type { TrackFreeze } from '@daw-browser/timeline-core/track-freeze'
import type { Clip, Track } from '@daw-browser/timeline-core/types'
import { clipTimebase, secondsToBeats } from '@daw-browser/timeline-core/retempo'

// Sub-microsecond float noise must not change a fingerprint.
const roundSec = (value: number) => Math.round(value * 1e6) / 1e6
const roundOptionalSec = (value: number | undefined) => value === undefined ? undefined : roundSec(value)

const hashJson = <Value>(value: Value) => hashRecoveryPayloadSyncV1(canonicalJson(value))

export type LockedInputsFingerprintInput = {
  track: Track
  // The persisted device state of the track. Resolved sample buffers do not belong here.
  devices: {
    instances: readonly object[]
    arp?: object
    synth?: object
    instrument?: object
    // The VST3 processors of the track as persisted (order, bypass, parameter values). Absent for a track with none.
    external?: readonly object[]
  }
  bpm: number
  automationEnvelopes: readonly AutomationEnvelope[]
  sidechainSources: readonly { sourceTrackId: string; effectInstanceId: string; lockedInputsFingerprint: string }[]
  sampleAssetHashes: Readonly<Record<string, string>>
  vst3: TrackFreeze['vst3']
  render: { sampleRate: number; tail: TrackFreeze['renderedWith']['tail'] }
}

const byText = <Entry>(key: (entry: Entry) => string) => (left: Entry, right: Entry) => key(left).localeCompare(key(right))

/**
 * What a freeze bakes in and a clip edit cannot change: devices, device automation, sidechain sources,
 * instrument sample hashes, VST3 identity and state, and render settings. Mixer fields (volume, pan, mute, solo,
 * sends, output), volume and pan automation, clips, tempo and time signature are not inputs.
 */
export const lockedInputsFingerprint = (input: LockedInputsFingerprintInput): string => hashJson({
  trackKind: input.track.kind,
  devices: input.devices,
  deviceAutomation: input.automationEnvelopes
    .filter((envelope) => (
      envelope.target.kind === 'track' && envelope.target.trackId === input.track.id && !isMixerAutomationParameter(envelope.parameterId)
    ))
    .map((envelope) => ({
      targetKey: envelope.targetKey,
      parameterId: envelope.parameterId,
      enabled: envelope.enabled,
      points: envelope.points.map((point) => ({ timeBeats: secondsToBeats(point.timeSec, input.bpm), value: point.value, interpolation: point.interpolation })),
    }))
    .sort(byText((envelope) => envelope.targetKey)),
  sidechainSources: [...input.sidechainSources].sort(byText((source) => `${source.sourceTrackId}:${source.effectInstanceId}`)),
  sampleAssetHashes: input.sampleAssetHashes,
  vst3: [...input.vst3].sort(byText((processor) => processor.instanceId)),
  render: input.render,
})

/** Why a stored freeze cannot be put on a track whose locked inputs differ from the ones it was rendered with. */
export const LOCKED_INPUTS_CHANGED_MESSAGE = 'The track\'s devices changed since this freeze was rendered. Freeze the track again.'

/** Every clip field the frozen windows depend on. Name and colour are cosmetic and left out. */
export const clipsFingerprint = (clips: readonly Clip[], bpm: number): string => hashJson(
  clips
    .map((clip) => ({
      id: clip.id,
      historyRef: clip.historyRef,
      startBeats: secondsToBeats(clip.startSec, bpm),
      duration: clipTimebase(clip) === 'beats' ? secondsToBeats(clip.duration, bpm) : roundSec(clip.duration),
      leftPadBeats: clip.midi === undefined && clip.audioWarp?.enabled === true && clip.leftPadSec !== undefined
        ? secondsToBeats(clip.leftPadSec, bpm)
        : roundOptionalSec(clip.leftPadSec),
      bufferOffsetSec: roundOptionalSec(clip.bufferOffsetSec),
      sourceAssetKey: clip.sourceAssetKey,
      gain: clip.gain,
      fades: clip.fades,
      audioWarp: clip.audioWarp,
      midi: clip.midi,
      midiOffsetBeats: clip.midiOffsetBeats,
    }))
    .sort(byText((clip) => clip.id)),
)
