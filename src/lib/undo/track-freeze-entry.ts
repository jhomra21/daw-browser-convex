import { readControlErrorV1, type ControlActionV1 } from '@daw-browser/control'
import { clipsFingerprint, LOCKED_INPUTS_CHANGED_MESSAGE } from '@daw-browser/control-core'
import { buildLocalClip } from '~/lib/clip-create'
import { trackFreezeClipKey, type TrackFreeze } from '@daw-browser/timeline-core/track-freeze'
import type { Track } from '@daw-browser/timeline-core/types'
import { readLocalFrozenTrackFingerprints } from '~/lib/freeze/local-track-freeze-fingerprints'
import { clearLocalTrackFreeze, setLocalTrackFreeze } from '~/lib/freeze/local-track-freeze-store'
import { commitProjectAction } from '~/lib/project-control-commit'
import type { Deps } from './exec'
import { isLocalHistoryProject } from './history-persistence'
import { resolveTrackId, type HistoryRefIndex } from './refs'
import type { HistoryEntry, TrackFreezeHistoryEntry } from './types'

type PersistedRef = Extract<Extract<ControlActionV1, { kind: 'track.freeze.clear' }>['track'], { source: 'persisted' }>

const persistedRef = (id: string): PersistedRef => ({ source: 'persisted', id })

// The record's clip keys are history refs; the action names clips by ID.
const freezeAction = (target: TrackFreeze | null, trackId: Track['id'], clipIdByKey: ReadonlyMap<string, string>): ControlActionV1 => {
  if (target === null) return { kind: 'track.freeze.clear', track: persistedRef(trackId) }

  return {
    kind: 'track.freeze.set',
    track: persistedRef(trackId),
    freezeId: target.id,
    segments: target.segments.map(({ assetKey, ...segment }) => ({ ...segment, asset: persistedRef(assetKey) })),
    windows: target.windows,
    clipWindowIds: Object.fromEntries(Object.entries(target.clipWindowIds).flatMap(([clipKey, windowId]) => {
      const clipId = clipIdByKey.get(clipKey)

      return clipId === undefined ? [] : [[clipId, windowId]]
    })),
    renderedBpm: target.renderedBpm,
    renderedWith: target.renderedWith,
    fingerprints: { lockedInputs: target.lockedInputsFingerprint, clips: target.clipsFingerprintAtFreeze },
  }
}

// Writing the record a direction names makes a replay idempotent: undo twice or redo twice ends in the same state.
// The record's own track id is replaced by the track the ref resolves to now, so a recreated track keeps its freeze.
// A cloud project replays through project control; the freeze's assets stay in the project, so the same files play again.
export const applyTrackFreezeEntry = async (
  entry: TrackFreezeHistoryEntry,
  deps: Deps,
  direction: 'undo' | 'redo',
  context: { refIndex: HistoryRefIndex },
) => {
  const trackId = resolveTrackId(context.refIndex, entry.data.trackRef)

  if (!trackId) throw new Error('Track not found for track-freeze history entry')

  const target: TrackFreeze | null = direction === 'undo' ? entry.data.before : entry.data.after
  const track = deps.getTracks().find((candidate) => candidate.id === trackId)

  if (isLocalHistoryProject(deps)) {
    if (target === null) {
      await clearLocalTrackFreeze(deps.projectId, trackId)

      return
    }

    // Clip edits are legal on a frozen track, but changed devices would make the stored audio wrong. The cloud path checks the same on the server.
    if (!track) throw new Error('Track not found for track-freeze history entry')

    if ((await readLocalFrozenTrackFingerprints(deps.projectId, track)).lockedInputsFingerprint !== target.lockedInputsFingerprint) {
      throw new Error(LOCKED_INPUTS_CHANGED_MESSAGE)
    }

    await setLocalTrackFreeze(deps.projectId, { ...target, trackId })

    return
  }

  const control = deps.controlClient

  if (!control) throw new Error('Control client is unavailable for track freeze history.')

  if (!track) throw new Error('Track not found for track-freeze history entry')
  await commitProjectAction(control, deps.projectId, () => freezeAction(target, track.id, new Map(track.clips.map((clip) => [trackFreezeClipKey(clip), clip.id]))))
}

// Undo of a track delete: the delete dropped the freeze row, so the record goes back on the recreated track. `clipIdByKey` names the
// recreated clips by the keys the record uses. A cloud freeze's files outlive the delete; when they were removed meanwhile, or the
// devices no longer match, the control preview refuses and the track comes back unfrozen, because a freeze with no audio plays silence.
export const restoreDeletedTrackFreeze = async (
  entry: Extract<HistoryEntry, { type: 'track-delete' }>,
  deps: Deps,
  trackId: Track['id'],
  clipIdByKey: ReadonlyMap<string, string>,
) => {
  const { freeze } = entry.data

  if (!freeze) return

  if (isLocalHistoryProject(deps)) {
    await setLocalTrackFreeze(deps.projectId, { ...freeze, trackId })

    return
  }

  const control = deps.controlClient

  if (!control) throw new Error('Control client is unavailable for track freeze history.')

  // The restored clips are new rows, and the clips fingerprint covers their ids: the delete is not an edit of the clips.
  const clips = entry.data.clips.flatMap((clip) => {
    const id = clipIdByKey.get(clip.clipRef)

    return id === undefined ? [] : [{ ...buildLocalClip({ id, clip }), historyRef: clip.clipRef }]
  })

  try {
    const snapshot = await control.snapshotV2()

    await commitProjectAction(control, deps.projectId, () => freezeAction({ ...freeze, clipsFingerprintAtFreeze: clipsFingerprint(clips, snapshot.project.tempoBpm) }, trackId, clipIdByKey))
  } catch (error) {
    if (readControlErrorV1(error)?.code !== 'validation') throw error
  }
}
