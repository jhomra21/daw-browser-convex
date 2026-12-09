import type { FunctionReturnType } from 'convex/server'
import { createSignal, type Accessor, type Setter } from 'solid-js'

import { buildClipCreateSnapshot, buildCreatedClipSelection, createProjectedClips, createProjectedLocalClips, pushClipCreateHistory, type BatchClipCreateItem } from '~/lib/clip-create'
import type { ClipBuffers } from '~/lib/clip-buffer-cache'
import { getTrackDeleteConflictMessage } from '~/lib/delete-conflict-messages'
import { collectTrackDescendantIds, isLocalId, type AutomationEnvelope } from '@daw-browser/shared'
import type { OptimisticGrantScope } from '~/lib/optimistic-grant-scope'
import { buildSharedClipCreateManyOperation, publishSharedTimelineOperation } from '~/lib/shared-timeline-operations-api'
import { isClipCompatibleWithTrack } from '@daw-browser/timeline-core/track-routing'
import { loadTrackEffectSnapshot } from '~/lib/track-state-snapshot'
import { buildTrackDeleteMutationInput } from '~/lib/track-mutation-args'
import { createProjectControlClient, isProjectControlError, isProjectControlRevisionConflict } from '~/lib/project-control-client'
import type { ControlActionV1, ControlCommitRequestV1 } from '@daw-browser/control'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'
import { commitTimelineSplit } from '~/lib/timeline-split-commit'
import { planMidiConsolidate } from '~/lib/timeline-consolidate'
import { commitTimelineConsolidate } from '~/lib/timeline-consolidate-commit'
import { createSplitGate, planTimelineSplit, timelineSplitTarget, type PlannedClipSplit, type SplitTarget } from '~/lib/timeline-split'
import { createTimelineClipWriteAdapter } from '~/lib/timeline-clip-write-adapter'
import { createTimelineAutomationWriteAdapter } from '~/lib/timeline-automation-write-adapter'
import { createTimelineSectionClipboard, type TimelineSectionClipboard } from '~/lib/timeline-section-clipboard'
import { flushMidiProjectWrites } from '~/lib/midi/editor-persistence'
import { frozenRefusalOf } from '~/lib/freeze/frozen-edit-refusal'
import { consolidateRefusals } from '@daw-browser/timeline-core/consolidate-midi'
import { trackFreezeClipKey } from '@daw-browser/timeline-core/track-freeze'
import {
  buildAutomationFragment,
  buildSectionClipFragments,
  pasteAutomationFragment,
  type SectionAutomationFragment,
} from '~/lib/timeline-section-edit'
import { calcNonOverlapStart, calcNonOverlapStartGridAligned } from '~/lib/timeline-utils'
import { buildAutomationEnvelopeHistoryEntry, buildClipDeleteHistoryEntry, buildControlRangeDeleteHistoryEntry, buildTrackDeleteHistoryEntry } from '~/lib/undo/builders'
import { RECORDING_TARGET_LOCKED_BADGE, type RecordingTargetLock } from '~/lib/track-recording-target'
import { getTrackHistoryRef } from '~/lib/undo/refs'
import type { HistoryEntry } from '~/lib/undo/types'
import type { Clip, ExternalSidechainRoute, SelectedClip, TimeSignature, Track } from '@daw-browser/timeline-core/types'
import type { RuntimeClip, RuntimeTrack } from '~/lib/timeline-runtime-types'
import type { convexApi, convexClient } from '~/lib/convex'

import type { TimelineSelectionController } from '~/lib/timeline-selection'
import { createInsertMidiClipAction } from './create-insert-midi-clip'
import { userFacingError } from '~/lib/user-facing-error'

type ConvexClientType = typeof convexClient

type ConvexApiType = typeof convexApi

type TrackDeleteResult = FunctionReturnType<ConvexApiType['tracks']['remove']>

const isString = (cause: unknown): cause is string => typeof cause === 'string'

type TimelineClipActionsOptions = {
  tracks: Accessor<RuntimeTrack[]>
  insertLocalClip: (trackId: Track['id'], clip: RuntimeClip) => void
  removeLocalClips: (clipIds: Iterable<string>) => void
  commitClipTiming: (clipId: string, patch: { startSec: number; duration: number; leftPadSec?: number; bufferOffsetSec?: number; midiOffsetBeats?: number; fades?: Clip['fades'] }) => void
  commitClipAudioWarp: (clipId: string, audioWarp: Clip['audioWarp']) => void
  removeLocalTrack: (trackId: Track['id']) => void
  canWriteClip: (clipId: string) => boolean
  canWriteTrack: (trackId: string) => boolean
  canEditClip?: (clipId: string) => boolean
  selection: TimelineSelectionController
  setPendingDeleteTrackId: Setter<Track['id'] | null>
  setConfirmOpen: Setter<boolean>
  projectId: Accessor<string | undefined>
  userId: Accessor<string | undefined>
  convexClient: ConvexClientType
  convexApi: ConvexApiType
  audioBufferCache: ClipBuffers
  bpm: Accessor<number>
  timeSignature: Accessor<TimeSignature>
  playheadSec: Accessor<number>
  gridEnabled: Accessor<boolean>
  gridDenominator: Accessor<number>
  historyPush: (entry: HistoryEntry, mergeKey?: string, mergeWindowMs?: number) => void
  automationEnvelopes: Accessor<AutomationEnvelope[]>
  sidechainRoutes: Accessor<ExternalSidechainRoute[]>
  applyAutomationEnvelope: (envelope: AutomationEnvelope | undefined, targetKey: string) => void
  grantClipWrites?: (clipIds: Iterable<string>, scope?: OptimisticGrantScope | null) => void
  recordingTargetLock?: RecordingTargetLock
  notify: (title: string, message: string) => void
}

type TimelineClipActionsHandlers = {
  onClipPointerUp: (trackId: Track['id'], clipId: string, event: PointerEvent) => void
  deleteSelectedClips: () => Promise<void>
  duplicateSelectedClips: () => Promise<void>
  duplicateTimelineSelection: () => Promise<void>
  splitTimelineSelection: () => Promise<void>
  consolidateTimelineSelection: () => Promise<void>
  consolidateCommand: () => { enabled: boolean; reason: string | undefined; run: () => void }
  insertMidiClip: () => Promise<void>
  splitClipAtInsertMarker: (clipId: string) => Promise<void>
  canSplitTimelineSelection: () => boolean
  canSplitClipAtInsertMarker: (clipId: string) => boolean
  deleteTimelineSelection: () => Promise<void>
  copyTimelineSelection: () => boolean
  pasteTimelineSelection: () => boolean
  performDeleteTrack: (trackId: Track['id']) => Promise<void>
  requestDeleteTrack: (trackId: Track['id']) => void
  hasWritableSelectedClips: () => boolean
  hasWritableClips: () => boolean
  selectAllTimelineClips: () => void
  hasTimelineClipboard: Accessor<boolean>
}

const buildSectionHistoryEntry = (projectId: string, entries: HistoryEntry[], basisTempoBpm?: number): HistoryEntry | null => (
  entries.length > 0 ? { type: 'section-edit', projectId, basisTempoBpm, data: { entries } } : null
)

export function useTimelineClipActions(options: TimelineClipActionsOptions): TimelineClipActionsHandlers {
  const {
    tracks,
    insertLocalClip,
    removeLocalClips,
    removeLocalTrack,
    commitClipTiming,
    canWriteClip,
    canWriteTrack,
    canEditClip,
    selection,
    setPendingDeleteTrackId,
    setConfirmOpen,
    projectId,
    userId,
    convexClient,
    convexApi,
    audioBufferCache,
    bpm,
    timeSignature,
    playheadSec,
    gridEnabled,
    gridDenominator,
    historyPush,
    automationEnvelopes,
    sidechainRoutes,
    applyAutomationEnvelope,
    grantClipWrites,
    recordingTargetLock,
    notify,
  } = options

  const sectionClipboard = createTimelineSectionClipboard()

  const insertMidiClip = createInsertMidiClipAction({
    project: { id: projectId, userId },
    timeline: { tracks, bpm, timeSignature, selection, canWriteTrack },
    clips: {
      insertLocalClip,
      removeLocalClips,
      audioBufferCache: audioBufferCache.writer,
      grantClipWrites,
    },
    historyPush,
    notify,
  })

  // A write a frozen track refuses is told to the user; any other failure stays an error.
  const refuseFrozenEdit = (title: string) => (error: Error): undefined => {
    const message = frozenRefusalOf(error)

    if (!message) throw error
    notify(title, message)
  }

  // A server refusal reaches the client inside the HTTP error text, so it is found by its message.
  const refuseConsolidate = (error: Error): undefined => {
    const message = Object.values(consolidateRefusals).find((refusal) => error.message.includes(refusal)) ?? frozenRefusalOf(error)

    if (!message) throw error
    notify('Consolidate refused', message)
  }

  const onClipPointerUp = (trackId: Track['id'], clipId: string, event: PointerEvent) => {
    event.stopPropagation()

    if (event.shiftKey && selection.rangeSelection()) return

    if (!event.shiftKey) {
      selection.selectPrimaryClip({ trackId, clipId })

      return
    }

    selection.appendClipToSelection({ trackId, clipId })
  }

  const getWritableSelectedClipIds = (selectedIds: Set<string>) => new Set(
    Array.from(selectedIds).filter((clipId) => canWriteClip(clipId) && (!canEditClip || canEditClip(clipId))),
  )

  const selectedClipIds = selection.selectedClipIds

  const showTrackDeleteFailure = (result: TrackDeleteResult | null) => {
    if (result?.status === 'conflict') {
      notify('Track delete blocked', getTrackDeleteConflictMessage(result.reason))

      return
    }

    notify('Track delete failed', 'This track could not be deleted.')
  }

  const collectTrackDeleteIds = (snapshot: readonly RuntimeTrack[], trackId: Track['id']) => {
    const deletedTrackIds = collectTrackDescendantIds(snapshot, trackId)
    deletedTrackIds.add(trackId)

    return deletedTrackIds
  }

  const deleteSelectedClips = async () => {
    const selectedIds = selectedClipIds()

    if (selectedIds.size === 0) return
    const writableSelectedIds = getWritableSelectedClipIds(selectedIds)

    if (writableSelectedIds.size === 0) return

    const rid = projectId()
    const uid = userId()

    if (!rid || (!isLocalId('project', rid) && !uid)) return
    await flushMidiProjectWrites(rid)
    const snapshot = tracks()

    const reconcileSelectionAfterDelete = (removedIds: Set<string>) => {
      const remainingSelectedIds = new Set(Array.from(selectedIds).filter((clipId) => !removedIds.has(clipId)))

      const nextPrimary: SelectedClip = (() => {
        if (remainingSelectedIds.size === 0) return null

        for (const track of snapshot) {
          const clip = track.clips.find((entry) => remainingSelectedIds.has(entry.id))

          if (clip) return { trackId: track.id, clipId: clip.id }
        }

        return null
      })()

      selection.setSelectedClip(nextPrimary)
      selection.setSelectedClipIds(remainingSelectedIds)

      if (nextPrimary) {
        selection.setSelectedTrackId(nextPrimary.trackId)
        selection.setSelectedFXTarget(nextPrimary.trackId)
      }
    }

    const deletion = await createTimelineClipWriteAdapter({ projectId: rid, userId: uid }).deleteClips(Array.from(writableSelectedIds))
    const removedIds = deletion.removedIds

    if (removedIds.size === 0) return

    try {
      const entry = buildClipDeleteHistoryEntry({
        projectId: rid, tracks: snapshot, clipIds: removedIds,
        recoveryIdsByClipId: deletion.recoveryIdsByClipId,
        recoveryOperationId: deletion.recoveryOperationId,
      })

      if (entry.data.items.length > 0) historyPush(entry)
    } catch {}

    removeLocalClips(removedIds)
    reconcileSelectionAfterDelete(removedIds)
  }

  const duplicateSelectedClips = async () => {
    const selectedIds = selectedClipIds()

    if (selectedIds.size === 0) return
    const writableSelectedIds = getWritableSelectedClipIds(selectedIds)

    if (writableSelectedIds.size === 0) return

    const tsSnapshot = tracks()
    const byTrack = new Map<Track['id'], { track: RuntimeTrack; clips: RuntimeClip[] }>()

    for (const track of tsSnapshot) {
      const selected = track.clips.filter(clip => writableSelectedIds.has(clip.id))

      if (selected.length > 0) byTrack.set(track.id, { track, clips: selected })
    }

    const pending: BatchClipCreateItem[] = []

    for (const [trackId, { track, clips: clipsToDup }] of byTrack.entries()) {
      const sorted = clipsToDup.slice().sort((left, right) => left.startSec - right.startSec)
      const groupStart = Math.min(...sorted.map(clip => clip.startSec))
      const groupEnd = Math.max(...sorted.map(clip => clip.startSec + clip.duration))
      const baseStart = groupEnd + 0.0001
      const simulatedClips = track.clips.map(clip => ({ ...clip }))

      for (const clip of sorted) {
        if (!isClipCompatibleWithTrack(track, clip)) continue
        const offset = clip.startSec - groupStart
        const desiredStart = baseStart + offset

        const safeStart = gridEnabled()
          ? calcNonOverlapStartGridAligned(simulatedClips, null, desiredStart, clip.duration, bpm(), gridDenominator())
          : calcNonOverlapStart(simulatedClips, null, desiredStart, clip.duration)

        pending.push({
          trackId,
          freezeSourceClipKey: trackFreezeClipKey(clip),
          buffer: clip.buffer ?? audioBufferCache.getBuffer(clip.id) ?? null,
          clip: {
            ...buildClipCreateSnapshot(clip, { preserveHistoryRef: false }),
            startSec: safeStart,
          },
        })
        simulatedClips.push({ ...clip, startSec: safeStart })
      }
    }

    const rid = projectId()

    if (rid && isLocalId('project', rid) && pending.length > 0) {
      const created = await createProjectedLocalClips({
        projectId: rid,
        items: pending,
        insertLocalClip,
        removeLocalClips,
        audioBufferCache: audioBufferCache.writer,
        canProject: () => projectId() === rid,
      }).catch(refuseFrozenEdit('Duplicate refused'))

      if (!created) return
      const nextSelection = buildCreatedClipSelection(created)

      if (nextSelection) {
        selection.selectClipGroup(nextSelection)
      }

      for (const item of created) {
        pushClipCreateHistory({
          historyPush,
          projectId: rid,
          trackId: item.trackId,
          trackRef: getTrackHistoryRef(tsSnapshot.find((entry) => entry.id === item.trackId)),
          clipId: item.clipId,
          clip: item.clip,
        })
      }

      return
    }

    const uid = userId()

    if (!rid || !uid || pending.length === 0) return

    const basisTempoBpm = bpm()

    const created = await createProjectedClips({
      projectId: rid,
      items: pending,
      basisTempoBpm,
      createMany: async (items, operationId) => {
        const result = await publishSharedTimelineOperation(rid, buildSharedClipCreateManyOperation({
          items,
        }, operationId))

        return Array.isArray(result) ? result.map((item) => isString(item) ? item : null) : []
      },
      insertLocalClip,
      audioBufferCache: audioBufferCache.writer,
      grantClipWrites,
      grantScope: { projectId: rid, userId: uid },
    }).catch(refuseFrozenEdit('Duplicate refused'))

    if (!created) return

    for (const item of created) {
      pushClipCreateHistory({
        historyPush,
        projectId: rid,
        trackId: item.trackId,
        trackRef: getTrackHistoryRef(tsSnapshot.find((entry) => entry.id === item.trackId)),
        clipId: item.clipId,
        clip: item.clip,
        basisTempoBpm,
      })
    }

    const nextSelection = buildCreatedClipSelection(created)

    if (nextSelection) {
      selection.selectClipGroup(nextSelection)
    }
  }

  const splitGate = createSplitGate()

  const splitPlan = (target: SplitTarget) => planTimelineSplit({
    tracks: tracks(),
    bpm: bpm(),
    canSplitClip: (clipId) => canWriteClip(clipId) && (!canEditClip || canEditClip(clipId)),
    target,
  })

  const timelineSplitPlan = () => splitPlan(timelineSplitTarget(selection.rangeSelection(), selection.insertMarker()))

  const clipSplitPlan = (clipId: string) => splitPlan({ cuts: [selection.insertMarker().sec], clipId })

  const splitClips = async (plan: PlannedClipSplit[]) => {
    const rid = projectId()

    if (!rid || plan.length === 0) return
    const release = splitGate.claim(plan)

    if (!release) return

    const split = await commitTimelineSplit({
      projectId: rid,
      userId: userId(),
      basisTempoBpm: bpm(),
      plan,
      insertLocalClip,
      removeLocalClips,
      commitClipTiming,
      audioBufferCache: audioBufferCache.writer,
      bufferOf: (clip) => clip.buffer ?? audioBufferCache.getBuffer(clip.id) ?? null,
      grantClipWrites,
    }).catch(refuseFrozenEdit('Split refused')).finally(release)

    if (!split) return

    // A cloud split the outbox still holds has no entry yet; the outbox pushes it when the server applies the split.
    if (split.entry) historyPush(split.entry)
    const nextSelection = buildCreatedClipSelection(split.created)

    if (nextSelection) selection.selectClipGroup(nextSelection)
  }

  const splitTimelineSelection = () => splitClips(timelineSplitPlan())

  const splitClipAtInsertMarker = (clipId: string) => splitClips(clipSplitPlan(clipId))

  const consolidating = new Set<string>()

  const consolidatePlan = () => planMidiConsolidate({
    tracks: tracks(),
    bpm: bpm(),
    canEditClip: (clipId) => canWriteClip(clipId) && (!canEditClip || canEditClip(clipId)),
    selectedClipIds: selection.selectedClipIds(),
    range: selection.rangeSelection(),
  })

  const consolidateTimelineSelection = async () => {
    const rid = projectId()
    const uid = userId()

    if (!rid || (!isLocalId('project', rid) && !uid)) return
    // A piano roll edit still in flight must be in the merged clip.
    await flushMidiProjectWrites(rid)
    const { plan, reason } = consolidatePlan()

    if (reason) {
      notify('Consolidate refused', reason)

      return
    }

    const sourceIds = plan.flatMap((planned) => planned.sources.map((clip) => clip.id))

    // A clip takes one consolidate at a time: a second command planned against the same sources would merge them again.
    if (sourceIds.length === 0 || sourceIds.some((clipId) => consolidating.has(clipId))) return

    for (const clipId of sourceIds) consolidating.add(clipId)

    const consolidated = await commitTimelineConsolidate({
      projectId: rid,
      userId: uid,
      basisTempoBpm: bpm(),
      tracks: tracks(),
      plan,
      insertLocalClip,
      removeLocalClips,
      audioBufferCache: audioBufferCache.writer,
      grantClipWrites,
    }).catch(refuseConsolidate).finally(() => {
      for (const clipId of sourceIds) consolidating.delete(clipId)
    })

    if (!consolidated) return
    historyPush(consolidated.entry)
    const nextSelection = buildCreatedClipSelection(consolidated.consolidated)

    if (nextSelection) selection.selectClipGroup(nextSelection)
  }

  const consolidateCommand = () => {
    const { plan, reason } = consolidatePlan()

    return { enabled: reason === undefined && plan.length > 0, reason, run: () => { void consolidateTimelineSelection() } }
  }

  const rangeAutomationFragments = (trackIds: Track['id'][], range: { startSec: number; endSec: number }) => {
    const selectedTrackIds = new Set(trackIds)

    return automationEnvelopes().flatMap((envelope): SectionAutomationFragment[] => {
      if (envelope.target.kind !== 'track' || !selectedTrackIds.has(envelope.target.trackId)) return []
      const fragment = buildAutomationFragment(envelope, range)

      return fragment ? [fragment] : []
    })
  }

  const buildTimelineSectionClipboard = (range: NonNullable<ReturnType<TimelineSelectionController['rangeSelection']>>) => ({
    durationSec: range.endSec - range.startSec,
    trackIds: range.trackIds,
    clips: buildSectionClipFragments({
      tracks: tracks(),
      section: { range, trackIds: range.trackIds },
      bpm: bpm(),
    }),
    automation: rangeAutomationFragments(range.trackIds, range),
  })

  const [hasTimelineClipboard, setHasTimelineClipboard] = createSignal(false)

  const writeTimelineClipboard = (clipboard: TimelineSectionClipboard) => {
    sectionClipboard.write(clipboard)
    setHasTimelineClipboard(true)

    return true
  }

  // Clips copy as a bounding range of their own. Only the selected clips enter the fragments, so neighbours inside the box stay out.
  const buildSelectedClipsClipboard = (clipIds: Set<string>): TimelineSectionClipboard => {
    const selectedTracks = tracks().flatMap((track) => {
      const clips = track.clips.filter((clip) => clipIds.has(clip.id))

      return clips.length > 0 ? [{ ...track, clips }] : []
    })

    const startSec = Math.min(...selectedTracks.flatMap((track) => track.clips.map((clip) => clip.startSec)))
    const endSec = Math.max(...selectedTracks.flatMap((track) => track.clips.map((clip) => clip.startSec + clip.duration)))
    const trackIds = selectedTracks.map((track) => track.id)

    return {
      durationSec: endSec - startSec,
      trackIds,
      clips: buildSectionClipFragments({ tracks: selectedTracks, section: { range: { startSec, endSec }, trackIds }, bpm: bpm() }),
      automation: [],
    }
  }

  const copyTimelineSelection = () => {
    const range = selection.rangeSelection()

    if (range) return writeTimelineClipboard(buildTimelineSectionClipboard(range))
    const clipIds = getWritableSelectedClipIds(selectedClipIds())

    if (clipIds.size === 0) return false

    return writeTimelineClipboard(buildSelectedClipsClipboard(clipIds))
  }

  const writableTimelineClipEntries = () => {
    const entries = tracks().flatMap((track) => track.clips.map((clip) => ({ trackId: track.id, clipId: clip.id })))
    const writableIds = getWritableSelectedClipIds(new Set(entries.map((entry) => entry.clipId)))

    return entries.filter((entry) => writableIds.has(entry.clipId))
  }

  const selectAllTimelineClips = () => {
    const entries = writableTimelineClipEntries()
    const first = entries[0]

    if (!first) return
    selection.selectClipGroup({
      trackId: first.trackId,
      clipIds: entries.map((entry) => entry.clipId),
      primaryClipId: first.clipId,
    })
  }

const pasteTimelineSectionAt = async (clipboard: TimelineSectionClipboard | null, destinationStartSec: number) => {
    const rid = projectId()

    if (!clipboard || !rid) return
    const historyEntries: HistoryEntry[] = []

    const pending: BatchClipCreateItem[] = clipboard.clips.map((fragment) => ({
      trackId: fragment.targetTrackId,
      freezeSourceClipKey: fragment.freezeSourceClipKey,
      buffer: fragment.buffer,
      clip: {
        ...fragment.clip,
        startSec: destinationStartSec + fragment.startOffsetSec,
      },
    }))

    const tsSnapshot = tracks()
    let created: Array<{ trackId: Track['id']; clipId: string; clip: BatchClipCreateItem['clip'] }> = []
    const uid = userId()
    // The clips, the automation and the undo entry of one paste name the same tempo.
    const basisTempoBpm = bpm()

    if (isLocalId('project', rid)) {
      const local = await createProjectedLocalClips({
        projectId: rid,
        items: pending,
        insertLocalClip,
        removeLocalClips,
        audioBufferCache: audioBufferCache.writer,
        canProject: () => projectId() === rid,
      }).catch(refuseFrozenEdit('Paste refused'))

      if (!local) return
      created = local
    } else if (uid) {
      const cloud = await createProjectedClips({
        projectId: rid,
        items: pending,
        basisTempoBpm,
        createMany: async (items, operationId) => {
          const result = await publishSharedTimelineOperation(rid, buildSharedClipCreateManyOperation({
            items,
          }, operationId))

          return Array.isArray(result) ? result.map((item) => isString(item) ? item : null) : []
        },
        insertLocalClip,
        audioBufferCache: audioBufferCache.writer,
        grantClipWrites,
        grantScope: { projectId: rid, userId: uid },
      }).catch(refuseFrozenEdit('Paste refused'))

      if (!cloud) return
      created = cloud
    }

    for (const item of created) {
      const trackRef = getTrackHistoryRef(tsSnapshot.find((entry) => entry.id === item.trackId))
      historyEntries.push({
        type: 'clip-create',
        projectId: rid,
        data: {
          trackRef,
          clip: {
            clipRef: String(item.clip.historyRef ?? item.clipId),
            currentId: item.clipId,
            ...item.clip,
          },
        },
      })
    }

    // The clips took time to create; the envelopes read now are at the tempo of now, so the points the paste leaves alone are not converted.
    const automationBasisTempoBpm = bpm()
    const automationWriter = createTimelineAutomationWriteAdapter({ projectId: rid, userId: uid, basisTempoBpm: automationBasisTempoBpm })
    const envelopesByTargetKey = new Map(automationEnvelopes().map((envelope) => [envelope.targetKey, envelope]))
    const updatedAt = Date.now()

    for (const fragment of clipboard.automation) {
      const existing = envelopesByTargetKey.get(fragment.sourceTargetKey)

      const next = pasteAutomationFragment({
        envelope: existing,
        fragment,
        projectId: rid,
        destinationStartSec,
        updatedAt,
        retempo: { fromBpm: basisTempoBpm, toBpm: automationBasisTempoBpm },
      })

      // Device lanes of a frozen track refuse; its clips are already pasted and its volume lane passes.
      if (await automationWriter.setEnvelope(next).catch(refuseFrozenEdit('Automation paste refused'))) {
        historyEntries.push(buildAutomationEnvelopeHistoryEntry({ projectId: rid, before: existing ?? null, after: next, basisTempoBpm: automationBasisTempoBpm }))
        applyAutomationEnvelope(next, next.targetKey)
      }
    }

    const historyEntry = buildSectionHistoryEntry(rid, historyEntries, basisTempoBpm)

    if (historyEntry) historyPush(historyEntry)

    const destinationRange = {
      startSec: destinationStartSec,
      endSec: destinationStartSec + clipboard.durationSec,
      trackIds: clipboard.trackIds,
      primaryTrackId: clipboard.trackIds[0] ?? null,
    }

    selection.selectTimeRange(destinationRange)
  }

  const pasteTimelineSelectionAt = async (destinationStartSec: number) => {
    await pasteTimelineSectionAt(sectionClipboard.read(), destinationStartSec)
  }

  const duplicateTimelineSelection = async () => {
    const range = selection.rangeSelection()

    if (!range) {
      await duplicateSelectedClips()

      return
    }

    await pasteTimelineSectionAt(buildTimelineSectionClipboard(range), range.endSec)
  }

  const pasteTimelineSelection = () => {
    if (!sectionClipboard.read() || !projectId()) return false
    const range = selection.rangeSelection()
    void pasteTimelineSelectionAt(range?.startSec ?? playheadSec())

    return true
  }

  const deleteTimelineSelection = async () => {
    const range = selection.rangeSelection()

    if (!range) {
      if (selectedClipIds().size > 0) {
        await deleteSelectedClips()

        return
      }

      const trackId = selection.selectedTrackId()

      if (trackId) requestDeleteTrack(trackId)

      return
    }

    const rid = projectId()
    const uid = userId()

    if (!rid || (!isLocalId('project', rid) && !uid)) return
    await flushMidiProjectWrites(rid)
    const control = createProjectControlClient({ projectId: rid, userId: uid, convexClient, convexApi })
    const snapshotTracks = tracks()

    const runDelete = async () => {
      const snapshot = await control.snapshotV2()

      const action: Extract<ControlActionV1, { kind: 'timeline.range.delete' }> = {
        kind: 'timeline.range.delete',
        tracks: range.trackIds.map((id) => ({ source: 'persisted', id })),
        startSec: range.startSec,
        endSec: range.endSec,
      }

      const preview = await control.previewV1({
        version: 'v1',
        projectId: rid,
        expectedRevision: snapshot.project.revision,
        actions: [action],
      })

      if (!preview.applied) return

      const approval = await control.requestApprovalV1({
        version: 'v1',
        projectId: rid,
        expectedRevision: snapshot.project.revision,
        actions: [action],
      })

      const commitRequest: ControlCommitRequestV1 = {
        version: 'v1',
        projectId: rid,
        expectedRevision: snapshot.project.revision,
        idempotencyKey: crypto.randomUUID(),
        approvalToken: approval.approvalToken,
        actions: [action],
      }

      let commit

      try {
        commit = await control.commitV1(commitRequest)
      } catch (error) {
        if (isProjectControlError(error)) throw error
        commit = await control.commitV1(commitRequest)
      }

      const recovery = commit.recoveries.find((entry) => entry.actionIndex === 0 && entry.kind === 'timeline.range.delete')

      if (!recovery) throw new Error('Range deletion did not return a recovery descriptor.')
      historyPush(buildControlRangeDeleteHistoryEntry({
        projectId: rid,
        tracks: snapshotTracks,
        trackIds: range.trackIds,
        startSec: range.startSec,
        endSec: range.endSec,
        recoveryId: recovery.id,
        basisTempoBpm: snapshot.project.tempoBpm,
      }))
    }

    try {
      await runDelete()
    } catch (error) {
      if (!isProjectControlRevisionConflict(error)) {
        notify('Section delete failed', userFacingError(error, 'This selected range could not be deleted.'))

        return
      }

      try {
        await runDelete()
      } catch (retryError) {
        notify('Section delete failed', userFacingError(retryError, 'This selected range could not be deleted.'))
      }
    }
  }

  // Synchronous, so a refused delete neither opens the confirmation nor stops the take.
  const refuseLockedTrackDelete = (snapshot: readonly RuntimeTrack[], trackId: Track['id']) => {
    const refusal = recordingTargetLock?.refuseDelete(collectTrackDeleteIds(snapshot, trackId))

    if (refusal) notify(RECORDING_TARGET_LOCKED_BADGE, refusal)

    return refusal !== undefined
  }

  const performDeleteTrack = async (trackId: Track['id']) => {
    const rid = projectId()

    if (!rid || !canWriteTrack(trackId) || refuseLockedTrackDelete(tracks(), trackId)) return
    await flushMidiProjectWrites(rid)
    const snapshot = tracks()
    const track = snapshot.find(entry => entry.id === trackId)

    if (!track) return
    const deletedTrackIds = collectTrackDeleteIds(snapshot, trackId)

    const trackAutomation = automationEnvelopes().filter((envelope) => (
      envelope.target.kind === 'track' && deletedTrackIds.has(envelope.target.trackId)
    ))

    const completeDeletedTrack = (historyEntries: ReturnType<typeof buildTrackDeleteHistoryEntry>[]) => {
      const sectionEntry = buildSectionHistoryEntry(rid, historyEntries)

      if (sectionEntry) historyPush(sectionEntry)

      for (const envelope of trackAutomation) applyAutomationEnvelope(undefined, envelope.targetKey)

      for (const deletedTrackId of deletedTrackIds) removeLocalTrack(deletedTrackId)
      const next = snapshot.filter(entry => !deletedTrackIds.has(entry.id))

      if (next.length > 0) {
        selection.selectTrackTarget(next[0].id, { clearClipSelection: true })
      } else {
        selection.selectMasterTarget()
      }
    }

    if (rid && isLocalId('project', rid)) {
      const historyEntries: ReturnType<typeof buildTrackDeleteHistoryEntry>[] = []

      try {
        for (const deletedTrack of snapshot.filter((entry) => deletedTrackIds.has(entry.id))) {
          historyEntries.push(buildTrackDeleteHistoryEntry({
            projectId: rid,
            track: deletedTrack,
            tracks: snapshot,
            effects: await loadTrackEffectSnapshot(rid, deletedTrack.id),
            automation: trackAutomation.filter((envelope) => envelope.target.kind === 'track' && envelope.target.trackId === deletedTrack.id),
            sidechainRoutes: sidechainRoutes(),
          }))
        }
      } catch {
        showTrackDeleteFailure(null)

        return
      }

      if (refuseLockedTrackDelete(tracks(), trackId)) return

      for (const deletedTrackId of deletedTrackIds) {
        await createLocalTimelineRepository(rid).deleteTrack(deletedTrackId)
      }

      completeDeletedTrack(historyEntries)

      return
    }

    const uid = userId()

    if (!uid) return

    const historyEntries: ReturnType<typeof buildTrackDeleteHistoryEntry>[] = []

    try {
      if (rid) {
        for (const deletedTrack of snapshot.filter((entry) => deletedTrackIds.has(entry.id))) {
          historyEntries.push(buildTrackDeleteHistoryEntry({
            projectId: rid,
            track: deletedTrack,
            tracks: snapshot,
            effects: await loadTrackEffectSnapshot(rid, deletedTrack.id),
            automation: trackAutomation.filter((envelope) => envelope.target.kind === 'track' && envelope.target.trackId === deletedTrack.id),
            sidechainRoutes: sidechainRoutes(),
          }))
        }
      }
    } catch {
      showTrackDeleteFailure(null)

      return
    }

    // A take can start while the delete is being prepared; the durable write must see the lock as it is now.
    if (refuseLockedTrackDelete(tracks(), trackId)) return

    const result = await convexClient.mutation(
      convexApi.tracks.remove,
      buildTrackDeleteMutationInput({ trackId }),
    )

    if (result.status !== 'deleted') {
      showTrackDeleteFailure(result)

      return
    }

    completeDeletedTrack(historyEntries)
  }

  const requestDeleteTrack = (trackId: Track['id']) => {
    const snapshot = tracks()
    const track = snapshot.find(entry => entry.id === trackId)

    if (!track || !canWriteTrack(trackId) || refuseLockedTrackDelete(snapshot, trackId)) return

    const deletedTrackIds = collectTrackDeleteIds(snapshot, trackId)
    const hasDeletedClips = snapshot.some((entry) => deletedTrackIds.has(entry.id) && entry.clips.length > 0)

    if (hasDeletedClips) {
      setPendingDeleteTrackId(trackId)
      setConfirmOpen(true)

      return
    }

    void performDeleteTrack(trackId)
  }

  return {
    onClipPointerUp,
    deleteSelectedClips,
    duplicateSelectedClips,
    duplicateTimelineSelection,
    splitTimelineSelection,
    insertMidiClip,
    consolidateTimelineSelection,
    consolidateCommand,
    splitClipAtInsertMarker,
    canSplitTimelineSelection: () => timelineSplitPlan().length > 0,
    canSplitClipAtInsertMarker: (clipId) => clipSplitPlan(clipId).length > 0,
    deleteTimelineSelection,
    copyTimelineSelection,
    pasteTimelineSelection,
    performDeleteTrack,
    requestDeleteTrack,
    hasWritableSelectedClips: () => getWritableSelectedClipIds(selectedClipIds()).size > 0,
    hasWritableClips: () => writableTimelineClipEntries().length > 0,
    selectAllTimelineClips,
    hasTimelineClipboard,
  }
}
