import { sha256 } from '@noble/hashes/sha2.js'
import { externalPluginEntityKind } from '@daw-browser/external-plugins'
import {
  isJsonBoolean,
  isJsonNumber,
  isJsonObject,
  isJsonString,
  isTrackChannelRole,
  isTrackKind,
  type JsonValue,
  type TrackChannelRole,
  type TrackKind,
} from '@daw-browser/shared'
import type { LocalProjectAssetRow, LocalProjectEntityRow, LocalProjectStateRow } from '~/lib/local-project-db'
import {
  AUTOMATION_ROW_KIND,
  CLIP_ROW_KIND,
  EFFECT_ROW_KIND,
  LOCATOR_ROW_KIND,
  SIDECHAIN_ROW_KIND,
  TRACK_FREEZE_ROW_KIND,
  TRACK_ROW_KIND,
} from '~/lib/local-project-rows'
import { parseLocalProjectStoredJsonValue } from '~/lib/local-control/local-control-model'
import { LOCAL_MIDI_MAPPINGS_KEY } from '~/lib/local-control/local-control-midi-mappings'

export type CloudMoveRows = {
  entities: readonly LocalProjectEntityRow[]
  assets: readonly LocalProjectAssetRow[]
  projectState: readonly LocalProjectStateRow[]
}

export type CloudMoveStepKind =
  | 'project.create'
  | 'project.settings'
  | 'master.volume'
  | 'asset.upload'
  | 'track.create'
  | 'track.layout'
  | 'clip.create'
  | 'effects.restoreChain'
  | 'master.effects'
  | 'track.mix'
  | 'sidechain.set'
  | 'automation.set'
  | 'midi.mapping'
  | 'locator.add'
  | 'freeze.set'
  | 'verify'

/** The local track row as the executor writes it: every field of a cloud track, mixer channel and routing. */
export type CloudMoveTrack = {
  id: string
  name: string
  index: number
  kind: TrackKind
  channelRole: TrackChannelRole
  color?: string
  collapsed: boolean
  volume: number
  muted: boolean
  soloed: boolean
  groupId?: string
  outputTargetId?: string
  sends: Array<{ targetId: string; amount: number; tap?: 'pre-fx' | 'pre-fader' | 'post-fader' }>
}

export type CloudMoveStep = {
  phase: number
  kind: CloudMoveStepKind
  /** Local row id the step reads; absent for project-wide steps. */
  localId?: string
  /** On `track.create` and `track.mix`: the row to write. */
  track?: CloudMoveTrack
  /**
   * Idempotency key of every write the step makes. Matches `^[A-Za-z0-9._~-]{8,128}$`, the shape the upload and control
   * writers accept, and is derived from the cloud project id and the step, so a resumed move sends the same key.
   */
  operationId: string
}

export type CloudMoveBlocker =
  | { reason: 'vst3'; trackId: string; trackName: string }
  | { reason: 'missing-audio'; clipId: string; clipName: string; trackId: string; trackName: string }

export type CloudMovePreflight = { blockers: CloudMoveBlocker[] }

const MASTER_TARGET = 'master'

const jsonObject = (row: LocalProjectEntityRow) => {
  const value = parseLocalProjectStoredJsonValue(row.value)

  return isJsonObject(value) ? value : undefined
}

const byId = <Row extends { id: string }>(left: Row, right: Row) => left.id.localeCompare(right.id)

type TrackInfo = CloudMoveTrack

const sendTaps = ['pre-fx', 'pre-fader', 'post-fader'] as const

const readSends = (value: JsonValue | undefined): TrackInfo['sends'] => (Array.isArray(value) ? value : []).flatMap((send) => {
  if (!isJsonObject(send) || !isJsonString(send.targetId) || !isJsonNumber(send.amount)) return []
  const tap = sendTaps.find((candidate) => candidate === send.tap)

  return [{ targetId: send.targetId, amount: send.amount, tap }]
})

const readTracks = (entities: readonly LocalProjectEntityRow[]): TrackInfo[] => entities.flatMap((row) => {
  if (row.kind !== TRACK_ROW_KIND) return []
  const value = jsonObject(row)

  if (!value) return []

  return [{
    id: row.id,
    name: isJsonString(value.name) ? value.name : row.id,
    index: isJsonNumber(value.index) ? value.index : 0,
    kind: isTrackKind(value.kind) ? value.kind : 'audio',
    channelRole: isTrackChannelRole(value.channelRole) ? value.channelRole : 'track',
    color: isJsonString(value.color) ? value.color : undefined,
    collapsed: isJsonBoolean(value.collapsed) ? value.collapsed : false,
    volume: isJsonNumber(value.volume) ? value.volume : 1,
    muted: isJsonBoolean(value.muted) ? value.muted : false,
    soloed: isJsonBoolean(value.soloed) ? value.soloed : false,
    groupId: isJsonString(value.groupId) ? value.groupId : undefined,
    outputTargetId: isJsonString(value.outputTargetId) ? value.outputTargetId : undefined,
    sends: readSends(value.sends),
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

  const vst3Blockers = [...vst3Targets].sort().map((trackId): CloudMoveBlocker => ({
    reason: 'vst3',
    trackId,
    trackName: names.get(trackId) ?? (trackId === MASTER_TARGET ? 'Master' : trackId),
  }))

  const readableAssets = new Set(rows.assets.filter((asset) => !asset.missing).map((asset) => asset.id))

  // A clip whose audio file is gone cannot be created in the cloud, so it stops the move instead of landing as an empty clip.
  const missingAudioBlockers = rows.entities
    .filter((row) => row.kind === CLIP_ROW_KIND)
    .sort(byId)
    .flatMap((row): CloudMoveBlocker[] => {
      const assetId = fieldOf(row, 'sourceAssetId') ?? fieldOf(row, 'sourceAssetKey')
      const trackId = fieldOf(row, 'trackId') ?? ''

      if (assetId === undefined || readableAssets.has(assetId)) return []

      return [{ reason: 'missing-audio', clipId: row.id, clipName: fieldOf(row, 'name') ?? row.id, trackId, trackName: names.get(trackId) ?? trackId }]
    })

  return { blockers: [...vst3Blockers, ...missingAudioBlockers] }
}

const operationKey = (cloudProjectId: string, kind: CloudMoveStepKind, localId: string | undefined) => (
  `mv-${Array.from(sha256(new TextEncoder().encode(`${cloudProjectId}\0${kind}\0${localId ?? ''}`)).slice(0, 20), (byte) => byte.toString(16).padStart(2, '0')).join('')}`
)

/**
 * Ordered steps of the move (phases 0-10). Pure and deterministic: the same rows and cloud id always give the same
 * steps and operation ids, whatever order the rows arrive in.
 */
export const planCloudMove = (input: { cloudProjectId: string; rows: CloudMoveRows }): CloudMoveStep[] => {
  const { cloudProjectId, rows } = input
  const steps: CloudMoveStep[] = []

  const add = (phase: number, kind: CloudMoveStepKind, localId?: string, track?: CloudMoveTrack) => {
    steps.push({ phase, kind, localId, track, operationId: operationKey(cloudProjectId, kind, localId) })
  }

  const tracks = orderTracks(readTracks(rows.entities))
  const trackOrder = new Map(tracks.map((track, position) => [track.id, position]))
  const ofKind = (kind: string) => rows.entities.filter((row) => row.kind === kind).sort(byId)
  const uploadable = rows.assets.filter((asset) => !asset.missing).sort(byId)

  add(0, 'project.create')
  add(1, 'project.settings')
  add(1, 'master.volume')

  for (const asset of uploadable) {
    if (asset.sourceKind !== 'freeze') add(2, 'asset.upload', asset.id)
  }

  for (const track of tracks) add(3, 'track.create', track.id, track)

  add(3, 'track.layout')

  const clips = ofKind(CLIP_ROW_KIND).sort((a, b) => (
    (trackOrder.get(fieldOf(a, 'trackId') ?? '') ?? Infinity) - (trackOrder.get(fieldOf(b, 'trackId') ?? '') ?? Infinity)
    || byId(a, b)
  ))

  for (const clip of clips) add(4, 'clip.create', clip.id)

  const effectTargets = new Set(ofKind(EFFECT_ROW_KIND).flatMap((row) => fieldOf(row, 'targetId') ?? []))

  // A new instrument track starts with a default synth, so an instrument track is restored even when it has no rows of its own.
  for (const track of tracks) {
    if (effectTargets.has(track.id) || track.kind === 'instrument') add(5, 'effects.restoreChain', track.id)
  }

  if (effectTargets.has(MASTER_TARGET)) add(5, 'master.effects')

  for (const track of tracks) add(6, 'track.mix', track.id, track)

  for (const route of ofKind(SIDECHAIN_ROW_KIND)) add(6, 'sidechain.set', route.id)

  for (const envelope of ofKind(AUTOMATION_ROW_KIND)) add(7, 'automation.set', envelope.id)

  const stored = rows.projectState.find((row) => row.key === LOCAL_MIDI_MAPPINGS_KEY)?.value
  const mappings = stored === undefined ? undefined : parseLocalProjectStoredJsonValue(stored)

  const mappingIds = (Array.isArray(mappings) ? mappings : []).flatMap((mapping) => (
    isJsonObject(mapping) && isJsonString(mapping.id) ? [mapping.id] : []
  ))

  for (const mappingId of mappingIds.sort()) add(8, 'midi.mapping', mappingId)

  for (const locator of ofKind(LOCATOR_ROW_KIND)) add(8, 'locator.add', locator.id)

  for (const asset of uploadable) {
    if (asset.sourceKind === 'freeze') add(9, 'asset.upload', asset.id)
  }

  for (const freeze of ofKind(TRACK_FREEZE_ROW_KIND)) add(9, 'freeze.set', freeze.id)

  add(10, 'verify')

  return steps
}
