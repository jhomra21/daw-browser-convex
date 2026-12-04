import { isJsonNumber, isJsonObject, isJsonString, parseJsonValue } from '@daw-browser/shared'
import type { LocalProjectStoredValue, LocalProjectSyncStateRow } from '~/lib/local-project-db'

const PREFIX = 'cloud-move:'
const STATE_KEY = `${PREFIX}state`
const DONE_KEY = `${PREFIX}done`
const MAP_PREFIX = `${PREFIX}map:`

/** Entities the move creates under cloud ids. Never stored as `cloud-id:` rows: those belong to backups and name the backup's cloud project. */
export type CloudMoveMappedKind = 'track' | 'clip' | 'asset'

export type CloudMoveState = {
  cloudProjectId: string
  phase: number
  startedAt: number
  name: string
}

export type CloudMoveDone = {
  cloudProjectId: string
  movedAt: number
}

/** The rows the UI needs to tell whether a move is unfinished or done; the id maps are never read by it. */
export const CLOUD_MOVE_JOURNAL_KEYS = [STATE_KEY, DONE_KEY]

export const isCloudMoveSyncStateKey = (key: string) => key.startsWith(PREFIX)

const objectValue = (value: LocalProjectStoredValue | undefined) => {
  const parsed = parseJsonValue(value)

  return isJsonObject(parsed) ? parsed : undefined
}

const rowFor = (rows: readonly LocalProjectSyncStateRow[], key: string) => rows.find((row) => row.key === key)

export const cloudMoveStateRow = (state: CloudMoveState, updatedAt: number): LocalProjectSyncStateRow => ({
  key: STATE_KEY,
  value: { ...state },
  updatedAt,
})

export const cloudMoveDoneRow = (done: CloudMoveDone, updatedAt: number): LocalProjectSyncStateRow => ({
  key: DONE_KEY,
  value: { ...done },
  updatedAt,
})

/** One local id mapped to the cloud id the move created for it. Lives under the move prefix so a backup never carries it. */
export const cloudMoveMapRow = (
  kind: CloudMoveMappedKind,
  mapping: { localId: string; cloudId: string },
  updatedAt: number,
): LocalProjectSyncStateRow => ({
  key: `${MAP_PREFIX}${kind}:${mapping.localId}`,
  value: mapping.cloudId,
  updatedAt,
})

export const readCloudMoveState = (rows: readonly LocalProjectSyncStateRow[]): CloudMoveState | undefined => {
  const value = objectValue(rowFor(rows, STATE_KEY)?.value)

  if (
    !value
    || !isJsonString(value.cloudProjectId)
    || !isJsonNumber(value.phase)
    || !isJsonNumber(value.startedAt)
    || !isJsonString(value.name)
  ) return undefined

  return { cloudProjectId: value.cloudProjectId, phase: value.phase, startedAt: value.startedAt, name: value.name }
}

export const readCloudMoveDone = (rows: readonly LocalProjectSyncStateRow[]): CloudMoveDone | undefined => {
  const value = objectValue(rowFor(rows, DONE_KEY)?.value)

  return value && isJsonString(value.cloudProjectId) && isJsonNumber(value.movedAt)
    ? { cloudProjectId: value.cloudProjectId, movedAt: value.movedAt }
    : undefined
}

export const readCloudMoveMap = (
  rows: readonly LocalProjectSyncStateRow[],
  kind: CloudMoveMappedKind,
): Map<string, string> => {
  const prefix = `${MAP_PREFIX}${kind}:`
  const cloudIds = new Map<string, string>()

  for (const row of rows) {
    const cloudId = parseJsonValue(row.value)

    if (row.key.startsWith(prefix) && isJsonString(cloudId)) cloudIds.set(row.key.slice(prefix.length), cloudId)
  }

  return cloudIds
}

/** The rows of an unfinished move: state and map. The done marker stays, as it records a move that finished. */
export const unfinishedCloudMoveKeys = (rows: readonly LocalProjectSyncStateRow[]) => (
  rows.flatMap((row) => isCloudMoveSyncStateKey(row.key) && row.key !== DONE_KEY ? [row.key] : [])
)

/** Returns the stored journal when there is one, so a retry reuses its cloud id; otherwise starts at phase 0 with a fresh id. */
export const beginCloudMove = (
  rows: readonly LocalProjectSyncStateRow[],
  start: { name: string; now: number; createCloudId: () => string },
): CloudMoveState => readCloudMoveState(rows) ?? {
  cloudProjectId: start.createCloudId(),
  phase: 0,
  startedAt: start.now,
  name: start.name,
}
