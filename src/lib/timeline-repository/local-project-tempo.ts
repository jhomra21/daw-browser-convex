import { bestEffort, projectLocatorSchema } from '@daw-browser/shared'
import { DEFAULT_BPM, DEFAULT_LOOP } from '@daw-browser/timeline-core/project-defaults'
import { retempoAutomationPoints, retempoClip, retempoLocators, retempoLoopRange } from '@daw-browser/timeline-core/retempo'
import { z } from 'zod'
import { notifyLocalProjectChanged } from '~/lib/local-project-changes'
import { createLocalProjectEntityRow, openLocalProjectDb, type LocalProjectStoredValue } from '~/lib/local-project-db'
import { AUTOMATION_ROW_KIND, CLIP_ROW_KIND, isLocalProjectStoredObject, LOCATOR_ROW_KIND } from '~/lib/local-project-rows'
import { noteLocalProjectStateWritten } from '~/lib/local-project-state'
import type { ProjectTempoChange, TimelineClipRow } from './types'

const bpmSchema = z.number().finite()
const loopSchema = z.object({ startSec: z.number().finite(), endSec: z.number().finite() })
const pointsSchema = z.array(z.looseObject({ id: z.string(), timeSec: z.number().finite(), value: z.number().finite(), interpolation: z.enum(['linear', 'hold']).default('linear') }))

// Every time position that follows the tempo, rewritten with the bpm row in one transaction: a failure leaves the bpm and every
// row as they were, and a reader sees the new bpm only together with its seconds. It is a system rewrite, not a user edit, so
// the frozen-track guards do not apply: a frozen track's clips and device automation move like any other.
export const setLocalProjectTempo = async (
  projectId: string,
  bpm: number,
  readClip: (value: LocalProjectStoredValue) => TimelineClipRow | null,
): Promise<ProjectTempoChange | undefined> => {
  const db = await openLocalProjectDb(projectId)
  const tx = db.transaction(['entities', 'projectState'], 'readwrite')
  const writes: Promise<unknown>[] = []

  try {
    const state = tx.objectStore('projectState')
    const entities = tx.objectStore('entities')
    const kinds = entities.index('by-kind')

    const [bpmRow, loopRow, clipRows, automationRows, locatorRows] = await Promise.all([
      state.get('bpm'),
      state.get('loop'),
      kinds.getAll(CLIP_ROW_KIND),
      kinds.getAll(AUTOMATION_ROW_KIND),
      kinds.getAll(LOCATOR_ROW_KIND),
    ])

    const fromBpm = bpmSchema.catch(DEFAULT_BPM).parse(bpmRow?.value)

    if (fromBpm === bpm) {
      await tx.done

      return undefined
    }

    const timestamp = Date.now()
    const row = (kind: string, id: string, value: LocalProjectStoredValue) => createLocalProjectEntityRow(kind, id, value, timestamp)

    const clips = clipRows.flatMap((stored) => {
      const clip = readClip(stored.value)

      return clip ? [row(CLIP_ROW_KIND, stored.id, { ...clip, ...retempoClip(clip, fromBpm, bpm), updatedAt: timestamp })] : []
    })

    const automation = automationRows.flatMap((stored) => {
      if (!isLocalProjectStoredObject(stored.value)) return []
      const points = pointsSchema.safeParse(stored.value.points)

      return points.success
        ? [row(AUTOMATION_ROW_KIND, stored.id, { ...stored.value, points: retempoAutomationPoints(points.data, fromBpm, bpm) })]
        : []
    })

    const locators = locatorRows.flatMap((stored) => {
      const locator = projectLocatorSchema.safeParse(stored.value)

      return locator.success ? retempoLocators([locator.data], fromBpm, bpm).map((moved) => row(LOCATOR_ROW_KIND, stored.id, moved)) : []
    })

    const storedLoop = loopSchema.safeParse(loopRow?.value)
    const nextLoop = { ...(isLocalProjectStoredObject(loopRow?.value) ? loopRow.value : DEFAULT_LOOP), ...retempoLoopRange(storedLoop.success ? storedLoop.data : DEFAULT_LOOP, fromBpm, bpm) }

    for (const stored of [...clips, ...automation, ...locators]) writes.push(entities.put(stored))
    writes.push(state.put({ key: 'bpm', value: bpm, updatedAt: timestamp }))
    writes.push(state.put({ key: 'loop', value: nextLoop, updatedAt: timestamp }))
    await Promise.all(writes)
    await tx.done
    noteLocalProjectStateWritten(projectId)
    notifyLocalProjectChanged(projectId)

    return { fromBpm, toBpm: bpm }
  } catch (error) {
    try {
      tx.abort()
    } catch {
      // The transaction had already finished.
    }

    bestEffort(Promise.allSettled([tx.done, ...writes]), 'the transaction is being aborted, so every request in it rejects by design')
    throw error
  }
}
