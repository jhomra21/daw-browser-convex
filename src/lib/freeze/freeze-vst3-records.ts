import type { TrackFreeze } from '@daw-browser/timeline-core/track-freeze'
import type { ExportRenderStateSnapshot } from '~/lib/desired-playback-state'

/** The plug-ins a render attached, by the identity and the state it ran them with. */
export const freezeVst3Records = (renderState: Pick<ExportRenderStateSnapshot, 'nativeExternalAttachments' | 'capturedVstStates'>): TrackFreeze['vst3'] => {
  const stateHashes = new Map((renderState.capturedVstStates ?? []).map((state) => [state.instanceId, state.sha256]))

  return (renderState.nativeExternalAttachments?.attachments ?? [])
    .filter((attachment) => !attachment.bypassed)
    .map((attachment) => ({
      instanceId: attachment.instanceId,
      pluginId: attachment.catalogIdentity.classId,
      bundleFingerprint: attachment.bundleFingerprint,
      stateSha256: stateHashes.get(attachment.instanceId),
    }))
    .sort((left, right) => left.instanceId.localeCompare(right.instanceId))
}

const sameRecord = (left: TrackFreeze['vst3'][number], right: TrackFreeze['vst3'][number]) => (
  left.instanceId === right.instanceId && left.pluginId === right.pluginId && left.bundleFingerprint === right.bundleFingerprint && left.stateSha256 === right.stateSha256
)

export const sameVst3Records = (left: TrackFreeze['vst3'], right: TrackFreeze['vst3']) => (
  left.length === right.length && left.every((record, index) => {
    const other = right[index]

    return other !== undefined && sameRecord(record, other)
  })
)
