import { canonicalJson } from '@daw-browser/control'
import { z } from 'zod'
import { getAutomationParameterDescriptor, parseJsonValue, type AutomationTarget, type JsonValue } from '@daw-browser/shared'
import type { TrackFreeze } from '@daw-browser/timeline-core/track-freeze'
import { createLocalProjectEntityRow, openLocalProjectDb, type LocalProjectEntityRow, type LocalProjectStoredValue } from '~/lib/local-project-db'
import { AUTOMATION_ROW_KIND, TRACK_FREEZE_ROW_KIND } from '~/lib/local-project-rows'
import type { TimelineClipRow, UpdateClipInput } from '~/lib/timeline-repository/types'
import { classifyFrozenEdit, type FrozenEdit, type FrozenEditVerdict } from '@daw-browser/control-core'
import { readTrackFreezes } from './local-track-freeze-store'
import { parseTrackFreeze } from './track-freeze-schema'

export type FrozenEditRefusalReason = Extract<FrozenEditVerdict, { outcome: 'refused' }>['reason'] | 'asset-referenced'

const refusalMessages = {
  'locked-device': 'This track is frozen. Unfreeze it to change its devices.',
  'locked-clip-setting': 'This track is frozen. Unfreeze it to change clip settings.',
  'windowless-clip': 'This track is frozen. Only copies of its own clips can be added to it.',
  'asset-referenced': 'This audio holds a frozen track. Unfreeze the track first.',
} satisfies Record<FrozenEditRefusalReason, string>

// Thrown by the local write layer; control and the UI turn it into their own refusal.
export class FrozenEditRefusedError extends Error {
  readonly reason: FrozenEditRefusalReason

  constructor(reason: FrozenEditRefusalReason) {
    super(refusalMessages[reason])
    this.name = 'FrozenEditRefusedError'
    this.reason = reason
  }
}

type Db = Awaited<ReturnType<typeof openLocalProjectDb>>

const readFreeze = async (db: Db, trackId: string) => (
  parseTrackFreeze((await db.get('entities', [TRACK_FREEZE_ROW_KIND, trackId]))?.value)
)

const requireAllowed = (verdict: FrozenEditVerdict) => {
  if (verdict.outcome === 'refused') throw new FrozenEditRefusedError(verdict.reason)
}

type EntityReader = { get: (key: [string, string]) => Promise<LocalProjectEntityRow | undefined> }

// For a writer that already holds a transaction: a second transaction opened mid-write would end the first.
export const assertTrackDevicesEditableIn = async (store: EntityReader, trackId: string) => {
  if (parseTrackFreeze((await store.get([TRACK_FREEZE_ROW_KIND, trackId]))?.value)) throw new FrozenEditRefusedError('locked-device')
}

// Queues the freeze read ahead of the caller's other requests in its own write transaction. It has no round trip of its
// own, so a project without frozen tracks keeps the timing of an unguarded write; a frozen track aborts the transaction.
export const guardTrackDevicesIn = (tx: { store: EntityReader; done: Promise<unknown>; abort: () => void }, trackId: string) => {
  tx.done.catch(() => {})

  return assertTrackDevicesEditableIn(tx.store, trackId).catch((error) => {
    tx.abort()
    throw error
  })
}

export const assertLocalTrackDevicesEditable = async (projectId: string, trackId: string) => {
  const db = await openLocalProjectDb(projectId)
  await assertTrackDevicesEditableIn({ get: (key) => db.get('entities', key) }, trackId)
}

// A track's volume envelope belongs to the mixer, which stays live over a frozen track.
export const assertLocalAutomationEditable = async (projectId: string, target: AutomationTarget, parameterId: string) => {
  if (target.kind !== 'track' || getAutomationParameterDescriptor(parameterId)?.owner === 'mixer') return
  await assertLocalTrackDevicesEditable(projectId, target.trackId)
}

const automationOwnerSchema = z.object({
  parameterId: z.string(),
  target: z.object({ kind: z.literal('track'), trackId: z.string() }),
})

export const assertLocalAutomationDeleteEditable = async (projectId: string, targetKey: string) => {
  const row = await (await openLocalProjectDb(projectId)).get('entities', [AUTOMATION_ROW_KIND, targetKey])
  const owner = automationOwnerSchema.safeParse(row?.value)

  if (owner.success) await assertLocalAutomationEditable(projectId, owner.data.target, owner.data.parameterId)
}

const storedTrackId = (value: LocalProjectStoredValue) => z.object({ trackId: z.string() }).safeParse(value).data?.trackId

// A clip moved onto a frozen track from another track has no window there.
export const assertFrozenClipMoves = async (
  projectId: string,
  moves: readonly { clipId: string; trackId: string }[],
  currentRows: readonly (LocalProjectEntityRow | undefined)[],
) => {
  const incoming = new Set(moves.flatMap((move, index) => storedTrackId(currentRows[index]?.value) === move.trackId ? [] : [move.trackId]))
  const db = await openLocalProjectDb(projectId)

  for (const trackId of incoming) {
    const freeze = await readFreeze(db, trackId)

    if (freeze) requireAllowed(classifyFrozenEdit(freeze, { kind: 'clip-move-in' }))
  }
}

const sameJson = (left: JsonValue | undefined, right: JsonValue | undefined) => canonicalJson(left ?? null) === canonicalJson(right ?? null)

const frozenEditsOfClipUpdate = (current: TimelineClipRow, input: UpdateClipInput): FrozenEdit[] => {
  const { clipId: _clipId, trackId: _trackId, name: _name, color: _color, ...settings } = input
  const timing = { startSec: settings.startSec, duration: settings.duration, leftPadSec: settings.leftPadSec, bufferOffsetSec: settings.bufferOffsetSec, midiOffsetBeats: settings.midiOffsetBeats, fades: settings.fades, audioWarp: settings.audioWarp }
  const midiChanged = settings.midi !== undefined && !sameJson(parseJsonValue(settings.midi), parseJsonValue(current.midi))

  const sourceChanged = (settings.sourceAssetKey !== undefined && settings.sourceAssetKey !== current.sourceAssetKey)
    || (settings.sourceAssetId !== undefined && settings.sourceAssetId !== current.sourceAssetId)
    || (settings.sourceKind !== undefined && settings.sourceKind !== current.sourceKind)
    || (settings.sampleUrl !== undefined && settings.sampleUrl !== current.sampleUrl)

  return [
    { kind: 'clip-timing', patch: timing, current },
    ...(settings.gain !== undefined && settings.gain !== (current.gain ?? 1) ? [{ kind: 'clip-setting', setting: 'gain' } as const] : []),
    ...(midiChanged ? [{ kind: 'clip-setting', setting: 'midi-notes' } as const] : []),
    ...(sourceChanged ? [{ kind: 'clip-setting', setting: 'source' } as const] : []),
  ]
}

export const assertFrozenClipUpdate = async (projectId: string, current: TimelineClipRow, input: UpdateClipInput) => {
  const db = await openLocalProjectDb(projectId)

  if (input.trackId && input.trackId !== current.trackId) {
    const destination = await readFreeze(db, input.trackId)

    if (destination) requireAllowed(classifyFrozenEdit(destination, { kind: 'clip-move-in' }))
  }

  const source = await readFreeze(db, current.trackId)

  if (source) for (const edit of frozenEditsOfClipUpdate(current, input)) requireAllowed(classifyFrozenEdit(source, edit))
}

// The clip and its window mapping commit together, so a clip on a frozen track never plays without audio or the reverse.
export const putGuardedClipRow = async (
  db: Db,
  row: LocalProjectEntityRow,
  clip: Pick<TimelineClipRow, 'trackId' | 'id' | 'historyRef'>,
  freezeSourceClipKey: string | undefined,
) => {
  const tx = db.transaction('entities', 'readwrite')
  const freeze = parseTrackFreeze((await tx.store.get([TRACK_FREEZE_ROW_KIND, clip.trackId]))?.value)
  const verdict = freeze ? classifyFrozenEdit(freeze, { kind: 'clip-create', freezeSourceClipKey }) : undefined

  if (freeze && verdict?.outcome === 'refused') throw new FrozenEditRefusedError(verdict.reason)

  if (freeze && verdict?.outcome === 'needs-window') {
    const windowId = freeze.clipWindowIds[verdict.sourceKey]

    if (windowId !== undefined) {
      const mapped: TrackFreeze = { ...freeze, clipWindowIds: { ...freeze.clipWindowIds, [clip.historyRef]: windowId } }
      await tx.store.put(createLocalProjectEntityRow(TRACK_FREEZE_ROW_KIND, freeze.trackId, mapped, Date.now()))
    }
  }

  await Promise.all([tx.store.put(row), tx.done])
}

export const assertLocalSidechainEditable = assertLocalTrackDevicesEditable

// A freeze asset a record names must outlive the record: deleting it would leave a track that plays silence.
export const assertLocalAssetNotFrozen = async (projectId: string, assetId: string) => {
  const rows = await (await openLocalProjectDb(projectId)).getAllFromIndex('entities', 'by-kind', TRACK_FREEZE_ROW_KIND)

  if (readTrackFreezes(rows).some((freeze) => freeze.segments.some((segment) => segment.assetKey === assetId))) {
    throw new FrozenEditRefusedError('asset-referenced')
  }
}
