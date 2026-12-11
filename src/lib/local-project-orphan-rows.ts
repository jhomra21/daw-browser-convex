import { externalPluginEntityKind } from '@daw-browser/external-plugins'
import { z } from 'zod'

import type { LocalProjectEntityRow } from '~/lib/local-project-db'
import { EFFECT_ROW_KIND, isLocalProjectStoredObject } from '~/lib/local-project-rows'

// 'master' is the only non-track target a device row can have.
const MASTER_TARGET_ID = 'master'

const isDeviceRowKind = (kind: string) => kind === EFFECT_ROW_KIND || kind === externalPluginEntityKind

/**
 * Before the fix that stopped deleteTrack and ungroupTrack from re-writing the removed track's rows, those two kinds
 * (effect, which includes instruments, and external plugin) were the only ones left behind; every other row keyed to a
 * track was deleted in the same transaction and never re-put.
 */
export const planOrphanTrackRowCleanup = (
  rows: readonly LocalProjectEntityRow[],
  trackIds: ReadonlySet<string>,
): [string, string][] => rows.flatMap((row): [string, string][] => {
  if (!isDeviceRowKind(row.kind) || !isLocalProjectStoredObject(row.value)) return []
  const targetId = z.string().safeParse(row.value.targetId)

  if (!targetId.success || targetId.data === MASTER_TARGET_ID || trackIds.has(targetId.data)) return []

  return [[row.kind, row.id]]
})
