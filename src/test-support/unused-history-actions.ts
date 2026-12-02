import type { Deps } from '~/lib/undo/exec'

const unused = () => { throw new Error('This history entry touches nothing but the project control client.') }

// For entries replayed through project control alone: any timeline action they reach is a bug in the entry.
export const unusedHistoryActions: Deps['actions'] = {
  insertLocalTrack: unused,
  removeLocalTrack: unused,
  insertLocalClip: unused,
  replaceLocalClip: unused,
  removeLocalClips: unused,
  commitClipMoves: unused,
  commitClipTiming: unused,
  commitClipAudioWarp: unused,
  commitClipFades: unused,
  commitClipMidi: unused,
  rescheduleChangedClips: unused,
  cancelTrackVolumeWrite: unused,
  cancelTrackRoutingWrite: unused,
  cancelTrackMixWrite: unused,
  applyTrackVolume: unused,
  applyTrackMixState: unused,
  applyTrackRouting: unused,
  applyTrackPatch: unused,
  applyAutomationEnvelope: unused,
}
