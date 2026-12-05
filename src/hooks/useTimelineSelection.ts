import { createSignal, onCleanup, type Accessor } from "solid-js";

import { quantizeSecToGrid, TIMELINE_HEADER_HEIGHT } from "~/lib/timeline-utils";
import {
  extendTimelineRangeSelectionToPoint,
  normalizeTimelineRangeSelection,
  snapTimeRangeToGridColumns,
} from "~/lib/timeline-range-selection";
import {
  trackIdsInYRange,
  trackIndexAtY,
  type TimelineTrackLayoutRow,
} from "~/lib/timeline-track-layout";
import type { Track } from "@daw-browser/timeline-core/types";

import type { InsertMarker } from "~/lib/insert-marker";
import { useDrag } from "./useDrag";
import type { TimelineSelectionController } from "~/lib/timeline-selection";

type TimelineSelectionOptions = {
  tracks: Accessor<Track[]>;
  trackLayout: Accessor<TimelineTrackLayoutRow[]>;
  displayTrackIds: Accessor<Track["id"][]>;
  selection: TimelineSelectionController;
  bpm: Accessor<number>;
  gridDenominator: Accessor<number>;
  pixelsPerSecond: Accessor<number>;
  visibleStartSec?: Accessor<number>;
  placeInsertMarker: (marker: InsertMarker) => void;
};

export const rangeTrackIdsThroughDisplayOrder = (
  displayTrackIds: readonly Track["id"][],
  rangeTrackIds: readonly Track["id"][],
  targetTrackId: Track["id"] | undefined,
) => {
  if (!targetTrackId) return rangeTrackIds;
  const targetIndex = displayTrackIds.indexOf(targetTrackId);

  const selectedIndexes = rangeTrackIds.flatMap((trackId) => {
    const index = displayTrackIds.indexOf(trackId);

    return index >= 0 ? [index] : [];
  });

  if (targetIndex < 0) return rangeTrackIds;

  if (selectedIndexes.length === 0) return [targetTrackId];

  return displayTrackIds.slice(
    Math.min(targetIndex, ...selectedIndexes),
    Math.max(targetIndex, ...selectedIndexes) + 1,
  );
};

export const timelinePointerCoordinates = (
  event: Pick<PointerEvent, "clientX" | "clientY">,
  element: {
    scrollLeft: number;
    scrollTop: number;
    getBoundingClientRect: () => Pick<DOMRect, "left" | "top">;
  },
  rulerOffsetPx: number,
  includePhysicalScroll = true,
) => {
  const rect = element.getBoundingClientRect();

  return {
    x: event.clientX - rect.left + (includePhysicalScroll ? (element.scrollLeft || 0) : 0),
    y: event.clientY - rect.top + (element.scrollTop || 0) - rulerOffsetPx,
  };
};

export const timelineTimeAtViewportX = (
  x: number,
  pixelsPerSecond: number,
  visibleStartSec: number,
) => visibleStartSec + x / Math.max(1e-9, pixelsPerSecond);

export const laneClickInsertMarker = (
  event: Pick<PointerEvent, "clientX" | "clientY">,
  lane: {
    element: Parameters<typeof timelinePointerCoordinates>[1];
    rows: readonly TimelineTrackLayoutRow[];
    rulerOffsetPx: number;
    pixelsPerSecond: number;
    visibleStartSec: number;
  },
): InsertMarker => {
  const { x, y } = timelinePointerCoordinates(event, lane.element, 0, false);
  const row = lane.rows[trackIndexAtY(lane.rows, y - lane.rulerOffsetPx)];

  return {
    sec: Math.max(0, timelineTimeAtViewportX(x, lane.pixelsPerSecond, lane.visibleStartSec)),
    trackIds: row ? [row.trackId] : [],
  };
};

type TimelineSelection = {
  marqueeRect: Accessor<{
    x: number;
    y: number;
    width: number;
    height: number;
  } | null>;
  marqueeSurface: Accessor<"scrolling" | "return" | null>;
  onLanePointerDown: (
    event: PointerEvent,
    surface: TimelineLanePointerSurface,
  ) => void;
  extendRangeSelectionToPointer: (
    event: PointerEvent,
    options: TimelineRangePointerOptions,
  ) => boolean;
};

type TimelineLanePointerSurface = {
  kind: "scrolling" | "return";
  element: HTMLDivElement | undefined;
  rows: readonly TimelineTrackLayoutRow[];
  rulerOffsetPx: number;
};

type TimelineRangePointerOptions = {
  element: HTMLDivElement | undefined;
  trackId?: Track["id"];
  rows?: readonly TimelineTrackLayoutRow[];
  rulerOffsetPx?: number;
};

export function useTimelineSelection(
  options: TimelineSelectionOptions,
): TimelineSelection {
  const {
    tracks,
    trackLayout,
    selection,
    bpm,
    gridDenominator,
    placeInsertMarker,
    displayTrackIds,
    visibleStartSec,
  } = options;

  const [marqueeRect, setMarqueeRect] = createSignal<{
    x: number;
    y: number;
    width: number;
    height: number;
  } | null>(null);

  const [marqueeSurface, setMarqueeSurface] = createSignal<
    "scrolling" | "return" | null
  >(null);

  let marqueeActive = false;
  let startX = 0;
  let startY = 0;

  const extendRangeSelectionToPointer = (
    event: PointerEvent,
    pointerOptions: TimelineRangePointerOptions,
  ) => {
    const scrollEl = pointerOptions.element;
    const clickedTrackId = pointerOptions.trackId;
    const rows = pointerOptions.rows ?? trackLayout();
    const rulerOffsetPx = pointerOptions.rulerOffsetPx ?? TIMELINE_HEADER_HEIGHT;
    const currentRange = selection.rangeSelection();

    if (!event.shiftKey || !currentRange || !scrollEl) return false;
    const { x, y } = timelinePointerCoordinates(event, scrollEl, rulerOffsetPx, false);
    const trackIndex = clickedTrackId ? -1 : trackIndexAtY(rows, y);

    const trackId =
      clickedTrackId ??
      (trackIndex >= 0 ? rows[trackIndex]?.trackId : undefined);

    const nextRange = extendTimelineRangeSelectionToPoint(currentRange, {
      timeSec: quantizeSecToGrid(
        (visibleStartSec?.() ?? 0) + x / options.pixelsPerSecond(),
        bpm(),
        gridDenominator(),
      ),
      trackIds: rangeTrackIdsThroughDisplayOrder(
        displayTrackIds(),
        currentRange.trackIds,
        trackId,
      ),
      primaryTrackId: trackId ?? currentRange.primaryTrackId,
    });

    if (nextRange) selection.selectTimeRange(nextRange);
    event.stopPropagation();
    event.preventDefault();

    return true;
  };

  const startLaneDrag = (
    event: PointerEvent,
    surface: TimelineLanePointerSurface,
  ) => {
    const { element: scrollEl, rows, rulerOffsetPx } = surface;
    const ts = tracks();

    if (ts.length === 0 || !scrollEl) return false;
    const trackById = new Map(ts.map((track) => [track.id, track]));

    currentScrollEl = scrollEl;

    const start = timelinePointerCoordinates(event, scrollEl, 0, false);
    startX = start.x;
    startY = start.y;

    const clipElement = event.composedPath().find(
      (target) => target instanceof HTMLElement && target.dataset.timelineClipId,
    );

    const clipId = clipElement instanceof HTMLElement
      ? clipElement.dataset.timelineClipId
      : undefined;

    const laneIndex = trackIndexAtY(rows, startY - rulerOffsetPx);

    const row = laneIndex >= 0 ? rows[laneIndex] : undefined;

    if (!event.shiftKey) {
      const track = row ? trackById.get(row.trackId) : undefined;

      if (track && clipId && event.pointerType !== "touch") {
        selection.selectPrimaryClip({ trackId: track.id, clipId });
      } else if (track) {
        if (
          selection.selectedTrackId() !== track.id ||
          selection.selectedFXTarget() !== track.id ||
          selection.rangeSelection() ||
          selection.selectedClip() ||
          selection.selectedClipIds().size > 0
        ) {
          selection.selectTrackTarget(track.id, { clearClipSelection: true });
        }
      } else {
        if (
          selection.selectedTrackId() ||
          selection.selectedFXTarget() !== "master" ||
          selection.rangeSelection() ||
          selection.selectedClip() ||
          selection.selectedClipIds().size > 0
        ) {
          selection.selectMasterTarget();
        }
      }
    }

    marqueeActive = false;

    placeInsertMarker(laneClickInsertMarker(event, {
      element: scrollEl,
      rows,
      rulerOffsetPx,
      pixelsPerSecond: options.pixelsPerSecond(),
      visibleStartSec: visibleStartSec?.() ?? 0,
    }));

    return true;
  };

  const onLanePointerDown = (
    event: PointerEvent,
    surface: TimelineLanePointerSurface,
  ) => {
    if (
      extendRangeSelectionToPointer(
        event,
        surface,
      )
    ) {
      return;
    }

    if (!startLaneDrag(event, surface)) return;

    const startedOnClipBody = event.composedPath().some(
      (target) => target instanceof HTMLElement && target.dataset.timelineClipId,
    );

    if (event.pointerType === "touch" && startedOnClipBody) return;

    currentRows = surface.rows;
    currentRulerOffsetPx = surface.rulerOffsetPx;
    setMarqueeSurface(surface.kind);
    laneDrag.onPointerDown(event);
  };

  let currentScrollEl: HTMLDivElement | undefined;
  let currentRows: readonly TimelineTrackLayoutRow[] = [];
  let currentRulerOffsetPx = TIMELINE_HEADER_HEIGHT;

  const onLaneDragMove = (event: PointerEvent, scrollEl: HTMLDivElement) => {
    currentScrollEl = scrollEl;

    const current = timelinePointerCoordinates(event, scrollEl, 0, false);
    const currentX = current.x;
    const currentY = current.y;
    const dx = Math.abs(currentX - startX);
    const dy = Math.abs(currentY - startY);

    if (!marqueeActive && (dx > 4 || dy > 4)) marqueeActive = true;

    if (!marqueeActive) return;

    const x = Math.min(startX, currentX);
    const y = Math.min(startY, currentY) - currentRulerOffsetPx;
    const width = Math.abs(currentX - startX);
    const height = Math.abs(currentY - startY);
    const normY = Math.max(0, y);

    setMarqueeRect({ x, y: normY, width, height });

    const primaryIndex = trackIndexAtY(
      currentRows,
      startY - currentRulerOffsetPx,
    );

    const rangeTrackIds =
      height <= 1
        ? (primaryIndex >= 0 ? [currentRows[primaryIndex].trackId] : [])
        : trackIdsInYRange(currentRows, normY, normY + height);

    const primaryTrackId =
      primaryIndex >= 0
        ? currentRows[primaryIndex].trackId
        : (rangeTrackIds[0] ?? null);

    const snappedRange = snapTimeRangeToGridColumns(
      {
        startSec: timelineTimeAtViewportX(
          x,
          options.pixelsPerSecond(),
          visibleStartSec?.() ?? 0,
        ),
        endSec: timelineTimeAtViewportX(
          x + width,
          options.pixelsPerSecond(),
          visibleStartSec?.() ?? 0,
        ),
      },
      bpm(),
      gridDenominator(),
    );

    if (!snappedRange) {
      if (!event.shiftKey) selection.selectMasterTarget();

      return;
    }

    const range = normalizeTimelineRangeSelection({
      startSec: snappedRange.startSec,
      endSec: snappedRange.endSec,
      trackIds: rangeTrackIds,
      primaryTrackId,
    });

    if (range) {
      selection.selectTimeRange(range);

      return;
    }

    if (!event.shiftKey) selection.selectMasterTarget();
  };

  const onLaneDragUp = () => {
    setMarqueeRect(null);
    setMarqueeSurface(null);
    marqueeActive = false;
    currentScrollEl = undefined;
    currentRows = [];
    currentRulerOffsetPx = TIMELINE_HEADER_HEIGHT;
  };

  const laneDrag = useDrag({
    onDragMove: (_, event) => {
      if (currentScrollEl) onLaneDragMove(event, currentScrollEl);
    },
    onDragEnd: onLaneDragUp,
    onDragCancel: onLaneDragUp,
  });

  onCleanup(() => {
    onLaneDragUp();
  });

  return {
    marqueeRect,
    marqueeSurface,
    onLanePointerDown,
    extendRangeSelectionToPointer,
  };
}
