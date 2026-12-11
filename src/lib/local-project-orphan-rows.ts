import { externalPluginEntityKind } from '@daw-browser/external-plugins'
import { z } from 'zod'

import type { LocalProjectEntityRow, LocalProjectStoredValue } from '~/lib/local-project-db'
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

// The sample a device stores. Parsing drops every other key.
const deviceSampleSchema = z.object({
  assetKey: z.string(), url: z.string(), name: z.string().optional(), sourceKind: z.string(),
  source: z.object({ durationSec: z.number(), sampleRate: z.number(), channelCount: z.number() }),
})

const objectAt = (value: LocalProjectStoredValue | undefined) => isLocalProjectStoredObject(value) ? value : undefined

/**
 * Before Granular stored the sample it was dropped with, its zone kept the drag payload's duration and MIME type. The
 * control snapshot refuses those keys, so every save in the project failed. Returns the rows with the extra keys removed.
 */
export const planGranularSampleRepair = (rows: readonly LocalProjectEntityRow[]): LocalProjectEntityRow[] => rows.flatMap((row) => {
  const value = row.kind === EFFECT_ROW_KIND ? objectAt(row.value) : undefined
  const instrument = objectAt(value?.params)
  const granular = instrument?.kind === 'granular' ? objectAt(instrument.params) : undefined
  const zone = objectAt(granular?.zone)
  const sample = objectAt(zone?.sample)
  const clean = sample ? deviceSampleSchema.safeParse(sample) : undefined

  if (!value || !instrument || !granular || !zone || !sample || !clean?.success) return []

  if (Object.keys(sample).every((key) => key in clean.data)) return []

  return [{
    ...row,
    value: { ...value, params: { ...instrument, params: { ...granular, zone: { ...zone, sample: clean.data } } } },
  }]
})
