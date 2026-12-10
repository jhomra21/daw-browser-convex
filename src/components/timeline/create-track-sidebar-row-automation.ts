import {
  automationTargetKey,
  createAutomationTarget,
  getAutomationParameterOptionsForTarget,
} from "@daw-browser/shared";
import type { Track } from "@daw-browser/timeline-core/types";
import { DEFAULT_AUTOMATION_LANE_HEIGHT } from "~/lib/timeline-utils";
import type { TrackSidebarRowModel } from "./TrackSidebarRow";

// What a track header knows about its automation lanes: which are shown, how tall, and the two commands that show and add them.
export const createTrackSidebarRowAutomation = (track: Track, model: TrackSidebarRowModel) => {
  const { automation, layoutByTrackId, automationMetaByTrackId } = model;
  const sidebar = model.sidebar;

  const selectedSelection = () =>
    automation().lanes.selectedTargetsByOwnerKey[track.id] ?? {
      parameterId: "volume",
    };

  const selectedTargetKey = () =>
    automationTargetKey(
      createAutomationTarget(
        { kind: "track", trackId: track.id },
        selectedSelection().effectInstanceId,
      ),
      selectedSelection().parameterId,
    );

  const requested = () => automation().lanes.visibleByTrackId[track.id] === true;
  const visible = () => track.collapsed !== true && requested();
  const targetKeys = () => automation().lanes.visibleTargetKeysByTrackId[track.id] ?? [];

  const laneHeight = () =>
    automation().lanes.heightsByLaneOwnerKey[track.id] ??
    DEFAULT_AUTOMATION_LANE_HEIGHT;

  const totalHeight = () =>
    layoutByTrackId().get(track.id)?.automationHeightPx ??
    (visible() ? laneHeight() * Math.max(1, targetKeys().length) : 0);

  const canAdd = () => {
    if (!requested()) return false;
    const shown = new Set(targetKeys());

    if (!shown.has(selectedTargetKey())) return true;

    return getAutomationParameterOptionsForTarget(
      automation().lanes.effectInstancesByOwnerKey[track.id] ?? [],
      track.id,
    ).some(
      (option) =>
        !shown.has(
          automationTargetKey(
            createAutomationTarget({ kind: "track", trackId: track.id }, option.effectInstanceId),
            option.parameterId,
          ),
        ),
    );
  };

  const toggleVisibility = () => {
    if (track.collapsed) {
      sidebar().onToggleTrackCollapsed(track.id);

      if (!requested()) automation().actions.toggleTrackVisibility(track.id);

      return;
    }

    automation().actions.toggleTrackVisibility(track.id);
  };

  const addLane = () => {
    if (!canAdd()) return;

    if (track.collapsed) sidebar().onToggleTrackCollapsed(track.id);
    automation().actions.addTrackLane(track.id);
  };

  return {
    meta: () => automationMetaByTrackId().get(track.id),
    visible,
    targetKeys,
    laneHeight,
    totalHeight,
    canAdd,
    toggleVisibility,
    addLane,
  };
};

export type TrackSidebarRowAutomation = ReturnType<typeof createTrackSidebarRowAutomation>;
