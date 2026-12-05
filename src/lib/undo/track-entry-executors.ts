import { buildLocalClip } from '~/lib/clip-create'
import { normalizeTrackRouting } from '@daw-browser/timeline-core/track-routing'
import { assertDefined, collectTrackDescendantIds } from '@daw-browser/shared'
import { createLocalTrack } from '~/lib/tracks'
import type { Track, TrackRouting } from '@daw-browser/timeline-core/types'

import { buildHistoryRefIndex, resolveRemovedTrackId, resolveStoredTrackId, resolveTrackId, resolveTrackRoutingSnapshot } from './refs'
import { planStructuralOps, structuralOpsOfKind } from './project-track-structure'
import type { Deps } from './exec'
import type { HistoryEntry } from './types'
import { restoreDeletedTrackFreeze } from './track-freeze-entry'
import {
  createHistoryClip,
  createHistoryTrack,
  isLocalHistoryProject,
  persistHistoryTrackEffects,
  persistHistoryTrackAutomation,
  persistHistoryTrackColor,
  persistHistoryTrackGroup,
  persistHistoryUngroup,
  persistHistoryRestoreUngroup,
  persistHistorySidechainRoutes,
  rebaseTrackAutomationEnvelope,
  removeHistoryTrackOrThrow,
  syncHistoryClipCreateEntryIds,
  syncHistoryTrackCreateEntryId,
} from './history-persistence'
import {
  persistHistoryTrackMixState,
  persistHistoryTrackRouting,
  persistHistoryTrackVolume,
} from './track-mix-history-persistence'

type HistoryDirection = 'undo' | 'redo'

type HistoryContext = {
  refIndex: ReturnType<typeof buildHistoryRefIndex>
  deletedTrackIds?: Set<Track['id']>
}

function requireResolved<T>(value: T | null | undefined, message: string): T {
  return assertDefined(value, message)
}

function readCurrentTrackRouting(track: Pick<Track, 'sends' | 'outputTargetId'> | null | undefined): TrackRouting {
  return {
    sends: track?.sends ?? [],
    outputTargetId: track?.outputTargetId,
  }
}

export async function applyTrackGroupEntry(
  entry: Extract<HistoryEntry, { type: 'track-group' }>,
  deps: Deps,
  direction: HistoryDirection,
) {
  const index = buildHistoryRefIndex(deps.getHistoryEntries(), deps.getTracks())
  const ops = planStructuralOps(entry, direction)

  if (direction === 'undo') {
    const [removal] = structuralOpsOfKind(ops, 'remove-track')

    const groupTrackId = requireResolved(
      removal && resolveRemovedTrackId(index, deps.getTracks(), removal),
      'Group track not found for track-group undo',
    )

    for (const patch of structuralOpsOfKind(ops, 'patch-track')) {
      const trackId = requireResolved(resolveTrackId(index, patch.trackRef), 'Child track not found for track-group undo')
      const previousGroupId = resolveTrackId(index, patch.groupRef)
      const previousOutputTargetId = resolveTrackId(index, patch.outputTargetRef)
      await persistHistoryTrackGroup(deps, trackId, previousGroupId, previousOutputTargetId)
      deps.actions.applyTrackPatch(trackId, { groupId: previousGroupId, outputTargetId: previousOutputTargetId })
    }

    await removeHistoryTrackOrThrow(deps, groupTrackId, 'Failed to remove group track during track-group undo')
    deps.actions.removeLocalTrack(groupTrackId)
    entry.data.currentGroupTrackId = undefined

    return
  }

  let groupTrackId = resolveTrackId(index, entry.data.groupTrackRef) ?? resolveStoredTrackId(deps.getTracks(), entry.data.currentGroupTrackId)
  let groupTrackIndex = entry.data.groupTrack.index

  if (!groupTrackId) {
    const createdTrack = await createHistoryTrack(deps, {
      trackRef: entry.data.groupTrackRef,
      index: entry.data.groupTrack.index,
      name: entry.data.groupTrack.name,
      channelRole: 'group',
      color: entry.data.groupTrack.color,
    })

    groupTrackId = createdTrack.trackId
    groupTrackIndex = createdTrack.index
  }

  groupTrackId = assertDefined(groupTrackId, 'Failed to recreate group track')
  entry.data.currentGroupTrackId = groupTrackId
  deps.grantTrackWrite(groupTrackId, { projectId: deps.projectId, userId: deps.userId })
  deps.actions.insertLocalTrack(createLocalTrack({
    id: groupTrackId,
    historyRef: entry.data.groupTrackRef,
    index: groupTrackIndex,
    name: entry.data.groupTrack.name,
    channelRole: 'group',
    color: entry.data.groupTrack.color,
  }), groupTrackIndex)
  const childRefIndex = buildHistoryRefIndex(deps.getHistoryEntries(), deps.getTracks())

  for (const patch of structuralOpsOfKind(ops, 'patch-track')) {
    const trackId = requireResolved(resolveTrackId(childRefIndex, patch.trackRef), 'Child track not found for track-group redo')
    const groupId = resolveTrackId(childRefIndex, patch.groupRef)
    const outputTargetId = resolveTrackId(childRefIndex, patch.outputTargetRef) ?? resolveTrackId(childRefIndex, patch.outputFallbackRef)
    await persistHistoryTrackGroup(deps, trackId, groupId, outputTargetId)
    deps.actions.applyTrackPatch(trackId, { groupId, outputTargetId })
  }
}

export async function applyTrackUngroupEntry(
  entry: Extract<HistoryEntry, { type: 'track-ungroup' }>,
  deps: Deps,
  direction: HistoryDirection,
) {
  const index = buildHistoryRefIndex(deps.getHistoryEntries(), deps.getTracks())
  const ops = planStructuralOps(entry, direction)

  if (direction === 'undo') {
    const groupSnapshot = requireResolved(entry.data.groupTrack, 'Cannot restore legacy track-ungroup history entry')
    const [restored] = structuralOpsOfKind(ops, 'add-track')
    const sourceGroupTrackId = requireResolved(entry.data.sourceGroupTrackId, 'Cannot restore legacy track-ungroup history entry')
    const parentGroupId = resolveTrackId(index, groupSnapshot.groupRef)
    const routing = resolveTrackRoutingSnapshot(index, groupSnapshot.routing)

    const children = structuralOpsOfKind(ops, 'patch-track').map((patch) => ({
      trackId: requireResolved(resolveTrackId(index, patch.trackRef), 'Child track not found for track-ungroup undo'),
      outputTargetId: resolveTrackId(index, patch.outputTargetRef),
      outputToGroup: patch.outputTargetRef === restored?.trackRef,
    }))

    const sidechainRoutes = (entry.data.sidechainRoutes ?? []).flatMap((route) => {
      const sourceTrackId = route.sourceTrackRef === entry.data.groupTrackRef
        ? undefined
        : resolveTrackId(index, route.sourceTrackRef)

      const targetTrackId = route.targetTrackRef === entry.data.groupTrackRef
        ? undefined
        : resolveTrackId(index, route.targetTrackRef)

      if (
        (route.sourceTrackRef !== entry.data.groupTrackRef && !sourceTrackId)
        || (route.targetTrackRef !== entry.data.groupTrackRef && !targetTrackId)
      ) return []

      return [{ sourceTrackId, targetTrackId, effectInstanceId: route.effectInstanceId }]
    })

    const groupTrackId = await persistHistoryRestoreUngroup(deps, {
      groupId: sourceGroupTrackId,
      operationId: entry.data.restoreOperationId,
      group: {
        trackRef: groupSnapshot.trackRef,
        name: groupSnapshot.name,
        index: groupSnapshot.index,
        volume: groupSnapshot.volume,
        pan: groupSnapshot.pan,
        muted: groupSnapshot.muted,
        soloed: groupSnapshot.soloed,
        kind: groupSnapshot.kind,
        channelRole: groupSnapshot.channelRole,
        parentGroupId,
        collapsed: groupSnapshot.collapsed,
        color: groupSnapshot.color,
        routing: { outputTargetId: routing.outputTargetId, sends: routing.sends ?? [] },
      },
      children,
      effects: entry.data.effects,
      automation: entry.data.automation,
      sidechainRoutes,
    })

    entry.data.currentGroupTrackId = groupTrackId
    deps.grantTrackWrite(groupTrackId, { projectId: deps.projectId, userId: deps.userId })
    deps.actions.insertLocalTrack(createLocalTrack({
      id: groupTrackId,
      historyRef: entry.data.groupTrackRef,
      index: groupSnapshot.index,
      name: groupSnapshot.name,
      volume: groupSnapshot.volume,
      muted: groupSnapshot.muted,
      soloed: groupSnapshot.soloed,
      kind: groupSnapshot.kind,
      channelRole: 'group',
      groupId: parentGroupId,
      collapsed: groupSnapshot.collapsed,
      color: groupSnapshot.color,
      sends: routing.sends,
      outputTargetId: routing.outputTargetId,
    }), groupSnapshot.index)

    for (const child of children) {
      deps.actions.applyTrackPatch(child.trackId, {
        groupId: groupTrackId,
        outputTargetId: child.outputToGroup ? groupTrackId : child.outputTargetId,
      })
    }

    for (const envelope of entry.data.automation ?? []) {
      const rebased = rebaseTrackAutomationEnvelope(envelope, groupTrackId)
      deps.actions.applyAutomationEnvelope(rebased, rebased.targetKey)
    }

    return
  }

  const [removal] = structuralOpsOfKind(ops, 'remove-track')

  const groupTrackId = requireResolved(
    removal && resolveRemovedTrackId(index, deps.getTracks(), removal),
    'Group track not found for track-ungroup redo',
  )

  await persistHistoryUngroup(deps, groupTrackId)
  entry.data.restoreOperationId = crypto.randomUUID()

  for (const envelope of entry.data.automation ?? []) {
    const rebased = rebaseTrackAutomationEnvelope(envelope, groupTrackId)
    deps.actions.applyAutomationEnvelope(undefined, rebased.targetKey)
  }

  for (const patch of structuralOpsOfKind(ops, 'patch-track')) {
    const trackId = requireResolved(resolveTrackId(index, patch.trackRef), 'Child track not found for track-ungroup redo')
    deps.actions.applyTrackPatch(trackId, {
      groupId: resolveTrackId(index, patch.groupRef),
      outputTargetId: resolveTrackId(index, patch.outputTargetRef),
    })
  }

  deps.actions.removeLocalTrack(groupTrackId)
  entry.data.currentGroupTrackId = undefined
}

function mergeTrackRouting(base: TrackRouting, next: TrackRouting): TrackRouting {
  const sendsByTargetId = new Map<string, NonNullable<TrackRouting['sends']>[number]>()

  for (const send of base.sends ?? []) sendsByTargetId.set(send.targetId, send)

  for (const send of next.sends ?? []) sendsByTargetId.set(send.targetId, send)

  return {
    sends: Array.from(sendsByTargetId.values()).sort((left, right) => left.targetId.localeCompare(right.targetId)),
    outputTargetId: next.outputTargetId ?? base.outputTargetId,
  }
}

export async function applyTrackClipCreateEntry(
  entry: Extract<HistoryEntry, { type: 'track-clip-create' }>,
  deps: Deps,
  direction: HistoryDirection,
  historyContext: HistoryContext,
) {
  const { projectId, userId } = deps
  const grantScope = { projectId, userId }

  if (direction === 'undo') {
    const [removal] = structuralOpsOfKind(planStructuralOps(entry, direction), 'remove-track')

    const trackId = requireResolved(
      removal && resolveRemovedTrackId(historyContext.refIndex, deps.getTracks(), removal),
      'Track not found for track-clip-create undo',
    )

    await removeHistoryTrackOrThrow(deps, trackId, 'Failed to remove track during track-clip-create undo')
    deps.actions.removeLocalTrack(trackId)
    entry.data.track.currentTrackId = undefined
    entry.data.clip.currentId = undefined

    return
  }

  let trackId = resolveStoredTrackId(deps.getTracks(), entry.data.track.currentTrackId)
  let createdTrack = false
  let trackIndex = entry.data.track.index

  if (!trackId) {
    const createdTrackResult = await createHistoryTrack(deps, {
      trackRef: entry.data.track.trackRef,
      name: entry.data.track.name,
      index: entry.data.track.index,
      kind: entry.data.track.kind,
      channelRole: entry.data.track.channelRole,
    })

    trackId = createdTrackResult.trackId
    trackIndex = createdTrackResult.index
    createdTrack = true
  }

  trackId = assertDefined(trackId, 'Failed to recreate track')
  entry.data.track.currentTrackId = trackId
  deps.grantTrackWrite(trackId, grantScope)
  deps.actions.insertLocalTrack(createLocalTrack({
    id: trackId,
    historyRef: entry.data.track.trackRef,
    index: trackIndex,
    name: entry.data.track.name,
    kind: entry.data.track.kind ?? 'audio',
    channelRole: entry.data.track.channelRole ?? 'track',
  }), trackIndex)

  try {
    const clipSnapshot = entry.data.clip

    const clipId = assertDefined(
      entry.data.clip.currentId || await createHistoryClip(deps, trackId, clipSnapshot),
      'Failed to recreate clip',
    )

    entry.data.clip.currentId = clipId
    deps.grantClipWrite(clipId, grantScope)

    if (clipSnapshot.sampleUrl) {
      await deps.ensureClipBuffer?.(clipId, clipSnapshot.sampleUrl)
    }

    deps.actions.insertLocalClip(trackId, buildLocalClip({ id: clipId, clip: clipSnapshot }))
    deps.actions.rescheduleChangedClips([clipId])
  } catch (error) {
    if (createdTrack) {
      await removeHistoryTrackOrThrow(deps, trackId, 'Failed to roll back track during track-clip-create redo')
      deps.actions.removeLocalTrack(trackId)
      entry.data.track.currentTrackId = undefined
    }

    throw error
  }
}

export async function applyTrackDeleteEntry(
  entry: Extract<HistoryEntry, { type: 'track-delete' }>,
  deps: Deps,
  direction: HistoryDirection,
  historyContext: HistoryContext,
) {
  const { projectId, userId } = deps
  const grantScope = { projectId, userId }

  if (direction === 'redo') {
    const [removal] = structuralOpsOfKind(planStructuralOps(entry, direction), 'remove-track')
    const trackId = removal && resolveRemovedTrackId(historyContext.refIndex, deps.getTracks(), removal)

    if (!trackId) return
    const alreadyDeleted = historyContext.deletedTrackIds?.has(trackId)
    const currentTracks = deps.getTracks()

    if (!alreadyDeleted) {
      await removeHistoryTrackOrThrow(deps, trackId, 'Failed to remove track during track-delete redo')

      if (!isLocalHistoryProject(deps)) {
        historyContext.deletedTrackIds?.add(trackId)

        for (const descendantId of collectTrackDescendantIds(currentTracks, trackId)) {
          historyContext.deletedTrackIds?.add(descendantId)
        }
      }
    }

    for (const envelope of entry.data.automation ?? []) {
      const rebased = rebaseTrackAutomationEnvelope(envelope, trackId)
      deps.actions.applyAutomationEnvelope(undefined, rebased.targetKey)
    }

    deps.actions.removeLocalTrack(trackId)
    entry.data.recreatedTrackId = undefined
    entry.data.recreatedClips = []

    return
  }

  let newTrackId = resolveStoredTrackId(deps.getTracks(), entry.data.recreatedTrackId)
  let createdTrack = false
  let trackIndex = entry.data.track.index

  if (!newTrackId) {
    const createdTrackResult = await createHistoryTrack(deps, {
      trackRef: entry.data.track.trackRef,
      name: entry.data.track.name,
      index: entry.data.track.index,
      volume: entry.data.track.volume,
      pan: entry.data.track.pan,
      muted: entry.data.track.muted,
      soloed: entry.data.track.soloed,
      kind: entry.data.track.kind,
      channelRole: entry.data.track.channelRole,
      groupId: resolveTrackId(historyContext.refIndex, entry.data.track.groupRef),
      collapsed: entry.data.track.collapsed,
      color: entry.data.track.color,
      sends: [],
    })

    newTrackId = createdTrackResult.trackId
    trackIndex = createdTrackResult.index
    createdTrack = true
  }

  newTrackId = assertDefined(newTrackId, 'Failed to recreate deleted track')
  entry.data.recreatedTrackId = newTrackId
  deps.grantTrackWrite(newTrackId, grantScope)
  syncHistoryTrackCreateEntryId(deps.getHistoryEntries(), entry.data.track.trackRef, newTrackId)

  if (entry.data.track.volume !== undefined) {
    await persistHistoryTrackVolume(deps, newTrackId, entry.data.track.volume)
  }

  if (!isLocalHistoryProject(deps)) {
    await persistHistoryTrackMixState(deps, newTrackId, { muted: entry.data.track.muted, soloed: entry.data.track.soloed })

    if (entry.data.track.color !== undefined) {
      await persistHistoryTrackColor(deps, newTrackId, entry.data.track.color)
    }

    const restoredGroupId = resolveTrackId(historyContext.refIndex, entry.data.track.groupRef)

    if (restoredGroupId) {
      await persistHistoryTrackGroup(deps, newTrackId, restoredGroupId, undefined)
    }
  }

  deps.actions.insertLocalTrack(createLocalTrack({
    id: newTrackId,
    historyRef: entry.data.track.trackRef,
    index: trackIndex,
    name: entry.data.track.name,
    volume: entry.data.track.volume,
    pan: entry.data.track.pan ?? 0,
    clips: [],
    muted: entry.data.track.muted ?? false,
    soloed: entry.data.track.soloed ?? false,
    kind: entry.data.track.kind ?? 'audio',
    channelRole: entry.data.track.channelRole ?? 'track',
    groupId: resolveTrackId(historyContext.refIndex, entry.data.track.groupRef),
    collapsed: entry.data.track.collapsed,
    color: entry.data.track.color,
    sends: [],
    outputTargetId: undefined,
  }), trackIndex)

  try {
    await persistHistoryTrackEffects(deps, newTrackId, entry.data.effects)
    await persistHistoryTrackAutomation(deps, entry.data.automation, newTrackId)

    for (const envelope of entry.data.automation ?? []) {
      const rebased = rebaseTrackAutomationEnvelope(envelope, newTrackId)
      deps.actions.applyAutomationEnvelope({
        ...rebased,
      }, rebased.targetKey)
    }

    const recreatedClipIdsByRef = new Map((entry.data.recreatedClips ?? []).map((item) => [item.clipRef, item.clipId]))
    const restoredClipIds: string[] = []

    for (const clip of entry.data.clips) {
      const clipRef = requireResolved(clip.clipRef, 'Missing clip reference for track-delete history entry')
      const clipSnapshot = clip

      const resolvedNewId = assertDefined(
        recreatedClipIdsByRef.get(clipRef) || await createHistoryClip(deps, newTrackId, clipSnapshot),
        'Failed to recreate deleted track clip',
      )

      recreatedClipIdsByRef.set(clipRef, resolvedNewId)
      deps.grantClipWrite(resolvedNewId, grantScope)

      if (clipSnapshot.sampleUrl) {
        await deps.ensureClipBuffer?.(resolvedNewId, clipSnapshot.sampleUrl)
      }

      deps.actions.insertLocalClip(newTrackId, buildLocalClip({ id: resolvedNewId, clip: clipSnapshot }))
      restoredClipIds.push(resolvedNewId)
    }

    if (restoredClipIds.length > 0) {
      deps.actions.rescheduleChangedClips(restoredClipIds)
    }

    entry.data.recreatedClips = Array.from(recreatedClipIdsByRef.entries()).map(([clipRef, clipId]) => ({ clipRef, clipId }))
    syncHistoryClipCreateEntryIds(deps.getHistoryEntries(), recreatedClipIdsByRef)

    const refreshedIndex = buildHistoryRefIndex(deps.getHistoryEntries(), deps.getTracks())
    const restoredTrack = deps.getTracks().find((track) => track.id === newTrackId)

    if (restoredTrack) {
      const ownRouting = normalizeTrackRouting(restoredTrack, resolveTrackRoutingSnapshot(refreshedIndex, entry.data.track.routing), deps.getTracks())
      await persistHistoryTrackRouting(deps, newTrackId, ownRouting)
      deps.actions.applyTrackRouting(newTrackId, ownRouting)
    }

    for (const inbound of structuralOpsOfKind(planStructuralOps(entry, direction), 'merge-routing')) {
      const sourceTrackId = resolveTrackId(refreshedIndex, inbound.trackRef)

      if (!sourceTrackId) continue
      const sourceTrack = deps.getTracks().find((track) => track.id === sourceTrackId)

      if (!sourceTrack) continue

      const merged = mergeTrackRouting(
        readCurrentTrackRouting(sourceTrack),
        resolveTrackRoutingSnapshot(refreshedIndex, inbound.routing),
      )

      const normalized = normalizeTrackRouting(sourceTrack, merged, deps.getTracks())
      await persistHistoryTrackRouting(deps, sourceTrackId, normalized)
      deps.actions.applyTrackRouting(sourceTrackId, normalized)
    }

    await persistHistorySidechainRoutes(deps, entry.data.sidechainRoutes)

    // Last: the freeze record locks devices and clips, and it names the clips by their history refs.
    await restoreDeletedTrackFreeze(entry, deps, newTrackId, recreatedClipIdsByRef)
  } catch (error) {
    if (createdTrack) {
      await removeHistoryTrackOrThrow(deps, newTrackId, 'Failed to roll back track during track-delete undo')
      deps.actions.removeLocalTrack(newTrackId)
      entry.data.recreatedTrackId = undefined
      entry.data.recreatedClips = []
    }

    throw error
  }
}
