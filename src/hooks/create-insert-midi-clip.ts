import type { Accessor } from "solid-js";
import type { TimeSignature, Track } from "@daw-browser/timeline-core/types";
import type { OptimisticGrantScope } from "~/lib/optimistic-grant-scope";
import { buildCreatedClipSelection, createProjectedClips, createProjectedLocalClips, pushClipCreateHistory, type BatchClipCreateItem } from "~/lib/clip-create";
import { isLocalId } from "@daw-browser/shared";
import { trackColorForClip } from "~/lib/clip-color";
import { buildSharedClipCreateManyOperation, publishSharedTimelineOperation } from "~/lib/shared-timeline-operations-api";
import { frozenRefusalOf } from "~/lib/freeze/frozen-edit-refusal";
import type { ClipBufferWriter } from "~/lib/clip-buffer-cache";
import type { RuntimeClip, RuntimeTrack } from "~/lib/timeline-runtime-types";
import { getTrackHistoryRef } from "~/lib/undo/refs";
import type { HistoryEntry } from "~/lib/undo/types";
import type { TimelineSelectionController } from "~/lib/timeline-selection";

type InsertMidiClipOptions = {
  project: {
    id: Accessor<string | undefined>;
    userId: Accessor<string | undefined>;
  };
  timeline: {
    tracks: Accessor<RuntimeTrack[]>;
    bpm: Accessor<number>;
    timeSignature: Accessor<TimeSignature>;
    selection: TimelineSelectionController;
    canWriteTrack: (trackId: Track["id"]) => boolean;
  };
  clips: {
    insertLocalClip: (trackId: Track["id"], clip: RuntimeClip) => void;
    removeLocalClips: (clipIds: Iterable<string>) => void;
    audioBufferCache: ClipBufferWriter;
    grantClipWrites?: (clipIds: Iterable<string>, scope?: OptimisticGrantScope | null) => void;
  };
  historyPush: (entry: HistoryEntry) => void;
  notify: (title: string, message: string) => void;
};

const isString = (value: unknown): value is string => typeof value === "string";

export const createInsertMidiClipAction = (options: InsertMidiClipOptions) => async () => {
  const projectId = options.project.id();
  const tracks = options.timeline.tracks();
  const range = options.timeline.selection.rangeSelection();
  const selectedClipIds = options.timeline.selection.selectedClipIds();

  const targetTrackIds = range?.trackIds ?? (
    selectedClipIds.size > 0
      ? tracks.flatMap((track) => track.clips.some((clip) => selectedClipIds.has(clip.id)) ? [track.id] : [])
      : options.timeline.selection.selectedTrackId() ? [options.timeline.selection.selectedTrackId()] : []
  );

  const targetTrackIdSet = new Set(targetTrackIds);

  const targetTracks = tracks.filter((track) =>
    targetTrackIdSet.has(track.id)
    && track.kind === "instrument"
    && track.channelRole !== "group"
    && track.channelRole !== "return"
    && options.timeline.canWriteTrack(track.id),
  );

  if (!projectId || targetTracks.length === 0) return;

  const startSec = range?.startSec ?? options.timeline.selection.insertMarker().sec;
  const timeSignature = options.timeline.timeSignature();

  const duration = range
    ? range.endSec - range.startSec
    : 60 / Math.max(1e-6, options.timeline.bpm()) * timeSignature.numerator * 4 / timeSignature.denominator;

  const items: BatchClipCreateItem[] = targetTracks.map((track) => ({
    trackId: track.id,
    clip: {
      name: "MIDI",
      startSec,
      duration,
      midi: { wave: "sine", notes: [] },
      color: trackColorForClip(track.color),
    },
  }));

  const userId = options.project.userId();

  const notifyFrozenRefusal = (error: Error): undefined => {
    const message = frozenRefusalOf(error);

    if (!message) throw error;
    options.notify("Insert MIDI clip refused", message);
  };

  const applyCreated = (created: Awaited<ReturnType<typeof createProjectedLocalClips>>, basisTempoBpm?: number) => {
    if (created.length === 0) return;
    const nextSelection = buildCreatedClipSelection(created);

    if (nextSelection) options.timeline.selection.selectClipGroup(nextSelection);

    for (const item of created) {
      pushClipCreateHistory({
        historyPush: options.historyPush,
        projectId,
        trackId: item.trackId,
        trackRef: getTrackHistoryRef(tracks.find((track) => track.id === item.trackId)),
        clipId: item.clipId,
        clip: item.clip,
        basisTempoBpm,
      });
    }
  };

  if (isLocalId("project", projectId)) {
    const created = await createProjectedLocalClips({
      projectId,
      items,
      insertLocalClip: options.clips.insertLocalClip,
      removeLocalClips: options.clips.removeLocalClips,
      audioBufferCache: options.clips.audioBufferCache,
      canProject: () => options.project.id() === projectId,
    }).catch(notifyFrozenRefusal);

    if (created) applyCreated(created);

    return;
  }

  if (!userId) return;

  const basisTempoBpm = options.timeline.bpm();

  const created = await createProjectedClips({
    projectId,
    items,
    basisTempoBpm,
    createMany: async (payloads, operationId) => {
      const result = await publishSharedTimelineOperation(
        projectId,
        buildSharedClipCreateManyOperation({ items: payloads }, operationId),
      );

      return Array.isArray(result) ? result.map((item) => isString(item) ? item : null) : [];
    },
    insertLocalClip: options.clips.insertLocalClip,
    audioBufferCache: options.clips.audioBufferCache,
    grantClipWrites: options.clips.grantClipWrites,
    grantScope: { projectId, userId },
  }).catch(notifyFrozenRefusal);

  if (created) applyCreated(created, basisTempoBpm);
};
