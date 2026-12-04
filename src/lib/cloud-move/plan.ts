import { externalPluginEntityKind } from '@daw-browser/external-plugins'
import { isJsonNumber, isJsonObject, isJsonString, parseJsonValue } from '@daw-browser/shared'
import type { LocalProjectAssetRow, LocalProjectEntityRow, LocalProjectStateRow } from '~/lib/local-project-db'
import {
  AUTOMATION_ROW_KIND,
  CLIP_ROW_KIND,
  EFFECT_ROW_KIND,
  SIDECHAIN_ROW_KIND,
  TRACK_FREEZE_ROW_KIND,
  TRACK_ROW_KIND,
} from '~/lib/local-project-rows'
import { LOCAL_MIDI_MAPPINGS_KEY } from '~/lib/local-control/local-control-midi-mappings'

export type CloudMoveRows = {
  entities: readonly LocalProjectEntityRow[]
  assets: readonly LocalProjectAssetRow[]
  projectState: readonly LocalProjectStateRow[]
}

export type CloudMoveStepKind =
  | 'project.create'
  | 'project.settings'
  | 'asset.upload'
  | 'track.create'
  | 'track.group'
  | 'clip.create'
  | 'effects.restoreChain'
  | 'track.mix'
  | 'sidechain.set'
  | 'automation.set'
  | 'midi.mappings'
  | 'freeze.set'
  | 'verify'

export type CloudMoveStep = {
  phase: number
  kind: CloudMoveStepKind
  /** Local row id the step reads; absent for project-wide steps. */
  localId?: string
  operationId: string
}

export type CloudMoveBlocker = { reason: 'vst3'; trackId: string; trackName: string }

export type CloudMovePreflight = {
  blockers: CloudMoveBlocker[]
  /** Not blocking: the clips keep their missing state in the cloud project. */
  missingAssets: Array<{ id: string; name: string }>
}

const MASTER_TARGET = 'master'

const jsonObject = (row: LocalProjectEntityRow) => {
  const value = parseJsonValue(row.value)

  return isJsonObject(value) ? value : undefined
}

const byId = <Row extends { id: string }>(left: Row, right: Row) => left.id.localeCompare(right.id)

type TrackInfo = { id: string; name: string; index: number; groupId?: string }

const readTracks = (entities: readonly LocalProjectEntityRow[]): TrackInfo[] => entities.flatMap((row) => {
  if (row.kind !== TRACK_ROW_KIND) return []
  const value = jsonObject(row)

  if (!value) return []

  return [{
    id: row.id,
    name: isJsonString(value.name) ? value.name : row.id,
    index: isJsonNumber(value.index) ? value.index : 0,
    groupId: isJsonString(value.groupId) ? value.groupId : undefined,
  }]
})

// Parents first (depth in the group chain), then the stored track order.
const orderTracks = (tracks: readonly TrackInfo[]): TrackInfo[] => {
  const known = new Map(tracks.map((track) => [track.id, track]))

  const depth = (track: TrackInfo): number => {
    const seen = new Set([track.id])
    let current = track
    let result = 0

    for (;;) {
      const parent = current.groupId === undefined ? undefined : known.get(current.groupId)

      if (!parent || seen.has(parent.id)) return result
      seen.add(parent.id)
      current = parent
      result += 1
    }
  }

  return tracks
    .map((track) => ({ track, depth: depth(track) }))
    .sort((a, b) => a.depth - b.depth || a.track.index - b.track.index || byId(a.track, b.track))
    .map(({ track }) => track)
}

const fieldOf = (row: LocalProjectEntityRow, key: string) => {
  const value = jsonObject(row)?.[key]

  return isJsonString(value) ? value : undefined
}

export const preflightCloudMove = (rows: CloudMoveRows): CloudMovePreflight => {
  const names = new Map(readTracks(rows.entities).map((track) => [track.id, track.name]))
  const vst3Targets = new Set<string>()

  for (const row of rows.entities) {
    if (row.kind === externalPluginEntityKind) {
      const targetId = fieldOf(row, 'targetId')

      if (targetId !== undefined) vst3Targets.add(targetId)
    }

    if (row.kind === TRACK_FREEZE_ROW_KIND) {
      const vst3 = jsonObject(row)?.vst3

      if (Array.isArray(vst3) && vst3.length > 0) vst3Targets.add(row.id)
    }
  }

  const blockers = [...vst3Targets].sort().map((trackId): CloudMoveBlocker => ({
    reason: 'vst3',
    trackId,
    trackName: names.get(trackId) ?? (trackId === MASTER_TARGET ? 'Master' : trackId),
  }))

  const missingAssets = rows.assets
    .filter((asset) => asset.missing)
    .map((asset) => ({ id: asset.id, name: asset.name }))
    .sort(byId)

  return { blockers, missingAssets }
}

/**
 * Ordered steps of the move (phases 0-10). Pure and deterministic: the same rows and cloud id always give the same
 * steps and operation ids, whatever order the rows arrive in.
 */
export const planCloudMove = (input: { cloudProjectId: string; rows: CloudMoveRows }): CloudMoveStep[] => {
  const { cloudProjectId, rows } = input
  const op = (suffix: string) => `move:${cloudProjectId}:${suffix}`
  const steps: CloudMoveStep[] = []

  const add = (phase: number, kind: CloudMoveStepKind, localId?: string, suffix = localId ?? kind) => {
    steps.push({ phase, kind, localId, operationId: op(suffix) })
  }

  const tracks = orderTracks(readTracks(rows.entities))
  const trackOrder = new Map(tracks.map((track, position) => [track.id, position]))
  const ofKind = (kind: string) => rows.entities.filter((row) => row.kind === kind).sort(byId)
  const uploadable = rows.assets.filter((asset) => !asset.missing).sort(byId)

  add(0, 'project.create', undefined, 'project')
  add(1, 'project.settings', undefined, 'settings')

  for (const asset of uploadable) {
    if (asset.sourceKind !== 'freeze') add(2, 'asset.upload', asset.id)
  }

  for (const track of tracks) add(3, 'track.create', track.id)

  if (tracks.some((track) => track.groupId !== undefined)) add(3, 'track.group', undefined, 'groups')

  const clips = ofKind(CLIP_ROW_KIND).sort((a, b) => (
    (trackOrder.get(fieldOf(a, 'trackId') ?? '') ?? Infinity) - (trackOrder.get(fieldOf(b, 'trackId') ?? '') ?? Infinity)
    || byId(a, b)
  ))

  for (const clip of clips) add(4, 'clip.create', clip.id)

  const effectTargets = new Set(ofKind(EFFECT_ROW_KIND).flatMap((row) => fieldOf(row, 'targetId') ?? []))

  const chainTargets = [
    ...tracks.filter((track) => effectTargets.has(track.id)).map((track) => track.id),
    ...(effectTargets.has(MASTER_TARGET) ? [MASTER_TARGET] : []),
  ]

  for (const targetId of chainTargets) add(5, 'effects.restoreChain', targetId, `effects:${targetId}`)

  for (const track of tracks) add(6, 'track.mix', track.id, `mix:${track.id}`)

  for (const route of ofKind(SIDECHAIN_ROW_KIND)) add(6, 'sidechain.set', route.id)

  for (const envelope of ofKind(AUTOMATION_ROW_KIND)) add(7, 'automation.set', envelope.id, `automation:${envelope.id}`)

  const mappings = rows.projectState.find((row) => row.key === LOCAL_MIDI_MAPPINGS_KEY)?.value

  if (Array.isArray(mappings) && mappings.length > 0) add(8, 'midi.mappings', undefined, 'midi')

  for (const asset of uploadable) {
    if (asset.sourceKind === 'freeze') add(9, 'asset.upload', asset.id)
  }

  for (const freeze of ofKind(TRACK_FREEZE_ROW_KIND)) add(9, 'freeze.set', freeze.id, `freeze:${freeze.id}`)

  add(10, 'verify', undefined, 'verify')

  return steps
}
