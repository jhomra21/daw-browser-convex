import { nameMaxLength } from "@daw-browser/control";
import { DEFAULT_BPM } from "@daw-browser/timeline-core/project-defaults";
import {
  type Component,
  createEffect,
  createMemo,
  onCleanup,
  Show,
} from "solid-js";

import { drawWaveformSignal } from "@daw-browser/waveforms/draw-waveform-signal";
import { useAppPreferences } from "~/context/app-preferences";
import { useClipWaveformViewModel } from "~/hooks/useClipWaveformViewModel";
import {
  incrementPerformanceBenchmarkCounter,
  markPerformanceBenchmark,
  measurePerformanceBenchmark,
} from "~/lib/performance-benchmark-telemetry";
import { clipAppearance } from "~/lib/clip-appearance";
import { resolveClipColor } from "~/lib/clip-color";
import { barIndexAtTime } from "~/lib/musical-time-format";
import { isEventFromDomDescendant } from "~/lib/pointer-event-target";
import { LANE_HEIGHT } from "~/lib/timeline-utils";
import { getTimelineClipViewportSlice } from "~/lib/timeline-viewport-geometry";
import { waveformCanvasSize } from "~/lib/waveform-canvas";
import { resolveWaveformPaintStyle } from "~/lib/waveform-style";
import { cn } from "~/lib/utils";
import type { TimeSignature, Track } from "@daw-browser/timeline-core/types";
import type { RuntimeClip } from "~/lib/timeline-runtime-types";
import type { AudioPcmSourceResolver } from "~/lib/audio-pcm-source-resolver";
import {
  normalizeClipFades,
  normalizedFadeGainAtClipTime,
  type ClipFades,
} from "@daw-browser/timeline-core/clip-fades";
import ClipFadeOverlay, {
  createFadeOverlayInput,
  stabilizeFadeOverlayInput,
  type FadeOverlayInput,
} from "./ClipFadeOverlay";
import type { ClipRangeOverlap } from "~/lib/timeline-range-selection";
import {
  getMidiPreviewNoteLayout,
  getVisibleMidiNoteProjection,
} from "~/lib/timeline-midi-rendering";
import type { TimelineGridIntervals } from "~/lib/timeline-view";
import TimelineContextMenu, { type TimelineContextMenuItem } from "./context-menu/timeline-context-menu";
import { isClipMovePress } from "./clip-gesture-target";
import type { TimelineRenameModel } from "./create-timeline-rename";
import { RenameInput } from "./RenameInput";

export type ClipContextMenuActions = {
  selectClip: (trackId: Track["id"], clipId: string) => void;
  duplicateSelectedClips: () => void;
  deleteSelectedClips: () => void;
  // Splits the clip at the insert marker, which must lie strictly inside it.
  splitClip: (clipId: string) => void;
  canSplitClip: (clipId: string) => boolean;
  // Consolidates the selection this clip belongs to; the reason says why it is refused.
  consolidate: { enabled: boolean; reason: string | undefined; run: () => void };
  // Rename: the menu entry that opens the clip's name editor, and the editor's state.
  rename: TimelineRenameModel;
};

type ClipComponentProps = {
  clip: RuntimeClip;
  trackId: Track["id"];
  trackName: string;
  isSelected: boolean;
  trackMuted: boolean;
  // Roving tab stop: exactly one clip in the arrangement is reachable with Tab.
  isTabStop: boolean;
  onPointerDown: (
    trackId: Track["id"],
    clipId: string,
    e: PointerEvent,
  ) => void;
  onPointerUp: (trackId: Track["id"], clipId: string, e: PointerEvent) => void;
  onResizeStart: (
    trackId: Track["id"],
    clipId: string,
    edge: "left" | "right",
    e: PointerEvent,
  ) => void;
  onDblClick?: (trackId: Track["id"], clipId: string) => void;
  contextMenu: ClipContextMenuActions;
  onRetryMedia: (clipId: string) => void;
  onReplaceMedia: (trackId: Track["id"], clipId: string) => void;
  onRemoveMissingMedia: (trackId: Track["id"], clipId: string) => void;
  // Why the last playback left this clip out, when it did; shown quietly on the clip.
  unplayableReason?: string;
  resolveAudioSource: AudioPcmSourceResolver;
  bpm: number;
  timeSignature: TimeSignature;
  pixelsPerSecond: number;
  // The lane grid's divisions at this zoom, absent when the grid is off; the clip body repeats them as faint lines.
  gridIntervals?: TimelineGridIntervals;
  visibleRange: { startSec: number; endSec: number };
  timeToX: (timeSec: number) => number;
  viewportRedrawVersion: number;
  devicePixelRatio: number;
  waveformVisible?: boolean;
  rangeOverlap: ClipRangeOverlap | null;
  canEditFades: () => boolean;
  onCommitFades: (clipId: string, fades: ClipFades, baseline: ClipFades) => void;
};

const MIN_CLIP_PX = 1;
const WAVEFORM_PAD_Y = 6;
const CLIP_TITLE_HEADER_H = 20;
const AUDIO_WAVEFORM_PADDING_Y = 4;
const DOUBLE_TAP_MS = 700;
const DOUBLE_TAP_DISTANCE_PX = 8;
const SELECTED_TAP_MS = 700;

const createFadeFrameScale = (
  fades: ReturnType<typeof normalizeClipFades>,
  duration: number,
  canvasStartSec: number,
  canvasDurationSec: number,
  sourceStartFrame: number,
  sourceEndFrame: number,
) => (frame: number) => normalizedFadeGainAtClipTime(
  fades,
  duration,
  canvasStartSec
    + ((frame - sourceStartFrame) / Math.max(1, sourceEndFrame - sourceStartFrame)) * canvasDurationSec,
);

type ClipTapState = { key: string; at: number; x: number; y: number; pointerType: string };

type ClipOpenState = { key: string; at: number };

// Native dblclick can be lost when selection remounts the clip; keep the tap window outside the component.
let lastClipTap:
  | ClipTapState
  | undefined;

let lastClipDoubleOpen:
  | ClipOpenState
  | undefined;

// Modifier clicks select only: they never arm a double-tap or open the clip.
const isModifiedClipPress = (event: Pick<MouseEvent, "shiftKey" | "ctrlKey" | "metaKey">) =>
  event.shiftKey || event.ctrlKey || event.metaKey;

const ClipComponent: Component<ClipComponentProps> = (props) => {
  const appPreferences = useAppPreferences();
  let canvasRef: HTMLCanvasElement | undefined;
  let titleBarRef: HTMLDivElement | undefined;
  let waveformFrame: number | undefined;

  let selectedTapStart:
    | { x: number; y: number; at: number }
    | undefined;

  let bodyPressStart: { x: number; y: number } | undefined;

  const renderSlice = createMemo(() => getTimelineClipViewportSlice({
    clipStartSec: props.clip.startSec,
    clipDurationSec: props.clip.duration,
    visibleRange: props.visibleRange,
    pixelsPerSecond: props.pixelsPerSecond,
  }));

  const renderStartSec = () => renderSlice()?.startSec ?? props.clip.startSec;
  const renderEndSec = () => renderSlice()?.endSec ?? props.clip.startSec;

  const clipWidthPx = () =>
    Math.max(
      MIN_CLIP_PX,
      Math.ceil(Math.max(0, renderEndSec() - renderStartSec()) * props.pixelsPerSecond),
    );

  const hasLeftBoundary = () => renderSlice()?.hasLeftBoundary === true;
  const hasRightBoundary = () => renderSlice()?.hasRightBoundary === true;

  const handleWidthPx = () =>
    clipWidthPx() < 18 ? 2 : clipWidthPx() < 28 ? 3 : 6;

  const isGhost = () => props.clip.id.startsWith("__dup_preview:");

  const clipContentColor = createMemo(() => resolveClipColor(
    props.clip.color,
    appPreferences.appearance.themeTokens(),
  ));

  const appearance = createMemo(() => clipAppearance(clipContentColor(), {
    selected: props.isSelected,
    muted: props.trackMuted,
  }));

  const createCurrentFadeOverlayInput = () => createFadeOverlayInput({
    ...props.clip,
    sliceStartSec: renderStartSec() - props.clip.startSec,
    sliceDurationSec: Math.max(0, renderEndSec() - renderStartSec()),
  });

  const fadeOverlayInput = createMemo(
    (previous: FadeOverlayInput | undefined) => {
      const next = createCurrentFadeOverlayInput();

      return previous ? stabilizeFadeOverlayInput(previous, next) : next;
    },
  );

  const waveform = useClipWaveformViewModel({
    clip: () => props.clip,
    cssWidthPx: () => clipWidthPx(),
    projectBpm: () => props.bpm,
    resolveAudioSource: () => props.resolveAudioSource,
    visibleRange: () => props.visibleRange,
    priorityRange: () => props.visibleRange,
    waveformVisible: () => props.waveformVisible !== false,
    backingPixelsPerCssPixel: () => waveformCanvasSize({
      cssWidthPx: clipWidthPx(),
      cssHeightPx: Math.max(1, Math.floor(LANE_HEIGHT - 1)),
      devicePixelRatio: props.devicePixelRatio,
    }).contextScaleX,
  });

  const waveformCanvasStyle = createMemo(() => {
    return {
      width: `${clipWidthPx()}px`,
      height: `${LANE_HEIGHT - 1}px`,
    };
  });

  const overlapProjection = createMemo(() => {
    const overlap = props.rangeOverlap;

    if (!overlap) return null;
    const sliceStart = renderStartSec() - props.clip.startSec;
    const left = Math.max(0, (overlap.offsetSec - sliceStart) * props.pixelsPerSecond);

    const right = Math.min(
      clipWidthPx(),
      (overlap.offsetSec + overlap.durationSec - sliceStart) * props.pixelsPerSecond,
    );

    return { left, width: Math.max(0, right - left) };
  });

  const renaming = () => {
    const editing = props.contextMenu.rename.editing();

    return editing?.kind === "clip" && editing.id === props.clip.id;
  };

  const openClip = () => props.onDblClick?.(props.trackId, props.clip.id);
  const selectClipForMenu = () => props.contextMenu.selectClip(props.trackId, props.clip.id);

  const contextMenuItems = (): TimelineContextMenuItem[] => {
    const items: TimelineContextMenuItem[] = [
      { kind: "label", label: props.clip.name },
      { kind: "item", label: props.clip.midi ? "Open MIDI editor" : "Open sample editor", onSelect: openClip },
      { kind: "item", label: "Rename", shortcut: "⌘R", onSelect: () => props.contextMenu.rename.begin({ kind: "clip", id: props.clip.id }) },
      { kind: "separator" },
      {
        kind: "item",
        label: props.contextMenu.canSplitClip(props.clip.id) ? "Split" : "Split (insert marker is not inside this clip)",
        shortcut: "⌘E",
        disabled: !props.contextMenu.canSplitClip(props.clip.id),
        onSelect: () => props.contextMenu.splitClip(props.clip.id),
      },
      {
        kind: "item",
        label: props.contextMenu.consolidate.reason ? `Consolidate (${props.contextMenu.consolidate.reason})` : "Consolidate",
        shortcut: "⌘J",
        disabled: !props.contextMenu.consolidate.enabled,
        onSelect: props.contextMenu.consolidate.run,
      },
      {
        kind: "item",
        label: "Duplicate",
        shortcut: "⌘D",
        onSelect: props.contextMenu.duplicateSelectedClips,
      },
      {
        kind: "item",
        label: "Delete",
        shortcut: "⌫",
        onSelect: props.contextMenu.deleteSelectedClips,
      },
    ];

    if (mediaStatusLabel()) {
      items.push(
        { kind: "separator" },
        {
          kind: "item",
          label: "Retry media",
          onSelect: () => props.onRetryMedia(props.clip.id),
        },
        {
          kind: "item",
          label: "Replace media",
          onSelect: () => props.onReplaceMedia(props.trackId, props.clip.id),
        },
        {
          kind: "item",
          label: "Remove missing media clip",
          onSelect: () => props.onRemoveMissingMedia(props.trackId, props.clip.id),
        },
      );
    }

    return items;
  };

  const mediaStatusLabel = () => {
    if (props.clip.mediaStatus === "permission-denied") return "Permission needed";

    if (props.clip.mediaStatus === "missing") return "Missing media";

    return null;
  };

  const openFromDoubleTap = () => {
    const now = performance.now();
    const key = `${props.trackId}:${props.clip.id}`;

    if (
      lastClipDoubleOpen?.key === key &&
      now - lastClipDoubleOpen.at < DOUBLE_TAP_MS
    ) return;
    lastClipDoubleOpen = { key, at: now };
    props.onDblClick?.(props.trackId, props.clip.id);
  };

  const isDoubleTap = (event: PointerEvent) => {
    const now = performance.now();
    const previous = lastClipTap;
    const key = `${props.trackId}:${props.clip.id}`;
    lastClipTap = {
      key,
      at: now,
      x: event.clientX,
      y: event.clientY,
      pointerType: event.pointerType,
    };

    if (
      !previous ||
      previous.key !== key ||
      previous.pointerType !== event.pointerType
    ) return false;

    if (now - previous.at > DOUBLE_TAP_MS) return false;

    return (
      Math.abs(event.clientX - previous.x) <= DOUBLE_TAP_DISTANCE_PX &&
      Math.abs(event.clientY - previous.y) <= DOUBLE_TAP_DISTANCE_PX
    );
  };

  // The lane grid's lines (GridOverlay) at the same absolute times: the canvas starts one border pixel inside the clip.
  const drawGridLines = (ctx: CanvasRenderingContext2D, color: string, cssW: number, cssH: number) => {
    const intervals = props.gridIntervals;

    if (!intervals) return;
    const originSec = renderStartSec();
    const pps = props.pixelsPerSecond;
    ctx.fillStyle = color;

    for (const stepSec of [intervals.minorSec, intervals.majorSec]) {
      for (let k = Math.ceil(originSec / stepSec); ; k++) {
        const x = Math.round((k * stepSec - originSec) * pps - 1);

        if (x >= cssW) break;

        if (x >= 0) ctx.fillRect(x, 0, 1, cssH);
      }
    }
  };

  function drawWaveform() {
    incrementPerformanceBenchmarkCounter("waveform.raster-calls");
    const canvas = canvasRef;

    if (!canvas) return;

    if (props.waveformVisible === false) {
      canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);

      return;
    }

    const cssH = Math.max(1, Math.floor(LANE_HEIGHT - 1));

    const canvasSize = waveformCanvasSize({
      cssWidthPx: clipWidthPx(),
      cssHeightPx: cssH,
      devicePixelRatio: props.devicePixelRatio,
    });

    const cssW = canvasSize.cssWidthPx;
    const pxW = canvasSize.backingWidthPx;
    const pxH = canvasSize.backingHeightPx;

    if (canvas.width !== pxW || canvas.height !== pxH) {
      incrementPerformanceBenchmarkCounter("waveform.canvas-resizes");
      canvas.width = pxW;
      canvas.height = pxH;
    }

    const ctx = canvas.getContext("2d");

    if (!ctx) return;
    ctx.setTransform(
      canvasSize.contextScaleX,
      0,
      0,
      canvasSize.contextScaleY,
      0,
      0,
    );
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, cssW, cssH);

    const { content: contentColor, grid: gridColor, pad: silentFill } = appearance();

    const padTop = WAVEFORM_PAD_Y;
    const padBottom = WAVEFORM_PAD_Y;
    const innerH = Math.max(1, cssH - padTop - padBottom);

    const midi = props.clip.midi;

    if (midi && Array.isArray(midi.notes) && midi.notes.length > 0) {
      const spb = 60 / Math.max(1, props.bpm || DEFAULT_BPM);

      const midiOffsetBeats = Math.max(
        0,
        props.clip.midiOffsetBeats ?? 0,
      );

      const midiWindowStart = renderStartSec() - props.clip.startSec;
      const midiWindowDuration = Math.max(1e-6, renderEndSec() - renderStartSec());
      const midiWindowEnd = midiWindowStart + midiWindowDuration;
      let minP = Infinity;
      let maxP = -Infinity;

      for (const note of midi.notes) {
        if (note.pitch < minP) minP = note.pitch;

        if (note.pitch > maxP) maxP = note.pitch;
      }

      if (!Number.isFinite(minP) || !Number.isFinite(maxP)) {
        minP = 60;
        maxP = 72;
      }

      const { noteHeightPx, noteTopPx } = getMidiPreviewNoteLayout({ minPitch: minP, maxPitch: maxP, innerHeightPx: innerH });

      // Grid lines go down first so they sit under the notes instead of cutting through them.
      drawGridLines(ctx, gridColor, cssW, cssH);

      ctx.fillStyle = contentColor;

      for (const note of midi.notes) {
        const noteBeat = note.beat || 0;

        const projection = getVisibleMidiNoteProjection({
          noteBeat,
          noteLength: note.length || 0,
          midiOffsetBeats,
          secondsPerBeat: spb,
          windowStartSec: midiWindowStart,
          windowEndSec: midiWindowEnd,
        });

        if (!projection) continue;
        const { startSec, endSec } = projection;

        const left = Math.max(
          0,
          Math.min(
            cssW,
            Math.floor(((startSec - midiWindowStart) / midiWindowDuration) * cssW),
          ),
        );

        const right = Math.max(
          left + 1,
          Math.min(
            cssW,
            Math.floor(((endSec - midiWindowStart) / midiWindowDuration) * cssW),
          ),
        );

        ctx.fillRect(left, padTop + Math.floor(noteTopPx(note.pitch)), Math.max(1, right - left), noteHeightPx);
      }

      return;
    }

    const layout = waveform.layout();
    const drawCols = layout.drawCols;
    const audioStartPx = layout.audioStartPx;
    const audioEndPx = layout.audioEndPx;
    const renderSegments = waveform.segments();

    if (drawCols <= 0) {
      // Waveform not ready: keep the clip colour and draw only the centre line.
      ctx.strokeStyle = gridColor;
      ctx.beginPath();
      ctx.moveTo(0, Math.floor(cssH / 2) + 0.5);
      ctx.lineTo(cssW, Math.floor(cssH / 2) + 0.5);
      ctx.stroke();

      return;
    }

    // Pads and grid go down before the waveform so the waveform reads on top of them.
    if (audioStartPx > 0) {
      ctx.fillStyle = silentFill;
      ctx.fillRect(0, 0, Math.min(cssW, audioStartPx), cssH);
    }

    if (audioEndPx < cssW) {
      ctx.fillStyle = silentFill;
      ctx.fillRect(Math.max(0, audioEndPx), 0, cssW - Math.max(0, audioEndPx), cssH);
    }

    drawGridLines(ctx, gridColor, cssW, cssH);

    const waveformTop = CLIP_TITLE_HEADER_H + AUDIO_WAVEFORM_PADDING_Y;
    const waveformBoxH = cssH - waveformTop - AUDIO_WAVEFORM_PADDING_Y;
    const fades = normalizeClipFades(props.clip.fades, props.clip.duration);

    const hasEffectiveFade = fades.fadeInStartSec > 0
      || fades.fadeInSec > 0
      || fades.fadeOutSec > 0
      || fades.fadeOutEndSec > 0;

    const waveformSegments = renderSegments;

    if (waveformSegments.length > 0) {
      for (const segment of waveformSegments) {
        const laneCount = Math.max(1, segment.data.channels.length);
        drawWaveformSignal(ctx, {
          data: segment.data,
          sourceStartFrame: segment.sourceStartFrame,
          sourceEndFrame: segment.sourceEndFrame,
          startPx: segment.startPx,
          endPx: segment.endPx,
          topY: waveformTop,
          contentH: waveformBoxH,
          channelCount: laneCount,
          style: resolveWaveformPaintStyle({
            color: contentColor,
            backingScaleY: canvasSize.contextScaleY,
            pointRadius: segment.pointRadius,
          }),
          fadeScaleAtSourceFrame: hasEffectiveFade
            ? createFadeFrameScale(
              fades,
              props.clip.duration,
              segment.canvasStartSec - props.clip.startSec,
              segment.canvasEndSec - segment.canvasStartSec,
              segment.sourceStartFrame,
              segment.sourceEndFrame,
            )
            : undefined,
        });
      }

      return;
    }

    ctx.strokeStyle = gridColor;

    for (let x = audioStartPx; x < audioEndPx; x += 6) {
      ctx.beginPath();
      ctx.moveTo(x, cssH);
      ctx.lineTo(Math.min(audioEndPx, x + 6), 0);
      ctx.stroke();
    }
  }

  const scheduleWaveformDraw = () => {
    if (waveformFrame !== undefined) return;
    // Zoom updates several reactive inputs together. Coalesce their canvas
    // invalidations into the browser's next paint and cancel on unmount.
    waveformFrame = requestAnimationFrame(() => {
      waveformFrame = undefined;
      markPerformanceBenchmark("waveform.raster-start");
      measurePerformanceBenchmark("waveform.raster", drawWaveform);
      markPerformanceBenchmark("waveform.raster-complete");
    });
  };

  createEffect(
    () => {
      void props.viewportRedrawVersion;
      void props.clip;
      void appearance();
      void props.bpm;
      void props.waveformVisible;
      void appPreferences.appearance.themeTokens();
      void props.pixelsPerSecond;
      void props.gridIntervals;
      void props.visibleRange;
      void waveform.segments();
    },
    () => {
      scheduleWaveformDraw();
    },
  );
  onCleanup(() => {
    if (waveformFrame !== undefined) cancelAnimationFrame(waveformFrame);
  });

  const clipElement = (
    <div
      class={cn(
        "group absolute border select-none",
        // The name editor may be wider than a short clip, so it is not clipped and sits above its neighbours.
        renaming() ? "overflow-visible z-30" : "overflow-hidden z-20",
        isGhost()
          ? "border-dashed opacity-60 pointer-events-none"
          : props.isSelected
            ? "ring-1 ring-blue-400/80"
            : "hover:brightness-110",
      )}
      style={{
        top: "0px",
        left: `${props.timeToX(renderStartSec())}px`,
        width: `${clipWidthPx()}px`,
        height: `${LANE_HEIGHT - 1}px`,
        "background-color": appearance().body,
        "border-color": appearance().border,
        "--clip-body": appearance().body,
        "--clip-content": appearance().content,
        "--clip-fade-shade": appearance().fadeShade,
      }}
      role="button"
      aria-label={`${props.clip.name}, ${props.trackName}, bar ${barIndexAtTime(props.clip.startSec, props.bpm, props.timeSignature) + 1}`}
      aria-pressed={props.isSelected ? "true" : "false"}
      tabindex={props.isTabStop ? 0 : -1}
      onFocus={(e) => {
        // Keyboard focus selects like a plain click; pointer focus is already handled by the press.
        if (!props.isSelected && e.currentTarget.matches(":focus-visible")) selectClipForMenu();
      }}
      onKeyDown={(e) => {
        if (e.key !== "Enter" || e.target !== e.currentTarget || isModifiedClipPress(e)) return;
        e.preventDefault();
        e.stopPropagation();
        openFromDoubleTap();
      }}
      onPointerDown={(e) => {
        if (!isEventFromDomDescendant(e)) return;

        if (e.button !== 0) {
          e.stopPropagation();
          selectedTapStart = undefined;

          return;
        }

        const modified = isModifiedClipPress(e);

        // A modified press must not leave a stale tap that turns the next plain click into a double-tap.
        if (modified) lastClipTap = undefined;

        if (!modified && (e.detail >= 2 || isDoubleTap(e))) {
          e.stopPropagation();
          e.preventDefault();
          selectedTapStart = undefined;
          openFromDoubleTap();

          return;
        }

        const startsClipMove = isClipMovePress(
          e.composedPath().filter((target) => target !== undefined),
          titleBarRef,
          clipWidthPx(),
          LANE_HEIGHT - 1,
        );

        if (!startsClipMove) {
          selectedTapStart = undefined;
          bodyPressStart = { x: e.clientX, y: e.clientY };

          return;
        }

        bodyPressStart = undefined;
        selectedTapStart = props.isSelected && !modified
          ? { x: e.clientX, y: e.clientY, at: performance.now() }
          : undefined;
        props.onPointerDown(props.trackId, props.clip.id, e);
      }}
      onDblClick={(e) => {
        if (!isEventFromDomDescendant(e)) return;

        if (isModifiedClipPress(e)) return;
        e.stopPropagation();
        e.preventDefault();
        openFromDoubleTap();
      }}
      onPointerUp={(e) => {
        if (!isEventFromDomDescendant(e)) return;

        if (e.button !== 0) {
          e.stopPropagation();
          selectedTapStart = undefined;

          return;
        }

        const bodyStart = bodyPressStart;
        bodyPressStart = undefined;

        if (
          !bodyStart ||
          (Math.abs(e.clientX - bodyStart.x) <= 4 &&
            Math.abs(e.clientY - bodyStart.y) <= 4)
        ) {
          props.onPointerUp(props.trackId, props.clip.id, e);
        }

        const start = selectedTapStart;
        selectedTapStart = undefined;

        if (!start) return;

        if (performance.now() - start.at > SELECTED_TAP_MS) return;

        if (
          Math.abs(e.clientX - start.x) > DOUBLE_TAP_DISTANCE_PX ||
          Math.abs(e.clientY - start.y) > DOUBLE_TAP_DISTANCE_PX
        ) return;
        openFromDoubleTap();
      }}
      title={`${props.clip.name}`}
      data-timeline-clip="1"
      data-timeline-clip-id={props.clip.id}
    >
      <Show when={hasLeftBoundary() && clipWidthPx() >= 8}>
        <div
          class="absolute inset-y-0 left-0 z-20 flex cursor-ew-resize items-center justify-center select-none text-xs text-foreground/80"
          style={{ width: `${handleWidthPx()}px` }}
          onPointerDown={(e) => {
            e.stopPropagation();

            if (e.button !== 0) return;
            props.onResizeStart(props.trackId, props.clip.id, "left", e);
          }}
        >
          <span class="opacity-0 group-hover:opacity-100 pointer-events-none">[</span>
        </div>
      </Show>
      <Show when={hasRightBoundary() && clipWidthPx() >= 8}>
        <div
          class="absolute inset-y-0 right-0 z-20 flex cursor-ew-resize items-center justify-center select-none text-xs text-foreground/80"
          style={{ width: `${handleWidthPx()}px` }}
          onPointerDown={(e) => {
            e.stopPropagation();

            if (e.button !== 0) return;
            props.onResizeStart(props.trackId, props.clip.id, "right", e);
          }}
        >
          <span class="opacity-0 group-hover:opacity-100 pointer-events-none">]</span>
        </div>
      </Show>

      <Show when={props.waveformVisible !== false}>
        <canvas
          ref={(el) => (canvasRef = el || undefined)}
          aria-hidden="true"
          class="absolute inset-0 size-full pointer-events-none z-10"
          style={waveformCanvasStyle()}
        />
      </Show>
      <ClipFadeOverlay
        clip={fadeOverlayInput()}
        clipName={props.clip.name}
        clipSelected={props.isSelected}
        bpm={props.bpm}
        timeSignature={props.timeSignature}
        canEdit={() => props.canEditFades()}
        onCommit={(fades, baseline) => props.onCommitFades(props.clip.id, fades, baseline)}
      />
      {!props.isSelected && overlapProjection() && (
        <>
          <div
            class="absolute inset-y-0 z-0 pointer-events-none bg-timeline-background"
            style={{
              left: `${overlapProjection()?.left ?? 0}px`,
              width: `${overlapProjection()?.width ?? 0}px`,
            }}
          >
            <div class="absolute inset-0 bg-blue-500/25" />
          </div>
          <div
            class="absolute inset-y-0 z-20 pointer-events-none border-x border-blue-400"
            style={{
              left: `${overlapProjection()?.left ?? 0}px`,
              width: `${overlapProjection()?.width ?? 0}px`,
            }}
          />
        </>
      )}
      {mediaStatusLabel() && (
        <div
          class="absolute inset-0 z-30 flex items-center justify-center gap-1 bg-red-950/75 px-2 text-[10px] font-semibold uppercase tracking-wide text-red-100"
          onPointerDown={(event) => event.stopPropagation()}
          onPointerUp={(event) => event.stopPropagation()}
        >
          <span>{mediaStatusLabel()}</span>
          <button
            class="border border-red-300/40 px-1 py-0.5 text-[9px] text-red-50 hover:bg-red-300/20"
            onClick={(event) => {
              event.stopPropagation();
              props.onRetryMedia(props.clip.id);
            }}
          >
            Retry
          </button>
          <button
            class="border border-red-300/40 px-1 py-0.5 text-[9px] text-red-50 hover:bg-red-300/20"
            onClick={(event) => {
              event.stopPropagation();
              props.onReplaceMedia(props.trackId, props.clip.id);
            }}
          >
            Replace
          </button>
          <button
            class="border border-red-300/40 px-1 py-0.5 text-[9px] text-red-50 hover:bg-red-300/20"
            onClick={(event) => {
              event.stopPropagation();
              props.onRemoveMissingMedia(props.trackId, props.clip.id);
            }}
          >
            Remove
          </button>
        </div>
      )}
      <div
        ref={(element) => (titleBarRef = element)}
        class="absolute left-0 right-0 top-0 z-10 cursor-grab touch-none border-b"
        data-clip-title-bar="true"
        style={{
          height: `${CLIP_TITLE_HEADER_H}px`,
          "background-color": appearance().header,
          "border-color": appearance().separator,
          color: appearance().text,
        }}
      >
        <Show
          when={renaming()}
          fallback={<div class="truncate p-1 text-xs leading-none">{props.clip.name}</div>}
        >
          <RenameInput
            name={props.clip.name}
            label="Clip name"
            maxLength={nameMaxLength}
            class="m-0.5 h-4 w-[calc(100%-4px)] min-w-32 border border-primary bg-timeline-surface px-1 text-xs leading-none text-foreground outline-none"
            onDone={(name) => void props.contextMenu.rename.finish({ kind: "clip", id: props.clip.id }, name)}
          />
        </Show>
        <Show when={props.unplayableReason !== undefined}>
          <span
            data-clip-unplayable="true"
            title={props.unplayableReason}
            class="absolute right-0 top-0 flex h-full select-none items-center px-1 text-[10px] leading-none opacity-70"
            style={{ "background-color": appearance().header }}
          >
            Silent
          </span>
        </Show>
      </div>
    </div>
  );

  return (
    <TimelineContextMenu items={contextMenuItems} onOpenChange={(open) => { if (open && !props.isSelected) selectClipForMenu(); }}>
      {clipElement}
    </TimelineContextMenu>
  );
};

export default ClipComponent;
