import type { ControlPlanV1 } from "@daw-browser/control-core";
import { collectDeletedTrackIdsV1, projectMidiMappingFromDraft, resolveControlMidiActionV1 } from "@daw-browser/control-core";
import {
  automationValuesVersionStamp,
  createAudioEffectInstanceId,
  createDefaultSynthParams,
  normalizeAudioWarp,
  normalizeClipColor,
  normalizeAudioEffectParamsForUpdate,
  normalizeTrackInstrumentParams,
} from "@daw-browser/shared";
import { normalizeClipFades } from "@daw-browser/timeline-core/clip-fades";
import { fail } from "./errors";
import {
  createMidiClipRow,
  createAudioClipRow,
  deleteClipRow,
  moveClipRow,
  setClipGainRow,
  setClipNameRow,
  setClipTimingRow,
  setClipLegacyMidiRow,
  setClipFadesRow,
  setClipAudioWarpRow,
  setClipColorRow,
  setClipSourceRow,
} from "./clips";
import {
  removeAudioEffectRow,
  reorderAudioEffectRows,
  setArpeggiatorRow,
  setTrackInstrumentRow,
  removeTrackInstrumentRow,
  removeArpeggiatorRow,
  upsertMasterEffectRow,
  upsertTrackEffectRow,
} from "./effects";
import { setAutomationEnvelopeRow, deleteAutomationEnvelopeRow } from "./automation";
import { removeLocatorRow, setLocatorRow } from "./locators";
import { removeMidiMappingRow, setMidiMappingRow } from "./midiMappings";
import { setProjectMasterVolumeRow } from "./projectMixerSettings";
import { setProjectNameRow, setProjectTimelineSettingsRow } from "./projects";
import {
  createTrackRow,
  deleteTrackRows,
  removeSidechainRouteRow,
  reorderAndGroupTrackRows,
  setSidechainRouteRow,
  setTrackGroupRow,
  setTrackMixRow,
  setTrackPanRow,
  setTrackNameRow,
  setTrackRoutingRow,
  setTrackVolumeRow,
  setTrackCollapsedRow,
  setTrackColorRow,
  setTrackColorCascadeRow,
  ungroupTrackRow,
} from "./tracks";
import { deleteSampleRow, findSampleRow } from "./sampleRows";
import { assertAssetNotFrozen, assignClipWindow, clipFreezeKey, frozenWindowForNewClip, guardFrozenClipEdit, guardFrozenDeviceAutomation } from "./trackFreezeGuards";
import { listProjectTracksWithMixerChannels } from "./mixerChannels";
import { requireProjectRow, type ProjectEdit } from "./projectRows";
import { enqueueR2DeleteRows } from "./r2Deletes";
import { currentEffectRows } from "./effectRowParams";
import { clearControlTrackFreeze, setControlTrackFreeze } from "./controlTrackFreezes";
import { captureRecoveryPayload, createRecovery, isRecoverableAction, restoreRecovery } from "./controlRecovery";

type ExecutedActionChange = { changed: boolean; revision?: number }

const requiredId = (ctx: any, table: string, id: string) => {
  const normalized = ctx.db.normalizeId(table, id)

  if (!normalized) fail("validation", `Invalid ${table} ID.`)

  return normalized
}

const resolveRef = (ctx: any, table: string, refs: Map<string, unknown>, ref: { source: "persisted"; id: string } | { source: "client"; clientRef: string }) => {
  if (ref.source === "client") {
    const id = refs.get(ref.clientRef)

    if (!id) fail("validation", `Unknown ${table} client reference.`)

    return id
  }

  return requiredId(ctx, table, ref.id)
}

const resolveRangeDeletePatch = (
  ctx: any,
  patch: any,
  clipRefs: Map<string, unknown>,
) => {
  const resolveClipId = (id: string) => String(clipRefs.get(id) ?? requiredId(ctx, "clips", id))

  return {
    ...patch,
    clipDeletes: patch.clipDeletes.map((entry: any) => ({ ...entry, clipId: resolveClipId(entry.clipId) })),
    clipUpdates: patch.clipUpdates.map((entry: any) => ({
      ...entry,
      clipId: resolveClipId(entry.clipId),
      before: { ...entry.before, id: resolveClipId(entry.before.id) },
      after: { ...entry.after, id: resolveClipId(entry.after.id) },
    })),
    clipCreates: patch.clipCreates.map((entry: any) => ({
      ...entry,
      sourceClipId: resolveClipId(entry.sourceClipId),
    })),
  }
}

const requireCompleteAsset = async (
  ctx: any,
  projectId: string,
  assetKey: string,
): Promise<{ assetKey: string; sourceKind: "upload" | "url" | "recording"; name: string; duration: number; sampleRate: number; channelCount: number }> => {
  const asset = await findSampleRow(ctx, { projectId, assetKey })
  const duration = asset?.duration
  const sampleRate = asset?.sampleRate
  const channelCount = asset?.channelCount

  if (
    !asset || duration === undefined || sampleRate === undefined || channelCount === undefined
    || (asset.sourceKind !== "upload" && asset.sourceKind !== "url" && asset.sourceKind !== "recording")
  ) {
    fail("validation", "Audio clips require an asset with complete source metadata.")
  }

  return {
    assetKey: asset.assetKey,
    sourceKind: asset.sourceKind,
    name: asset.name,
    duration,
    sampleRate,
    channelCount,
  }
}

export async function executeControlPlanV1(
  ctx: any,
  edit: ProjectEdit,
  input: { projectId: string; actorId: string; plan: ControlPlanV1; recoveries?: Map<string, any> },
) {
  const trackRefs = new Map<string, unknown>()
  const clipRefs = new Map<string, unknown>()
  const effectRefs = new Map<string, unknown>()
  const resolvedRefs: Array<{ entity: "track" | "clip" | "effect"; clientRef: string; id: string; persisted: true }> = []
  const recoveries: Array<{ actionIndex: number; id: string; kind: string; expiresAt: number }> = []
  const restored: Array<{ actionIndex: number; recoveryId: string; entities: any[] }> = []
  const recoveryExpiryByAction = new Map<number, number>()
  let changed = false

  for (const entry of input.plan.actions) {
    const action = entry.action

    const timelineRangeDelete = action.kind === "timeline.range.delete" && entry.timelineRangeDelete
      ? resolveRangeDeletePatch(ctx, entry.timelineRangeDelete, clipRefs)
      : undefined

    let result: ExecutedActionChange = { changed: false }
    let deferredRangeRecovery: any

    if (isRecoverableAction(action)) {
      const payload = await captureRecoveryPayload(ctx, {
        projectId: input.projectId,
        action,
        actionIndex: entry.actionIndex,
        changed: entry.changed,
        timelineRangeDelete: timelineRangeDelete ? timelineRangeDelete : undefined,
        resolveRef: (table, ref) => resolveRef(ctx, table, table === "tracks" ? trackRefs : table === "clips" ? clipRefs : effectRefs, ref),
      })

      if (payload) {
        if (action.kind === "timeline.range.delete") {
          deferredRangeRecovery = payload
        } else {
          const recovery = await createRecovery(ctx, {
            projectId: input.projectId,
            actorSubject: input.actorId,
            sourceActionIndex: entry.actionIndex,
            kind: action.kind,
            data: payload,
          })

          if (recovery) {
            recoveries.push({ actionIndex: entry.actionIndex, ...recovery })
            recoveryExpiryByAction.set(entry.actionIndex, recovery.expiresAt)
          }
        }
      }
    }

    switch (action.kind) {
      case "project.rename":
        result = await setProjectNameRow(ctx, input.projectId, action.name)
        break
      case "project.settings.set": {
        const settings = entry.tempoChange
          ? {
              ...action,
              loopStartSec: entry.tempoChange.loop.startSec,
              loopEndSec: entry.tempoChange.loop.endSec,
            }
          : action

        result = await setProjectTimelineSettingsRow(ctx, input.projectId, settings)

        // One query per table: a mutation may read at most 4,096 index ranges, so the rows are never fetched one by one.
        if (entry.tempoChange) {
          const projectRows = (table: "automationEnvelopes" | "locators") => ctx.db.query(table)
            .withIndex("by_project", (query: any) => query.eq("projectId", input.projectId))
            .collect()

          const clips = await ctx.db.query("clips").withIndex("by_room", (query: any) => query.eq("projectId", input.projectId)).collect()
          const clipRows = new Map<string, any>(clips.map((row: any) => [String(row._id), row]))

          for (const moved of entry.tempoChange.clips) {
            const current = clipRows.get(String(clipRefs.get(moved.id) ?? moved.id))

            if (!current) fail("not-found", "Tempo change clip was not found.")
            await ctx.db.patch(current._id, {
              startSec: moved.startSec,
              duration: moved.duration,
              leftPadSec: current.leftPadSec === undefined ? undefined : moved.leftPadSec,
              fades: moved.fades,
            })
          }

          const automationKey = (targetKind: string, trackId: string | undefined, effectInstanceId: string | undefined, parameterId: string) => (
            [targetKind, trackId ?? "", effectInstanceId ?? "", parameterId].join("\u0000")
          )

          const automationRows = new Map<string, any>((await projectRows("automationEnvelopes")).map((row: any) => [
            automationKey(row.targetKind, row.trackId, row.effectInstanceId, row.parameterId),
            row,
          ]))

          for (const moved of entry.tempoChange.automation) {
            const trackId = "trackId" in moved.target ? requiredId(ctx, "tracks", moved.target.trackId) : undefined
            const current = automationRows.get(automationKey("master" in moved.target ? "master" : "track", trackId === undefined ? undefined : String(trackId), moved.effectInstanceId, moved.parameterId))

            if (!current) fail("not-found", "Tempo change automation was not found.")
            await ctx.db.patch(current._id, { points: moved.points, updatedAt: Date.now() })
          }

          if (entry.tempoChange.locators.length > 0) {
            const locatorRows = new Map<string, any>((await projectRows("locators")).map((row: any) => [row.locatorId, row]))

            for (const moved of entry.tempoChange.locators) {
              const locator = locatorRows.get(moved.id)

              if (!locator) fail("not-found", "Tempo change locator was not found.")
              await ctx.db.patch(locator._id, { timeSec: moved.timeSec })
            }
          }
        }

        break
      }

      case "track.create": {
        const created = await createTrackRow(ctx, edit, {
          projectId: input.projectId,
          ownerUserId: input.actorId,
          index: action.index,
          kind: action.trackKind,
          channelRole: action.channelRole,
          color: action.color,
          autoColor: true,
          name: action.name,
        })

        result = created

        if (entry.generatedInstrumentInstanceId && created.trackId) {
          const instrument = await setTrackInstrumentRow(ctx, edit, {
            projectId: input.projectId,
            trackId: created.trackId,
            instrument: {
              kind: "synth",
              instanceId: entry.generatedInstrumentInstanceId,
              params: createDefaultSynthParams(),
            },
          })

          result = { changed: created.changed || instrument.changed }
        }

        if (action.clientRef) {
          trackRefs.set(action.clientRef, created.trackId)
          resolvedRefs.push({ entity: "track", clientRef: action.clientRef, id: String(created.trackId), persisted: true })
        }

        break
      }

      case "track.rename":
        result = await setTrackNameRow(ctx, {
          projectId: input.projectId,
          trackId: resolveRef(ctx, "tracks", trackRefs, action.track),
          name: action.name,
        })
        break
      case "track.mix.set": {
        const trackId = resolveRef(ctx, "tracks", trackRefs, action.track)

        const volume = action.volume === undefined
          ? { changed: false }
          : await setTrackVolumeRow(ctx, { projectId: input.projectId, trackId, volume: action.volume })

        const pan = action.pan === undefined
          ? { changed: false }
          : await setTrackPanRow(ctx, { projectId: input.projectId, trackId, pan: action.pan })

        const mix = await setTrackMixRow(ctx, { projectId: input.projectId, trackId, muted: action.muted, soloed: action.soloed })
        result = { changed: volume.changed || pan.changed || mix.changed }
        break
      }

      case "track.routing.set":
        result = await setTrackRoutingRow(ctx, {
          projectId: input.projectId,
          trackId: resolveRef(ctx, "tracks", trackRefs, action.track),
          outputTargetId: action.output === undefined ? undefined : action.output === null ? null : resolveRef(ctx, "tracks", trackRefs, action.output),
          sends: action.sends?.map((send: any) => ({ targetId: resolveRef(ctx, "tracks", trackRefs, send.target), amount: send.amount, tap: send.tap })),
        })
        break
      case "track.group.set":
        result = await setTrackGroupRow(ctx, {
          projectId: input.projectId,
          trackId: resolveRef(ctx, "tracks", trackRefs, action.track),
          groupId: action.group === null ? null : resolveRef(ctx, "tracks", trackRefs, action.group),
        })
        break
      case "track.reorder":
        {
          const currentTracks = await listProjectTracksWithMixerChannels(ctx, input.projectId)
          const outputTargetIdByTrackId = new Map(currentTracks.map((track: any) => [String(track._id), track.outputTargetId]))
        result = await reorderAndGroupTrackRows(ctx, {
          projectId: input.projectId,
          updates: action.tracks.map((update: any) => ({
            trackId: resolveRef(ctx, "tracks", trackRefs, update.track),
            index: update.index,
            groupId: update.group === null ? null : resolveRef(ctx, "tracks", trackRefs, update.group),
            outputTargetId: outputTargetIdByTrackId.get(String(resolveRef(ctx, "tracks", trackRefs, update.track))),
          })),
        })
        }

        break
      case "track.delete":
        {
          const rootTrackId = resolveRef(ctx, "tracks", trackRefs, action.track)
          const tracks = await ctx.db.query("tracks").withIndex("by_room", (query: any) => query.eq("projectId", input.projectId)).collect()
          const tracksById = new Map<string, any>(tracks.map((track: any) => [String(track._id), track]))

          const trackIds = Array.from(
            collectDeletedTrackIdsV1(
              tracks.map((track: any) => ({
                id: String(track._id),
                index: track.index,
                groupId: track.groupId ? String(track.groupId) : undefined,
                outputTargetId: undefined,
                sends: [],
              })),
              String(rootTrackId),
            ),
            (id) => tracksById.get(id)?._id,
          ).filter((trackId) => trackId !== undefined)

          result = await deleteTrackRows(ctx, { projectId: input.projectId, trackIds })
        }

        break
      case "track.collapsed.set":
        result = await setTrackCollapsedRow(ctx, { projectId: input.projectId, trackId: resolveRef(ctx, "tracks", trackRefs, action.track), collapsed: action.collapsed })
        break
      case "track.color.set":
        result = await setTrackColorRow(ctx, { projectId: input.projectId, trackId: resolveRef(ctx, "tracks", trackRefs, action.track), color: action.color ?? undefined })
        break
      case "track.color.cascade":
        result = await setTrackColorCascadeRow(ctx, { projectId: input.projectId, rootTrackId: resolveRef(ctx, "tracks", trackRefs, action.root), color: action.color ?? undefined, cascadeClipColors: action.cascadeClipColors })
        break
      case "track.ungroup":
        result = await ungroupTrackRow(ctx, { projectId: input.projectId, groupId: resolveRef(ctx, "tracks", trackRefs, action.group), userId: input.actorId })
        break
      case "clip.midi.create": {
        const created = await createMidiClipRow(ctx, {
          projectId: input.projectId,
          ownerUserId: input.actorId,
          trackId: resolveRef(ctx, "tracks", trackRefs, action.track),
          name: action.name,
          startSec: action.startSec,
          duration: action.duration,
          gain: action.gain,
          midi: resolveControlMidiActionV1(action),
        })

        result = { changed: created.changed }

        if (action.clientRef && created.value) {
          clipRefs.set(action.clientRef, created.value)
          resolvedRefs.push({ entity: "clip", clientRef: action.clientRef, id: String(created.value), persisted: true })
        }

        if (created.value) clipRefs.set(`control:clip:${action.clientRef ?? entry.actionIndex}`, created.value)
        break
      }

      case "clip.audio.create": {
        const asset = await requireCompleteAsset(ctx, input.projectId, action.asset.id)

        const created = await createAudioClipRow(ctx, {
          projectId: input.projectId, ownerUserId: input.actorId,
          trackId: resolveRef(ctx, "tracks", trackRefs, action.track),
          name: action.name ?? asset.name, startSec: action.startSec ?? 0, duration: action.duration ?? asset.duration,
          gain: action.gain, color: action.color === undefined ? undefined : normalizeClipColor(action.color), leftPadSec: action.leftPadSec, bufferOffsetSec: action.bufferOffsetSec,
          midiOffsetBeats: action.midiOffsetBeats, fades: action.fades ? normalizeClipFades(action.fades, action.duration ?? asset.duration) : undefined,
          audioWarp: normalizeAudioWarp(action.audioWarp),
          sourceAssetKey: asset.assetKey, sourceKind: asset.sourceKind, sourceDurationSec: asset.duration,
          sourceSampleRate: asset.sampleRate, sourceChannelCount: asset.channelCount,
          sampleUrl: `/api/samples/${encodeURIComponent(input.projectId)}/${encodeURIComponent(asset.assetKey)}`,
        })

        result = { changed: created.changed }

        if (action.clientRef && created.value) {
          clipRefs.set(action.clientRef, created.value)
          resolvedRefs.push({ entity: "clip", clientRef: action.clientRef, id: String(created.value), persisted: true })
        }

        if (created.value) clipRefs.set(`control:clip:${action.clientRef ?? entry.actionIndex}`, created.value)
        break
      }

      case "clip.source.set": {
        const asset = await requireCompleteAsset(ctx, input.projectId, action.asset.id)
        result = await setClipSourceRow(ctx, { projectId: input.projectId, clipId: resolveRef(ctx, "clips", clipRefs, action.clip), assetKey: asset.assetKey, sourceKind: asset.sourceKind, durationSec: asset.duration, sampleRate: asset.sampleRate, channelCount: asset.channelCount })
        break
      }

      case "clip.midi.set": {
        const clipId = resolveRef(ctx, "clips", clipRefs, action.clip)
        const clip = await ctx.db.get(clipId)

        if (!clip?.midi || clip.projectId !== input.projectId) fail("not-found", "MIDI clip was not found.")
        result = await setClipLegacyMidiRow(ctx, {
          projectId: input.projectId,
          clipId,
          midi: resolveControlMidiActionV1(action, clip.midi),
        })
        break
      }

      case "clip.fades.set": {
        const clipId = resolveRef(ctx, "clips", clipRefs, action.clip)
        const clip = await ctx.db.get(clipId)
        result = !clip ? { changed: false } : await setClipFadesRow(ctx, { projectId: input.projectId, clipId, fades: normalizeClipFades(action.fades, clip.duration) })
        break
      }

      case "clip.audioWarp.set":
        result = await setClipAudioWarpRow(ctx, { projectId: input.projectId, clipId: resolveRef(ctx, "clips", clipRefs, action.clip), audioWarp: normalizeAudioWarp(action.audioWarp) })
        break
      case "clip.color.set":
        result = await setClipColorRow(ctx, { projectId: input.projectId, clipId: resolveRef(ctx, "clips", clipRefs, action.clip), color: action.color ?? undefined })
        break
      case "clip.move":
        result = await moveClipRow(ctx, { projectId: input.projectId, clipId: resolveRef(ctx, "clips", clipRefs, action.clip), trackId: resolveRef(ctx, "tracks", trackRefs, action.track), startSec: action.startSec })
        break
      case "clip.timing.set": {
        const clipId = resolveRef(ctx, "clips", clipRefs, action.clip)
        const clip = await ctx.db.get(clipId)

        if (!clip || clip.projectId !== input.projectId) fail("not-found", "Clip was not found.")
        const nextDuration = action.duration ?? clip.duration

        const patch = {
          startSec: clip.startSec,
          duration: nextDuration,
          leftPadSec: action.leftPadSec,
          bufferOffsetSec: action.bufferOffsetSec,
          midiOffsetBeats: action.midiOffsetBeats,
          fades: clip.midi || action.fadeInSec === undefined && action.fadeOutSec === undefined && clip.fades === undefined ? undefined : normalizeClipFades({
                    ...clip.fades,
                    fadeInSec: action.fadeInSec,
                    fadeOutSec: action.fadeOutSec,
                  }, nextDuration),
        }

        const timing = await setClipTimingRow(ctx, {
          projectId: input.projectId,
          clipId,
          patch,
        })

        const gain = action.gain === undefined ? { changed: false } : await setClipGainRow(ctx, { projectId: input.projectId, clipId, gain: action.gain })
        result = { changed: timing.changed || gain.changed }
        break
      }

      case "clip.rename":
        result = await setClipNameRow(ctx, { projectId: input.projectId, clipId: resolveRef(ctx, "clips", clipRefs, action.clip), name: action.name })
        break
      case "clip.delete": {
        const clipId = resolveRef(ctx, "clips", clipRefs, action.clip)
        const ownership = await ctx.db.query("ownerships").withIndex("by_clip", (query: any) => query.eq("clipId", clipId)).unique()

        if (!ownership) throw new Error("Clip ownership was not found.")
        result = await deleteClipRow(ctx, { projectId: input.projectId, clipId, ownershipId: ownership._id })
        break
      }

      case "timeline.range.delete": {
        const patch = timelineRangeDelete

        if (!patch) throw new Error("Timeline range delete patch is unavailable.")

        for (const deletion of patch.clipDeletes) {
          const clipId = requiredId(ctx, "clips", deletion.clipId)
          const ownership = await ctx.db.query("ownerships").withIndex("by_clip", (query: any) => query.eq("clipId", clipId)).unique()

          if (!ownership) throw new Error("Clip ownership was not found.")
          const deletedClip = await ctx.db.get(clipId)

          if (deletedClip) await guardFrozenClipEdit(ctx, deletedClip.trackId, { kind: "clip-delete" })
          await ctx.db.delete(ownership._id)
          await ctx.db.delete(clipId)
        }

        for (const update of patch.clipUpdates) {
          const clipId = requiredId(ctx, "clips", update.clipId)
          const current = await ctx.db.get(clipId)

          if (current) await guardFrozenClipEdit(ctx, current.trackId, { kind: "clip-timing", patch: update.after, current })
          await ctx.db.patch(clipId, {
            startSec: update.after.startSec,
            duration: update.after.duration,
            leftPadSec: update.after.leftPadSec,
            bufferOffsetSec: update.after.bufferOffsetSec,
            midiOffsetBeats: update.after.midiOffsetBeats,
            ...(update.after.fades === undefined ? { fades: undefined } : { fades: update.after.fades }),
            audioWarp: update.after.audioWarp,
          })
        }

        for (const creation of patch.clipCreates) {
          const sourceId = requiredId(ctx, "clips", creation.sourceClipId)
          const source = await ctx.db.get(sourceId)
          const ownership = await ctx.db.query("ownerships").withIndex("by_clip", (query: any) => query.eq("clipId", sourceId)).unique()

          if (!source || !ownership) throw new Error("Range fragment source is unavailable.")
          const windowId = await frozenWindowForNewClip(ctx, source.trackId, { clipKey: clipFreezeKey(source) })
          const { _id, _creationTime, ...sourceFields } = source

          const created = await ctx.db.insert("clips", {
            ...sourceFields,
            startSec: creation.after.startSec,
            duration: creation.after.duration,
            leftPadSec: creation.after.leftPadSec,
            bufferOffsetSec: creation.after.bufferOffsetSec,
            midiOffsetBeats: creation.after.midiOffsetBeats,
            ...(creation.after.fades === undefined ? { fades: undefined } : { fades: creation.after.fades }),
            audioWarp: creation.after.audioWarp,
          })

          if (windowId) await assignClipWindow(ctx, source.trackId, created, windowId)
          await ctx.db.insert("ownerships", {
            projectId: ownership.projectId,
            ownerUserId: ownership.ownerUserId,
            role: ownership.role,
            clipId: created,
          })
          clipRefs.set(creation.placeholderId, created)
          resolvedRefs.push({ entity: "clip", clientRef: creation.placeholderId, id: String(created), persisted: true })
        }

        for (const update of patch.automationUpdates) {
          const trackId = "trackId" in update.identity.target
            ? requiredId(ctx, "tracks", update.identity.target.trackId)
            : undefined

          const rows = await ctx.db.query("automationEnvelopes").withIndex("by_project", (query: any) => query.eq("projectId", input.projectId)).collect()

          const current = rows.find((row: any) => (
            row.targetKind === ("master" in update.identity.target ? "master" : "track")
            && String(row.trackId ?? "") === String(trackId ?? "")
            && row.effectInstanceId === update.identity.effectInstanceId
            && row.parameterId === update.identity.parameterId
          ))

          if (!current) throw new Error("Automation envelope was not found.")
          await guardFrozenDeviceAutomation(ctx, current.trackId, current.parameterId)
          await ctx.db.patch(current._id, { enabled: update.after.enabled, points: update.after.points, ...automationValuesVersionStamp(current.parameterId), updatedAt: Date.now() })
        }

        result = {
          changed: patch.clipDeletes.length > 0
            || patch.clipUpdates.length > 0
            || patch.clipCreates.length > 0
            || patch.automationUpdates.length > 0,
        }
        break
      }

      case "asset.delete": {
        await assertAssetNotFrozen(ctx, input.projectId, action.asset.id)
        const deleted = await deleteSampleRow(ctx, { projectId: input.projectId, assetKey: action.asset.id })

        if (!deleted.asset) {
          result = { changed: false }
          break
        }

        const project = await requireProjectRow(ctx, input.projectId)
        await enqueueR2DeleteRows(ctx, {
          projectId: input.projectId,
          storageNamespace: project.storageNamespace,
          keys: [deleted.asset.r2Key],
          kind: "sample",
          notBefore: recoveryExpiryByAction.get(entry.actionIndex),
        })
        result = { changed: true }
        break
      }

      case "recovery.restore": {
        const recovery = input.recoveries?.get(action.recovery.id)

        if (!recovery) fail("not-found", "Recovery is unavailable.")

        const restoredResult = await restoreRecovery(ctx, edit, {
          projectId: input.projectId,
          recovery,
          actionIndex: entry.actionIndex,
        })

        restored.push(restoredResult)

        for (const mapping of restoredResult.entities) {
          const refs = mapping.entity === "track" ? trackRefs : mapping.entity === "clip" ? clipRefs : mapping.entity === "effect" ? effectRefs : undefined

          if (!refs) continue
          refs.set(`recovery:${mapping.entity}:${action.recovery.id}:${mapping.sourceId}`, requiredId(
            ctx,
            mapping.entity === "track" ? "tracks" : mapping.entity === "clip" ? "clips" : "effects",
            mapping.restoredId,
          ))

          if (mapping.entity === "clip") {
            refs.set(`recovery:clip:${action.recovery.id}`, requiredId(ctx, "clips", mapping.restoredId))
          }
        }

        result = { changed: true }
        break
      }

      case "master.volume.set":
        result = await setProjectMasterVolumeRow(ctx, input.projectId, action.volume)
        break
      case "effect.upsert": {
        const target = action.target.kind === "master"
          ? { targetType: "master" }
          : { targetType: "track", trackId: resolveRef(ctx, "tracks", trackRefs, action.target.track) }

        const existingId = action.effect === undefined
          ? undefined
          : resolveRef(ctx, "effects", effectRefs, action.effect)

        const existing = existingId === undefined ? undefined : await ctx.db.get(existingId)

        if (
          existing
          && (
            existing.projectId !== input.projectId
            || existing.type !== action.effectKind
            || existing.targetType !== target.targetType
            || target.targetType === "track" && String(existing.trackId) !== String(target.trackId)
            || !existing.instanceId
          )
        ) fail("validation", "Effect does not match the requested target and kind.")
        const instanceId = existing?.instanceId ?? createAudioEffectInstanceId()

        const write = target.targetType === "master"
          ? await upsertMasterEffectRow(ctx, edit, {
              projectId: input.projectId,
              type: action.effectKind,
              params: action.params ?? existing?.params ?? normalizeAudioEffectParamsForUpdate(action.effectKind, {}),
              instanceId,
            })
          : await upsertTrackEffectRow(ctx, edit, {
              projectId: input.projectId,
              trackId: target.trackId,
              type: action.effectKind,
              params: action.params ?? existing?.params ?? normalizeAudioEffectParamsForUpdate(action.effectKind, {}),
              instanceId,
            })

        result = write

        if (action.clientRef && write.status !== "invalid") {
          effectRefs.set(action.clientRef, write.effectId)
          resolvedRefs.push({ entity: "effect", clientRef: action.clientRef, id: String(write.effectId), persisted: true })
        }

        break
      }

      case "effect.remove": {
        const effectId = resolveRef(ctx, "effects", effectRefs, action.effect)
        const row = await ctx.db.get(effectId)
        result = action.target.kind === "master"
          ? await removeAudioEffectRow(ctx, edit, { projectId: input.projectId, targetType: "master", effect: action.effectKind, instanceId: row?.instanceId })
          : await removeAudioEffectRow(ctx, edit, { projectId: input.projectId, targetType: "track", trackId: resolveRef(ctx, "tracks", trackRefs, action.target.track), effect: action.effectKind, instanceId: row?.instanceId })
        break
      }

      case "effect.reorder": {
        const order = await Promise.all(action.order.map(async (item: any) => {
          const effectId = resolveRef(ctx, "effects", effectRefs, item.effect)
          const effect = await ctx.db.get(effectId)

          if (!effect?.instanceId || effect.projectId !== input.projectId || effect.type !== item.kind) {
            fail("validation", "Effect reorder includes an incompatible effect.")
          }

          return { id: effect.instanceId, kind: item.kind }
        }))

        result = await reorderAudioEffectRows(ctx, edit, {
          projectId: input.projectId,
          targetType: action.target.kind,
          trackId: action.target.kind === "track" ? resolveRef(ctx, "tracks", trackRefs, action.target.track) : undefined,
          order,
        })
        break
      }

      case "instrument.set": {
        const trackId = resolveRef(ctx, "tracks", trackRefs, action.target.track)
        const rows = currentEffectRows(await ctx.db.query("effects").withIndex("by_track", (query: any) => query.eq("trackId", trackId)).collect())
        const existing = rows.find((row: any) => row.targetType === "track" && (row.type === "instrument" || row.type === "synth"))
        const current = existing ? normalizeTrackInstrumentParams(existing.params) : undefined

        const write = await setTrackInstrumentRow(ctx, edit, {
          projectId: input.projectId,
          trackId,
          instrument: {
            kind: action.instrumentKind,
            instanceId: current?.instanceId ?? entry.generatedInstrumentInstanceId,
            params: action.params ?? (current && current.kind === action.instrumentKind ? current.params : {}),
          },
        })

        result = write
        break
      }

      case "arpeggiator.set": {
        const write = await setArpeggiatorRow(ctx, edit, { projectId: input.projectId, trackId: resolveRef(ctx, "tracks", trackRefs, action.target.track), params: action.params })
        result = write
        break
      }

      case "instrument.remove":
        result = await removeTrackInstrumentRow(ctx, edit, { projectId: input.projectId, trackId: resolveRef(ctx, "tracks", trackRefs, action.target.track) })
        break
      case "arpeggiator.remove":
        result = await removeArpeggiatorRow(ctx, edit, { projectId: input.projectId, trackId: resolveRef(ctx, "tracks", trackRefs, action.target.track) })
        break
      case "automation.set": {
        const effect = action.effect === undefined ? undefined : await ctx.db.get(resolveRef(ctx, "effects", effectRefs, action.effect))
        result = action.target.kind === "master"
          ? await setAutomationEnvelopeRow(ctx, { projectId: input.projectId, targetKind: "master", effectInstanceId: effect?.instanceId, parameterId: action.parameterId, enabled: action.enabled, points: action.points })
          : await setAutomationEnvelopeRow(ctx, { projectId: input.projectId, targetKind: "track", trackId: resolveRef(ctx, "tracks", trackRefs, action.target.track), effectInstanceId: effect?.instanceId, parameterId: action.parameterId, enabled: action.enabled, points: action.points })
        break
      }

      case "automation.delete": {
        const effect = action.effect === undefined ? undefined : await ctx.db.get(resolveRef(ctx, "effects", effectRefs, action.effect))
        result = action.target.kind === "master"
          ? await deleteAutomationEnvelopeRow(ctx, { projectId: input.projectId, targetKind: "master", effectInstanceId: effect?.instanceId, parameterId: action.parameterId })
          : await deleteAutomationEnvelopeRow(ctx, { projectId: input.projectId, targetKind: "track", trackId: resolveRef(ctx, "tracks", trackRefs, action.target.track), effectInstanceId: effect?.instanceId, parameterId: action.parameterId })
        break
      }

      case "midi.mapping.add":
      case "midi.mapping.update": {
        const { mapping } = action
        const effect = mapping.effect === undefined ? undefined : await ctx.db.get(resolveRef(ctx, "effects", effectRefs, mapping.effect))

        const target = mapping.target.kind === "master"
          ? { master: true as const }
          : { trackId: String(resolveRef(ctx, "tracks", trackRefs, mapping.target.track)) }

        result = await setMidiMappingRow(ctx, input.projectId, projectMidiMappingFromDraft(mapping, target, effect?.instanceId))
        break
      }

      case "midi.mapping.restore":
        result = await setMidiMappingRow(ctx, input.projectId, action.mapping)
        break

      case "midi.mapping.remove":
        result = await removeMidiMappingRow(ctx, input.projectId, action.mappingId)
        break

      case "locator.add":
      case "locator.update":
      case "locator.restore":
        result = await setLocatorRow(ctx, input.projectId, action.locator)
        break

      case "locator.remove":
        result = await removeLocatorRow(ctx, input.projectId, action.locatorId)
        break

      case "track.freeze.set":
        result = await setControlTrackFreeze(ctx, {
          projectId: input.projectId, actorId: input.actorId, trackId: resolveRef(ctx, "tracks", trackRefs, action.track), action, changed: entry.changed,
        })
        break

      case "track.freeze.clear":
        result = await clearControlTrackFreeze(ctx, resolveRef(ctx, "tracks", trackRefs, action.track))
        break

      case "sidechain.set": {
        const effect = await ctx.db.get(resolveRef(ctx, "effects", effectRefs, action.effect))

        if (!effect?.instanceId) fail("not-found", "Sidechain effect was not found.")
        result = await setSidechainRouteRow(ctx, { projectId: input.projectId, sourceTrackId: resolveRef(ctx, "tracks", trackRefs, action.source), targetTrackId: resolveRef(ctx, "tracks", trackRefs, action.target), effectInstanceId: effect.instanceId })
        break
      }

      case "sidechain.remove": {
        const effect = await ctx.db.get(resolveRef(ctx, "effects", effectRefs, action.effect))

        if (!effect?.instanceId) fail("not-found", "Sidechain effect was not found.")
        result = await removeSidechainRouteRow(ctx, { projectId: input.projectId, targetTrackId: resolveRef(ctx, "tracks", trackRefs, action.target), effectInstanceId: effect.instanceId })
        break
      }
    }

    if (action.kind === "timeline.range.delete" && deferredRangeRecovery) {
      const recovery = await createRecovery(ctx, {
        projectId: input.projectId,
        actorSubject: input.actorId,
        sourceActionIndex: entry.actionIndex,
        kind: action.kind,
        data: {
          ...deferredRangeRecovery,
          createdClips: deferredRangeRecovery.createdClips.map((creation: any) => {
            const id = clipRefs.get(creation.id)

            if (!id) throw new Error("Range fragment ID is unavailable.")

            return { ...creation, id: String(id) }
          }),
        },
      })

      if (recovery) {
        recoveries.push({ actionIndex: entry.actionIndex, ...recovery })
        recoveryExpiryByAction.set(entry.actionIndex, recovery.expiresAt)
      }
    }

    if (result.changed !== entry.changed) throw new Error(`Planner and executor disagree for action ${entry.actionIndex}.`)
    changed = changed || result.changed
  }

  const persistedRefs = []

  for (const ref of resolvedRefs) {
    const table = ref.entity === "track" ? "tracks" : ref.entity === "clip" ? "clips" : "effects"
    const row = await ctx.db.get(requiredId(ctx, table, ref.id))

    if (row) persistedRefs.push(ref)
  }

  return { changed, resolvedRefs: persistedRefs, recoveries, restored }
}
