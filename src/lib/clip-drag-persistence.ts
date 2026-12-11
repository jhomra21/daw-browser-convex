import { isLocalId, nextTrackColor } from "@daw-browser/shared";
import type { convexApi, convexClient } from "~/lib/convex";
import type { OptimisticGrantScope } from "~/lib/optimistic-grant-scope";
import { createLocalTimelineRepository } from "~/lib/timeline-repository/local-timeline-repository";
import { toLocalTimelineTrack } from "~/lib/timeline-repository/track-row-adapter";
import { buildClipMoveMutationInput } from "~/lib/clip-mutation-args";
import { buildTrackDeleteMutationInput } from "~/lib/track-mutation-args";
import { createOptimisticTrack } from "~/lib/tracks";
import type { Track } from "@daw-browser/timeline-core/types";

type ClipMove = { clipId: string; trackId: Track["id"]; startSec: number };

type ConvexClient = typeof convexClient;

type ConvexApi = typeof convexApi;

type Input = {
  projectId: () => string;
  userId: () => string;
  convexClient: ConvexClient;
  convexApi: ConvexApi;
  insertLocalTrack: (track: Track, index: number) => void;
  removeLocalTrack: (trackId: Track["id"]) => void;
  placementTracks: () => readonly Track[];
  defaultTrackColor?: () => string | undefined;
  grantWrite?: (trackId: Track["id"], scope?: OptimisticGrantScope | null) => void;
};

export const createClipDragPersistence = (input: Input) => {
  const isLocalProject = () => isLocalId("project", input.projectId());

  const deleteEmptyTrack = async (
    trackId: Track["id"],
    scope: { projectId: string; userId: string },
  ) => {
    if (isLocalId("project", scope.projectId)) {
      await createLocalTimelineRepository(scope.projectId).deleteTrack(trackId);
      input.removeLocalTrack(trackId);

      return;
    }

    if (!scope.userId) return;

    const result = await input.convexClient.mutation(
      input.convexApi.tracks.remove,
      buildTrackDeleteMutationInput({ trackId }),
    );

    if (result?.status === "deleted") input.removeLocalTrack(trackId);
  };

  // `isCurrent` reports whether the requesting gesture still owns the result;
  // an obsolete creation is removed instead of being projected or granted.
  const createTrackForDrag = async (kind: Track["kind"], isCurrent: () => boolean) => {
    const projectId = input.projectId();
    const userId = input.userId();
    const tracks = input.placementTracks();
    const index = tracks.length;
    const color = input.defaultTrackColor?.() ?? nextTrackColor(tracks);

    if (isLocalId("project", projectId)) {
      const repository = createLocalTimelineRepository(projectId);
      const row = await repository.createTrack({ index, kind, color });

      if (!isCurrent()) {
        await repository.deleteTrack(row.id).catch(() => null);

        return null;
      }

      const track = toLocalTimelineTrack(row);
      input.insertLocalTrack(track, index);

      return track.id;
    }

    let inserted = false;

    const track = await createOptimisticTrack({
      projectId,
      insertLocalTrack: (track, trackIndex) => {
        if (!isCurrent()) return;
        inserted = true;
        input.insertLocalTrack(track, trackIndex);
      },
      index,
      grantWrite: (trackId, scope) => {
        if (isCurrent()) input.grantWrite?.(trackId, scope);
      },
      grantScope: { projectId, userId },
      kind,
      color,
    });

    if (track && !inserted) {
      await input.convexClient.mutation(
        input.convexApi.tracks.remove,
        buildTrackDeleteMutationInput({ trackId: track.id }),
      ).catch(() => null);

      return null;
    }

    return track?.id ?? null;
  };

  const moveLocalClips = async (moves: ClipMove[]) => {
    await createLocalTimelineRepository(input.projectId()).moveClips(moves);
  };

  const moveCloudClip = async (move: ClipMove, basisTempoBpm: number) => {
    const result = await input.convexClient.mutation(
      input.convexApi.clips.move,
      buildClipMoveMutationInput({
        clipId: move.clipId,
        startSec: move.startSec,
        basisTempoBpm,
        toTrackId: move.trackId,
      }),
    );

    return result?.status === "applied";
  };

  return {
    isLocalProject,
    deleteEmptyTrack,
    createTrackForDrag,
    moveLocalClips,
    moveCloudClip,
  };
};
