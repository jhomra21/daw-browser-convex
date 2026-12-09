import { createSignal, onCleanup, type Accessor } from "solid-js";
import type { Track } from "@daw-browser/timeline-core/types";
import { useDrag } from "~/hooks/useDrag";
import { trackLayoutDropIndexAtY, trackLayoutRowAtY, trackLayoutRowIndexAtY, type TimelineTrackLayoutRow } from "~/lib/timeline-track-layout";
import { clientYToTimelineTrackY } from "~/lib/timeline-utils";
import type { BrowserDragPayload, BrowserDragSession, BrowserDropTarget } from "~/lib/timeline-browser/browser-drag-types";

const DRAG_THRESHOLD_PX = 4;

type BrowserDeviceDragOptions = {
  resolvePayload: (itemId: string) => BrowserDragPayload | undefined;
  trackLayout: Accessor<TimelineTrackLayoutRow[]>;
  returnTrackLayout: Accessor<TimelineTrackLayoutRow[]>;
  returnSectionElement: () => HTMLDivElement | undefined;
  masterTimelineElement: () => HTMLDivElement | undefined;
  timelineSurfaceElement: () => HTMLDivElement | undefined;
  scrollElement: () => HTMLDivElement | undefined;
  effectsChainElement: () => HTMLElement | undefined;
  currentEffectsTargetId: Accessor<Track["id"] | "master">;
  canDrop: (payload: BrowserDragPayload, target: BrowserDropTarget) => boolean;
  onDrop: (payload: BrowserDragPayload, target: BrowserDropTarget) => void | Promise<void>;
  /** A drag released where `canDrop` refused it, with the pointer it was released at. */
  onDropRejected: (payload: BrowserDragPayload, pointer: { x: number; y: number }) => void;
};

const pointerPosition = (event: PointerEvent) => ({
  x: event.clientX,
  y: event.clientY,
});

const distanceFromStart = (start: { x: number; y: number }, pointer: { x: number; y: number }) =>
  Math.hypot(pointer.x - start.x, pointer.y - start.y);

type TimelineRect = {
  top: number;
  right: number;
  bottom: number;
  left: number;
};

type TimelineScrollElement = {
  scrollTop: number;
  getBoundingClientRect: () => TimelineRect;
};

type TimelineSurfaceElement = {
  getBoundingClientRect: () => TimelineRect;
};

const isInsideRect = (pointer: { x: number; y: number }, rect: TimelineRect) => (
  pointer.x >= rect.left &&
  pointer.x <= rect.right &&
  pointer.y >= rect.top &&
  pointer.y <= rect.bottom
);

export const resolveTimelineTrackTarget = (
  pointer: { x: number; y: number },
  scrollElement: TimelineScrollElement | undefined,
  timelineSurfaceElement: TimelineSurfaceElement | undefined,
  trackLayout: TimelineTrackLayoutRow[],
): BrowserDropTarget => {
  if (!scrollElement || !timelineSurfaceElement) return { kind: "none" };
  const rect = scrollElement.getBoundingClientRect();
  const surfaceRect = timelineSurfaceElement.getBoundingClientRect();

  if (!isInsideRect(pointer, rect) || pointer.x < surfaceRect.left || pointer.x > surfaceRect.right) {
    return { kind: "none" };
  }

  const timelineY = clientYToTimelineTrackY(pointer.y, scrollElement);
  const laneIndex = trackLayoutDropIndexAtY(trackLayout, timelineY);
  const row = laneIndex >= 0 ? trackLayout[laneIndex] : undefined;

  if (row) return { kind: "track", trackId: row.trackId, laneIndex };

  if (laneIndex >= trackLayout.length) return { kind: "new-track" };

  return { kind: "none" };
};

const resolveReturnTrackTarget = (
  pointer: { x: number; y: number },
  section: HTMLDivElement | undefined,
  rows: TimelineTrackLayoutRow[],
): BrowserDropTarget => {
  if (!section) return { kind: "none" };
  const rect = section.getBoundingClientRect();

  if (!isInsideRect(pointer, rect)) return { kind: "none" };
  const row = trackLayoutRowAtY(rows, pointer.y - rect.top);

  if (!row) return { kind: "none" };
  const laneIndex = trackLayoutRowIndexAtY(rows, pointer.y - rect.top);

  return { kind: "track", trackId: row.trackId, laneIndex };
};

const resolveEffectChainPreview = (
  pointer: { x: number; y: number },
  chainElement: HTMLElement | undefined,
  currentTargetId: Track["id"] | "master",
): Pick<BrowserDragSession, "target" | "effectChainPreview"> | undefined => {
  if (!chainElement) return;
  const chainRect = chainElement.getBoundingClientRect();

  if (!isInsideRect(pointer, chainRect)) return;
  const cards = Array.from(chainElement.querySelectorAll("[data-effect-kind]"));

  for (let index = 0; index < cards.length; index += 1) {
    const card = cards[index];

    if (!(card instanceof HTMLElement)) continue;
    const rect = card.getBoundingClientRect();

    if (pointer.x < rect.left + rect.width / 2) {
      return {
        target: { kind: "effect-chain", targetId: currentTargetId, index },
        effectChainPreview: { x: rect.left, top: rect.top, height: rect.height },
      };
    }
  }

  return {
    target: { kind: "effect-chain", targetId: currentTargetId, index: cards.length },
    effectChainPreview: { x: chainRect.right, top: chainRect.top, height: chainRect.height },
  };
};

export const resolveBrowserDeviceDropTarget = (
  payload: BrowserDragPayload,
  candidates: {
    effectChainTarget?: BrowserDropTarget;
    returnTarget: BrowserDropTarget;
    isOverMasterTimeline: boolean;
    timelineTarget: BrowserDropTarget;
  },
  canDrop: (payload: BrowserDragPayload, target: BrowserDropTarget) => boolean,
): BrowserDropTarget => {
  const target = candidates.effectChainTarget
    ?? (candidates.returnTarget.kind === "track"
      ? candidates.returnTarget
      : candidates.isOverMasterTimeline
      ? { kind: "none" }
      : candidates.timelineTarget);

  if (target.kind === "track" || target.kind === "effect-chain") {
    return canDrop(payload, target) ? target : { kind: "none" };
  }

  if (target.kind === "new-track" && !canDrop(payload, target)) {
    return { kind: "none" };
  }

  return target;
};

const resolveCompatibleTarget = (
  payload: BrowserDragPayload,
  pointer: { x: number; y: number },
  options: BrowserDeviceDragOptions,
): Pick<BrowserDragSession, "target" | "effectChainPreview"> => {
  let effectChain: Pick<BrowserDragSession, "target" | "effectChainPreview"> | undefined;

  if (payload.kind === "audio-effect" || payload.kind === "audio-effect-chain") {
    effectChain = resolveEffectChainPreview(pointer, options.effectsChainElement(), options.currentEffectsTargetId());
  }

  const returnTarget = resolveReturnTrackTarget(
    pointer,
    options.returnSectionElement(),
    options.returnTrackLayout(),
  );

  const masterTimelineElement = options.masterTimelineElement();

  const isOverMasterTimeline = masterTimelineElement
    && isInsideRect(pointer, masterTimelineElement.getBoundingClientRect());

  const timelineTarget: BrowserDropTarget = returnTarget.kind === "track" || isOverMasterTimeline
    ? { kind: "none" }
    : resolveTimelineTrackTarget(
      pointer,
      options.scrollElement(),
      options.timelineSurfaceElement(),
      options.trackLayout(),
    );

  const target = resolveBrowserDeviceDropTarget(payload, {
    effectChainTarget: effectChain?.target,
    returnTarget,
    isOverMasterTimeline: isOverMasterTimeline === true,
    timelineTarget,
  }, options.canDrop);

  return {
    target,
    effectChainPreview: target.kind === "effect-chain"
      ? effectChain?.effectChainPreview
      : undefined,
  };
};

export function createBrowserDeviceDrag(options: BrowserDeviceDragOptions) {
  const [session, setSession] = createSignal<BrowserDragSession>();
  let clickSuppressor: ((event: MouseEvent) => void) | undefined;

  let pending:
    | {
      payload: BrowserDragPayload;
      start: { x: number; y: number };
      ghostOffset: { x: number; y: number };
      ghostSize: { width: number; height: number };
    }
    | undefined;

  const clearClickSuppressor = () => {
    if (!clickSuppressor) return;
    window.removeEventListener("click", clickSuppressor, { capture: true });
    clickSuppressor = undefined;
  };

  const suppressNextClick = () => {
    clearClickSuppressor();

    const handleClick = (event: MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      clearClickSuppressor();
    };

    clickSuppressor = handleClick;
    window.addEventListener("click", handleClick, { capture: true, once: true });
  };

  const cleanup = () => {
    pending = undefined;
    setSession(undefined);
  };

  const drag = useDrag({
    dragCursorClass: "cursor-grabbing",
    preventDefaultOnPointerDown: false,
    onDragMove: (pointer, event) => {
      if (!pending) return;
      const currentSession = session();

      if (currentSession) {
        const target = resolveCompatibleTarget(pending.payload, pointer, options);
        setSession({ ...currentSession, pointer, target: target.target, effectChainPreview: target.effectChainPreview });
        event.preventDefault();

        return;
      }

      if (distanceFromStart(pending.start, pointer) < DRAG_THRESHOLD_PX) return;
      const target = resolveCompatibleTarget(pending.payload, pointer, options);
      setSession({
        payload: pending.payload,
        pointer,
        target: target.target,
        effectChainPreview: target.effectChainPreview,
        ghostOffset: pending.ghostOffset,
        ghostSize: pending.ghostSize,
      });
      event.preventDefault();
    },
    onDragEnd: () => {
      const droppedSession = session();

      if (droppedSession) {
        suppressNextClick();

        if (droppedSession.target.kind !== "none") {
          void Promise.resolve(options.onDrop(droppedSession.payload, droppedSession.target)).catch(() => {});
        } else {
          options.onDropRejected(droppedSession.payload, droppedSession.pointer);
        }
      }

      cleanup();
    },
    onDragCancel: cleanup,
  });

  const onPointerDown = (event: PointerEvent, itemId: string) => {
    if (event.button !== 0) return;

    if (!(event.currentTarget instanceof HTMLElement)) return;
    const payload = options.resolvePayload(itemId);

    if (!payload) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const start = pointerPosition(event);
    pending = {
      payload,
      start,
      ghostOffset: { x: start.x - rect.left, y: start.y - rect.top },
      ghostSize: { width: rect.width, height: rect.height },
    };
    drag.onPointerDown(event);
  };

  onCleanup(() => {
    cleanup();
    clearClickSuppressor();
    drag.cancelDrag();
  });

  return {
    session,
    onPointerDown,
  };
}
