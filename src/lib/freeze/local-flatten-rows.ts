import { isLocalProjectAssetKey, isMixerAutomationParameter, normalizeAudioWarp } from '@daw-browser/shared'
import type { TrackFreeze } from '@daw-browser/timeline-core/track-freeze'
import type { Clip } from '@daw-browser/timeline-core/types'
import { externalPluginEntityKind } from '@daw-browser/external-plugins'
import { notifyLocalProjectChanged } from '~/lib/local-project-changes'
import { createLocalProjectEntityRow, openLocalProjectDb, type LocalProjectAssetRow, type LocalProjectEntityRow } from '~/lib/local-project-db'
import { AUTOMATION_ROW_KIND, CLIP_ROW_KIND, EFFECT_ROW_KIND, isLocalProjectStoredObject, SIDECHAIN_ROW_KIND, TRACK_FREEZE_ROW_KIND, TRACK_ROW_KIND } from '~/lib/local-project-rows'
import { flushLocalTimelineWrites } from '~/lib/timeline-repository/local-timeline-repository'
import type { TrackFlattenState } from '~/lib/undo/types'
import { parseTrackFreeze } from './track-freeze-schema'

const keyOf = (row: { kind: string; id: string }) => `${row.kind}\u0000${row.id}`

// The timeline reads clips and devices through separate reloads. A MIDI clip without its instrument stops playback with an error, so
// the side that adds the instrument back tells the devices first, and the side that removes it reloads the clips first.
export type TrackFlattenOrder = 'clips-first' | 'devices-first'

// Writes one side of a Flatten: the other side's rows that this side lacks are deleted, this side's rows are put back as stored.
// A row set names its own result, so applying it twice, in either direction, ends in the same project.
export const applyTrackFlattenState = async (
  projectId: string,
  target: TrackFlattenState,
  other: TrackFlattenState,
  after: { order: TrackFlattenOrder; refreshTimeline: () => Promise<void> },
): Promise<void> => {
  await flushLocalTimelineWrites(projectId)
  const db = await openLocalProjectDb(projectId)
  // Shared plug-in state artifacts are not in the transaction: undo needs them, so a Flatten never deletes one.
  const tx = db.transaction(['entities', 'assets'], 'readwrite')
  const kept = new Set(target.rows.map(keyOf))

  try {
    await Promise.all([
      ...other.rows.filter((row) => !kept.has(keyOf(row))).map((row) => tx.objectStore('entities').delete([row.kind, row.id])),
      ...target.rows.map((row) => tx.objectStore('entities').put(row)),
      ...target.assetKinds.map(async ({ id, sourceKind, name }) => {
        const asset = await tx.objectStore('assets').get(id)

        if (asset) await tx.objectStore('assets').put({ ...asset, sourceKind, name: name ?? asset.name })
      }),
    ])
    await tx.done
  } catch (error) {
    tx.abort()
    throw error
  }

  if (after.order === 'devices-first') notifyLocalProjectChanged(projectId)
  await after.refreshTimeline()

  if (after.order === 'clips-first') notifyLocalProjectChanged(projectId)
}

// Stored rows may hold undefined fields; a history entry is JSON, so the round trip drops them the way a reload would.
const asJsonRow = (row: LocalProjectEntityRow): LocalProjectEntityRow => ({ ...row, value: JSON.parse(JSON.stringify(row.value)) })

// A kept render is listed with the project's samples, so it takes the name of the clips that play it instead of the render's file name.
const keptAssetName = (asset: LocalProjectAssetRow, clips: readonly Clip[]) => {
  const clipName = clips.find((clip) => clip.sourceAssetKey === asset.id)?.name

  return clipName ? `${clipName}.wav` : asset.name
}

const isForTrack = (row: LocalProjectEntityRow, trackId: string) => isLocalProjectStoredObject(row.value) && row.value.targetId === trackId

const isDeviceAutomationOfTrack = (row: LocalProjectEntityRow, trackId: string) => (
  isLocalProjectStoredObject(row.value)
  && isLocalProjectStoredObject(row.value.target)
  && row.value.target.kind === 'track'
  && row.value.target.trackId === trackId
  && !isMixerAutomationParameter(String(row.value.parameterId))
)

const isSidechainIntoTrack = (row: LocalProjectEntityRow, trackId: string) => isLocalProjectStoredObject(row.value) && row.value.targetTrackId === trackId

/**
 * The rows a Flatten of one track replaces, read in one transaction: clips become the frozen playback clips, the track becomes an audio
 * track, devices, instrument, arp, device automation, VST3 processors and sidechain routes into the track and the freeze record go,
 * and the freeze files turn into ordinary recordings, named after the clips that play them, so the clips may use them.
 * A Bounce of an unfrozen track passes the freeze its render made: it was never stored, so no record is removed and undo restores none.
 * `name` renames the track.
 */
const planFlatten = async (projectId: string, trackId: string, clips: readonly Clip[], options: { freeze?: TrackFreeze; name?: string }) => {
  const db = await openLocalProjectDb(projectId)
  const tx = db.transaction(['entities', 'assets'], 'readonly')
  const entities = tx.objectStore('entities').index('by-kind')

  const [trackRow, freezeRow, clipRows, effectRows, processorRows, automationRows, sidechainRows] = await Promise.all([
    tx.objectStore('entities').get([TRACK_ROW_KIND, trackId]),
    tx.objectStore('entities').get([TRACK_FREEZE_ROW_KIND, trackId]),
    entities.getAll(CLIP_ROW_KIND),
    entities.getAll(EFFECT_ROW_KIND),
    entities.getAll(externalPluginEntityKind),
    entities.getAll(AUTOMATION_ROW_KIND),
    entities.getAll(SIDECHAIN_ROW_KIND),
  ])

  const freeze = options.freeze ?? (freezeRow ? parseTrackFreeze(freezeRow.value) : undefined)

  if (!trackRow || !freeze) throw new Error('The track is not frozen.')

  const assetRows = (await Promise.all(freeze.segments.map((segment) => isLocalProjectAssetKey(segment.assetKey) ? tx.objectStore('assets').get(segment.assetKey) : undefined)))
    .flatMap((asset): LocalProjectAssetRow[] => asset ? [asset] : [])

  const ownClips = clipRows.filter((row) => isLocalProjectStoredObject(row.value) && row.value.trackId === trackId)
  const ownClipById = new Map(ownClips.map((row) => [row.id, row]))
  const timestamp = Date.now()

  const flattenedClipRows = clips.map((clip) => {
    const stored = ownClipById.get(clip.id)?.value
    const previous = isLocalProjectStoredObject(stored) ? stored : {}

    return createLocalProjectEntityRow(CLIP_ROW_KIND, clip.id, {
      id: clip.id,
      trackId,
      historyRef: clip.historyRef ?? clip.id,
      name: clip.name,
      startSec: clip.startSec,
      duration: clip.duration,
      color: clip.color,
      sourceAssetKey: clip.sourceAssetKey,
      sourceKind: 'recording',
      sourceDurationSec: clip.sourceDurationSec,
      sourceSampleRate: clip.sourceSampleRate,
      sourceChannelCount: clip.sourceChannelCount,
      bufferOffsetSec: clip.bufferOffsetSec,
      audioWarp: normalizeAudioWarp(clip.audioWarp),
      createdAt: previous.createdAt ?? timestamp,
      controlColorExplicit: previous.controlColorExplicit === true ? true : undefined,
      leftPadSec: clip.leftPadSec,
      fades: clip.fades,
      updatedAt: timestamp,
    }, timestamp)
  })

  const removed = [
    ...(freezeRow ? [freezeRow] : []),
    ...ownClips,
    ...effectRows.filter((row) => isForTrack(row, trackId)),
    ...processorRows.filter((row) => isForTrack(row, trackId)),
    ...automationRows.filter((row) => isDeviceAutomationOfTrack(row, trackId)),
    ...sidechainRows.filter((row) => isSidechainIntoTrack(row, trackId)),
  ]

  const audioTrackRow = isLocalProjectStoredObject(trackRow.value)
    ? createLocalProjectEntityRow(TRACK_ROW_KIND, trackId, { ...trackRow.value, kind: 'audio', name: options.name ?? trackRow.value.name, updatedAt: timestamp }, timestamp)
    : trackRow

  const before: TrackFlattenState = {
    rows: [trackRow, ...removed].map(asJsonRow),
    assetKinds: assetRows.map((asset) => ({ id: asset.id, sourceKind: asset.sourceKind ?? 'freeze', name: asset.name })),
  }

  const after: TrackFlattenState = {
    rows: [audioTrackRow, ...flattenedClipRows].map(asJsonRow),
    assetKinds: assetRows.map((asset) => ({ id: asset.id, sourceKind: 'recording', name: keptAssetName(asset, clips) })),
  }

  return { before, after }
}

/** Flattens the stored track and returns both sides of the change, for the history entry. */
export const flattenLocalTrack = async (projectId: string, trackId: string, clips: readonly Clip[], refreshTimeline: () => Promise<void>, options: { freeze?: TrackFreeze; name?: string } = {}) => {
  await flushLocalTimelineWrites(projectId)
  const change = await planFlatten(projectId, trackId, clips, options)

  await applyTrackFlattenState(projectId, change.after, change.before, { order: 'clips-first', refreshTimeline })

  return change
}
