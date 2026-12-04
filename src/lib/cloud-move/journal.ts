import { isJsonNumber, isJsonObject, isJsonString, parseJsonValue } from '@daw-browser/shared'
import type { LocalProjectStoredValue, LocalProjectSyncStateRow } from '~/lib/local-project-db'

const PREFIX = 'cloud-move:'
const STATE_KEY = `${PREFIX}state`
const DONE_KEY = `${PREFIX}done`
const CURSOR_PREFIX = `${PREFIX}cursor:`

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

export const cloudMoveCursorRow = (phase: number, cursor: number, updatedAt: number): LocalProjectSyncStateRow => ({
  key: `${CURSOR_PREFIX}${phase}`,
  value: cursor,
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

export const readCloudMoveCursors = (rows: readonly LocalProjectSyncStateRow[]): Map<number, number> => {
  const cursors = new Map<number, number>()

  for (const row of rows) {
    if (!row.key.startsWith(CURSOR_PREFIX)) continue
    const phase = Number(row.key.slice(CURSOR_PREFIX.length))
    const cursor = parseJsonValue(row.value)

    if (Number.isInteger(phase) && isJsonNumber(cursor)) cursors.set(phase, cursor)
  }

  return cursors
}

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
