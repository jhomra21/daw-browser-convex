import { clipsFingerprint, LOCKED_INPUTS_CHANGED_MESSAGE, lockedInputsFingerprint } from '@daw-browser/control-core'
import type { ControlActionV1, ProjectSnapshotV2, RecoveryPayload, SnapshotTrackFreeze } from '@daw-browser/control'
import { effectParamsByInstanceId } from '@daw-browser/shared'
import { isFreezeAssetRow, readTrackFreezes } from '~/lib/freeze/local-track-freeze-store'
import { currentLocalEffectRows } from '~/lib/local-effects'
import { normalizeLocalAutomationEnvelopes } from '~/lib/local-automation'
import type { LocalProjectAssetRow, LocalProjectEntityRow } from '~/lib/local-project-db'
import { AUTOMATION_ROW_KIND, CLIP_ROW_KIND, TRACK_FREEZE_ROW_KIND, TRACK_ROW_KIND } from '~/lib/local-project-rows'
import { toLocalTimelineClip, toLocalTimelineTrack } from '~/lib/timeline-repository/track-row-adapter'
import { isAutomation, isClip, isTrack, valueOfKind } from './local-control-projector'

type FreezeSetAction = Extract<ControlActionV1, { kind: 'track.freeze.set' }>

type LocalRows = { entities: readonly LocalProjectEntityRow[]; assets: readonly LocalProjectAssetRow[] }

// Instrument params name their sample assets as `assetKey` string properties; JSON.stringify escapes quotes, so the pattern cannot match inside a value.
const assetKeysIn = (json: string) => [...json.matchAll(/"assetKey":("(?:[^"\\]|\\.)*")/g)]
  .flatMap(([, literal]) => literal ? [String(JSON.parse(literal))] : [])

/**
 * The two fingerprints of a local track, from its stored device rows, device automation and clips. They are computed
 * from the same rows and adapters the client reads, so a freeze rendered there matches here.
 */
export const localControlTrackFreezeFingerprints = (
  rows: LocalRows,
  trackId: string,
  render: SnapshotTrackFreeze['renderedWith'],
  bpm: number,
) => {
  const track = valueOfKind(rows.entities, TRACK_ROW_KIND, isTrack).find((entry) => entry.id === trackId)

  if (!track) return undefined
  const effects = currentLocalEffectRows(rows.entities)
  const instances = effects.filter((row) => row.targetId === trackId).map(({ effect, instanceId, index, params }) => ({ effect, instanceId, index, params }))
  const hashByAsset = new Map(rows.assets.map((asset) => [asset.id, asset.contentHash ?? '']))

  const sampleAssetHashes = Object.fromEntries([...new Set(assetKeysIn(JSON.stringify(instances)))].sort().map((assetKey) => (
    [assetKey, hashByAsset.get(assetKey) ?? ''] as const
  )))

  const clips = valueOfKind(rows.entities, CLIP_ROW_KIND, isClip).filter((clip) => clip.trackId === trackId).map(toLocalTimelineClip)

  return {
    lockedInputs: lockedInputsFingerprint({
      track: toLocalTimelineTrack(track),
      devices: { instances },
      bpm,
      automationEnvelopes: normalizeLocalAutomationEnvelopes(valueOfKind(rows.entities, AUTOMATION_ROW_KIND, isAutomation), effectParamsByInstanceId(effects)),
      sidechainSources: [],
      sampleAssetHashes,
      vst3: [],
      render: { sampleRate: render.sampleRate, tail: render.tail },
    }),
    clips: clipsFingerprint(clips, bpm),
  }
}

/**
 * Why a `track.freeze.set` cannot commit against the stored rows, or undefined when it can: the assets must be unused
 * freeze assets of this project and the locked inputs must match the track. Clip edits are legal on a frozen track, so the clips fingerprint is not compared. The planner reports missing tracks.
 */
export const localTrackFreezeSetProblem = (rows: LocalRows, action: FreezeSetAction, bpm: number) => {
  if (action.track.source !== 'persisted') return undefined
  const trackId = action.track.id
  const fingerprints = localControlTrackFreezeFingerprints(rows, trackId, action.renderedWith, bpm)

  if (!fingerprints) return undefined
  const assets = new Map(rows.assets.map((asset) => [asset.id, asset]))

  const usedElsewhere = new Set(readTrackFreezes(rows.entities.filter((row) => row.kind === TRACK_FREEZE_ROW_KIND))
    .flatMap((freeze) => freeze.trackId === trackId ? [] : freeze.segments.map((segment) => segment.assetKey)))

  for (const { asset } of action.segments) {
    const row = assets.get(asset.id)

    if (!row) return `Freeze asset ${asset.id} was not uploaded to this project.`

    if (!isFreezeAssetRow(row)) return `Segment asset ${asset.id} is not a freeze asset.`

    if (usedElsewhere.has(asset.id)) return `Freeze asset ${asset.id} is in use by another freeze.`
  }

  return fingerprints.lockedInputs === action.fingerprints.lockedInputs ? undefined : LOCKED_INPUTS_CHANGED_MESSAGE
}

export const assertLocalTrackFreezes = (rows: LocalRows, actions: readonly ControlActionV1[], bpm: number) => {
  for (const [actionIndex, action] of actions.entries()) {
    const message = action.kind === 'track.freeze.set' ? localTrackFreezeSetProblem(rows, action, bpm) : undefined

    if (message) throw { code: 'validation', message, actionIndex }
  }
}

/** The recovery of a freeze action: the record it removes, or the one a set replaces. Nothing to restore when the track had none. */
export const captureLocalTrackFreezeRecovery = (action: ControlActionV1, snapshot: ProjectSnapshotV2): RecoveryPayload | undefined => {
  if ((action.kind !== 'track.freeze.set' && action.kind !== 'track.freeze.clear') || action.track.source !== 'persisted') return undefined
  const trackId = action.track.id
  const freeze = snapshot.trackFreezes.find((entry) => entry.trackId === trackId)

  if (!freeze) return undefined

  return action.kind === 'track.freeze.set'
    ? { version: 2, kind: 'track.freeze.set', data: { trackId, freeze, replacedBy: action.freezeId } }
    : { version: 2, kind: 'track.freeze.clear', data: { trackId, freeze } }
}
