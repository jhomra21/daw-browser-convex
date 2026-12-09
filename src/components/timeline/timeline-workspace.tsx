import {
  createEffect,
  createMemo,
  createSignal,
  For,
  Show,
  onCleanup,
  onSettled,
  untrack,
  type Accessor,
  type Component,
} from "solid-js";
import type { JSX } from "@solidjs/web";
import GridOverlay from "~/components/timeline/GridOverlay";
import TimelineRuler from "~/components/timeline/TimelineRuler";
import type { LocatorRulerModel } from "./create-timeline-locators";
import type { TimelineRenameModel } from "./create-timeline-rename";
import ArrangementOverview from "~/components/timeline/ArrangementOverview";
import TrackLane from "~/components/timeline/TrackLane";
import { createFrozenTrackStatus } from "~/components/timeline/create-frozen-track-status";
import type { TimelineFreezeCommands } from "~/hooks/create-timeline-freeze-commands";
import type { ClipContextMenuActions } from "~/components/timeline/ClipComponent";
import type { AudioPcmSourceResolver } from "~/lib/audio-pcm-source-resolver";
import type { RecordingTargetLock } from "~/lib/track-recording-target";
import {
  masterAreaHeight,
  masterRowHeight,
  type MasterSidebarModel,
} from "~/components/timeline/MasterSidebarRow";
import TrackSidebar from "~/components/timeline/TrackSidebar";
import AutomationLane from "~/components/timeline/automation-lane";
import { TimelineLeftBrowser } from "~/components/timeline/browser/timeline-left-browser";
import type { TimelineLeftBrowserModel } from "~/lib/timeline-browser/browser-types";
import { MappingBrowser } from "~/components/midi/MappingBrowser";
import { useMidiMapMode } from "~/context/midi-map-mode";
import TimelineOverlays from "~/components/timeline/timeline-overlays";
import { isClipWithinRenderRange } from "~/components/timeline/clip-render-range";
import { resolveClipTabStopId } from "~/lib/timeline-keyboard-navigation";
import {
  DEFAULT_AUTOMATION_LANE_HEIGHT,
  LANE_HEIGHT,
  TIMELINE_HEADER_HEIGHT,
} from "~/lib/timeline-utils";
import type { AudioEngine } from "@daw-browser/audio-engine/audio-engine";
import type { TimelineSelectionController } from "~/lib/timeline-selection";
import type {
  TimeSignature,
  Track,
  TrackId,
} from "@daw-browser/timeline-core/types";
import type { TimelineTrackIndex } from "@daw-browser/timeline-core/track-index";
import type { RuntimeTrack } from "~/lib/timeline-runtime-types";
import type { ClipFades } from "@daw-browser/timeline-core/clip-fades";
import { automationTargetKey, createAutomationTarget } from "@daw-browser/shared";
import type { TimelineWorkspaceAutomationModel } from "~/hooks/useTimelineAutomationController";
import TimelineContextMenu, {
  type TimelineContextMenuItem,
} from "./context-menu/timeline-context-menu";
import {
  buildGroupClipOverviews,
  trackIdsInYRange,
  type TimelineTrackLayout,
  type TimelineTrackLayoutRow,
} from "~/lib/timeline-track-layout";
import { intersectTimelineRangeWithViewport } from "~/lib/timeline-viewport-geometry";
import type { TrackDropTarget } from "~/lib/track-group-ops";
import { createTimelineVerticalScrollSync } from "~/lib/timeline-vertical-scroll-sync";
import type { BrowserVst3Tracks } from "./create-browser-vst3-disabled-tracks";

const createViewportRedrawState = () => {
  const [version, setVersion] = createSignal(0);
  const [devicePixelRatio, setDevicePixelRatio] = createSignal(1);
  const requestRedraw = () => setVersion((value) => value + 1);

  onSettled(() => {
    requestRedraw();
    window.addEventListener("resize", requestRedraw);
    window.visualViewport?.addEventListener("resize", requestRedraw);

    let dprQuery: MediaQueryList | undefined;
    let dprListener: (() => void) | undefined;

    const bindDprListener = () => {
      if (dprQuery && dprListener)
        dprQuery.removeEventListener("change", dprListener);
      setDevicePixelRatio(window.devicePixelRatio || 1);
      dprQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      dprListener = () => {
        requestRedraw();
        bindDprListener();
      };

      dprQuery.addEventListener("change", dprListener);
    };

    bindDprListener();

    return () => {
      window.removeEventListener("resize", requestRedraw);
      window.visualViewport?.removeEventListener("resize", requestRedraw);

      if (dprQuery && dprListener)
        dprQuery.removeEventListener("change", dprListener);
    };
  });

  return { version, devicePixelRatio };
};

type Props = {
  containerRef: (el: HTMLDivElement) => void;
  scrollRef: (el: HTMLDivElement) => void;
  returnSectionRef: (el: HTMLDivElement) => void;
  masterTimelineRef: (el: HTMLDivElement) => void;
  timelineSurfaceRef: (el: HTMLDivElement) => void;
  bottomPanelOffsetPx: number;
  leftBrowser: TimelineLeftBrowserModel;
  durationSec: number;
  pixelsPerSecond: number;
  viewport: {
    visibleRange: { startSec: number; endSec: number };
    overscanRange: { startSec: number; endSec: number };
    width: number;
    pixelsPerSecond: number;
    timeToX: (timeSec: number) => number;
    xToTime: (x: number) => number;
    runwayWidth: number;
    previewVisibleRange: (range: { startSec: number; endSec: number }) => void;
    commitVisibleRange: (range: { startSec: number; endSec: number }) => void;
    onWheel: (event: WheelEvent) => void;
  };
  sidebarWidth: number;
  tracks: RuntimeTrack[];
  dropAtNewTrack: boolean;
  dropTargetLane: number | null;
  browserDropTargetTrackId: Track["id"] | null;
  bpm: number;
  timeSignature: TimeSignature;
  gridDenominator: number;
  gridEnabled: boolean;
  loopEnabled: boolean;
  loopStartSec: number;
  loopEndSec: number;
  playheadSec: number;
  onLocatePlayhead: (sec: number) => void;
  locators: LocatorRulerModel;
  onSetLoopRegion: (startSec: number, endSec: number) => void;
  onLanePointerDown: JSX.EventHandler<HTMLDivElement, PointerEvent>;
  onReturnPointerDown: JSX.EventHandler<HTMLDivElement, PointerEvent>;
  onMasterPointerDown: JSX.EventHandler<HTMLDivElement, PointerEvent>;
  onRulerPointerDown: (event: PointerEvent) => void;
  selection: TimelineSelectionController;
  onClipPointerDown: (
    trackId: Track["id"],
    clipId: string,
    event: PointerEvent,
  ) => void;
  onClipPointerUp: (
    trackId: Track["id"],
    clipId: string,
    event: PointerEvent,
  ) => void;
  onClipResizeStart: (
    trackId: Track["id"],
    clipId: string,
    edge: "left" | "right",
    event: PointerEvent,
  ) => void;
  canEditClipFades: (clipId: string) => boolean;
  onCommitClipFades: (clipId: string, fades: ClipFades, baseline: ClipFades) => void;
  onAddMidiClipToTrack?: (trackId: Track["id"], startSec: number) => void;
  onDeleteTrack: (trackId: Track["id"]) => void;
  clipContextMenu: ClipContextMenuActions;
  ensureClipBuffer: (clipId: string, sampleUrl?: string) => Promise<void>;
  resolveAudioSource: AudioPcmSourceResolver;
  replaceMissingMediaClip: (
    trackId: Track["id"],
    clipId: string,
  ) => Promise<void>;
  removeMissingMediaClip: (
    trackId: Track["id"],
    clipId: string,
  ) => Promise<void>;
  unplayableReason: (clipId: string) => string | undefined;
  trackLookup: TimelineTrackIndex<AudioBuffer>;
  openClipDetailFor: (clipId: string) => void;
  marqueeRect: { x: number; y: number; width: number; height: number } | null;
  marqueeSurface: "scrolling" | "return" | null;
  recording: {
    isRecording: boolean;
    previewStartSec: number | null;
    previewPoints: Array<{ offset: number; amplitude: number }>;
    recordingTrackId: TrackId | null;
    recordArmTrackId: TrackId | null;
    recordingTargetLock: RecordingTargetLock;
  };
  sidebar: {
    currentUserId: string;
    master: MasterSidebarModel;
    subscribeTrackLevels: AudioEngine["subscribeTrackStereoLevels"];
    subscribeMasterLevels: AudioEngine["subscribeMasterStereoLevels"];
    browserVst3Tracks: Accessor<BrowserVst3Tracks>;
    freeze: TimelineFreezeCommands;
    canWriteTrackRouting: (trackId: Track["id"]) => boolean;
    onTrackClick: (trackId: Track["id"]) => void;
    onSendPreview: (
      trackId: Track["id"],
      targetId: Track["id"],
      amount: number,
    ) => void;
    onSendChange: (
      trackId: Track["id"],
      targetId: Track["id"],
      amount: number,
    ) => void;
    onSendCancel: (trackId: Track["id"]) => void;
    onTrackOutputTargetChange: (
      trackId: Track["id"],
      outputTargetId?: Track["id"],
    ) => void;
    onVolumePreview: (
      trackId: Track["id"],
      volume: number,
      muted: boolean,
    ) => void;
    onVolumeChange: (trackId: Track["id"], volume: number) => void;
    onPanPreview: (trackId: Track["id"], pan: number) => void;
    onPanChange: (trackId: Track["id"], pan: number) => void;
    onPanCancel: (trackId: Track["id"], pan: number) => void;
    onToggleMute: (trackId: Track["id"]) => void;
    onToggleSolo: (trackId: Track["id"]) => void;
    onSidebarPointerDown: (event: PointerEvent) => void;
    onToggleRecordArm: (trackId: Track["id"]) => void;
    onDeleteTrack: (trackId: Track["id"]) => void;
    onToggleTrackCollapsed: (trackId: Track["id"]) => void;
    onSetTracksCollapsed: (
      updates: Array<{ trackId: Track["id"]; collapsed: boolean }>,
    ) => void;
    onGroupTracks: (trackIds: Track["id"][]) => void;
    onUngroupTrack: (groupId: Track["id"]) => void;
    onMoveTrackToGroup: (
      trackId: Track["id"],
      groupId: Track["id"] | undefined,
    ) => void;
    onReorderTracks: (trackIds: Track["id"][], target: TrackDropTarget) => void;
    onSetTrackColor: (trackId: Track["id"], color: string | undefined) => void;
    onResetTrackColor: (trackId: Track["id"]) => void;
    onAssignTrackColorToClips: (trackId: Track["id"]) => void;
    onResetClipColors: (trackId: Track["id"]) => void;
    onSelectAllClipsInGroup: (groupId: Track["id"]) => void;
    rename: TimelineRenameModel;
  };
  automation: TimelineWorkspaceAutomationModel;
  trackLayout: TimelineTrackLayout;
};

export default function TimelineWorkspace(props: Props) {
  const mapMode = useMidiMapMode();
  let sidebarScrollElement: HTMLDivElement | undefined;
  let timelineScrollElement: HTMLDivElement | undefined;
  const viewportRedrawState = createViewportRedrawState();
  const [verticalScrollTop, setVerticalScrollTop] = createSignal(0);
  const [verticalClientHeight, setVerticalClientHeight] = createSignal(0);

  const verticalScrollSync = createTimelineVerticalScrollSync({
    onCanonicalScrollTop: setVerticalScrollTop,
  });

  let viewportResizeObserver: ResizeObserver | undefined;
  onCleanup(() => viewportResizeObserver?.disconnect());

  const observeScrollViewport = (element: HTMLDivElement) => {
    timelineScrollElement = element;
    props.scrollRef(element);
    verticalScrollSync.bindTimeline(element);
    setVerticalClientHeight(element.clientHeight);

    viewportResizeObserver = new ResizeObserver(() => {
      setVerticalClientHeight(element.clientHeight);
    });

    viewportResizeObserver.observe(element);
  };

  const verticalWaveformTrackIds = createMemo(() => new Set(trackIdsInYRange(
    props.trackLayout.scrollingRows,
    verticalScrollTop() - TIMELINE_HEADER_HEIGHT - 512,
    verticalScrollTop() + verticalClientHeight() - TIMELINE_HEADER_HEIGHT + 512,
  )));

  const trackById = createMemo(() => props.trackLookup.trackById);
  const frozenTracks = createFrozenTrackStatus({ projectId: () => props.automation.projectId, tracks: () => props.tracks, bpm: () => props.bpm });

  const visibleTracks = createMemo(() =>
    [
      ...props.trackLayout.scrollingRows,
      ...props.trackLayout.returnRows,
    ].flatMap((row) => {
      const track = trackById().get(row.trackId);

      return track ? [track] : [];
    }),
  );

  const selectedTrackIds = createMemo(() => {
    const range = props.selection.rangeSelection();

    if (range) return range.trackIds;
    const selectedTrackId = props.selection.selectedTrackId();

    return selectedTrackId ? [selectedTrackId] : [];
  });

  const collapsedGroupIds = createMemo(() => new Set(
    props.tracks
      .filter((track) => track.channelRole === "group" && track.collapsed === true)
      .map((track) => track.id),
  ));

  const trackHierarchyById = createMemo(() => {
    const hierarchy = new Map<string, string>();

    for (const track of props.tracks) {
      if (track.groupId) hierarchy.set(track.id, track.groupId);
    }

    return hierarchy;
  });

  const groupClipOverviewByTrackId = createMemo(() => (
    buildGroupClipOverviews(
      props.tracks,
      collapsedGroupIds(),
      trackHierarchyById(),
    )
  ));

  const keyboardTracks = createMemo(() => props.tracks.map((track) => ({
    id: track.id,
    collapsed: track.collapsed === true || (track.groupId ? collapsedGroupIds().has(track.groupId) : false),
    clips: track.clips,
  })));

  const clipTabStopId = createMemo(() => resolveClipTabStopId(
    keyboardTracks(),
    props.selection.selectedClip()?.clipId ?? null,
    (clipId) => {
      const clip = props.trackLookup.clipById.get(clipId);

      return clip !== undefined && isClipWithinRenderRange(clip, props.viewport.overscanRange);
    },
  ));

  // Rename opens its editor in the clip, so a clip outside the render range is scrolled into view first (at the same zoom).
  createEffect(
    () => {
      const editing = props.sidebar.rename.editing();
      const clip = editing?.kind === "clip" ? props.trackLookup.clipById.get(editing.id) : undefined;

      return untrack(() => {
        if (!clip || isClipWithinRenderRange(clip, props.viewport.overscanRange)) return undefined;
        const { startSec, endSec } = props.viewport.visibleRange;

        return { startSec: clip.startSec, endSec: clip.startSec + endSec - startSec };
      });
    },
    (range) => {
      if (range) props.viewport.commitVisibleRange(range);
    },
  );

  const trackAreaHeight = () =>
    props.trackLayout.scrollingHeightPx +
    (props.dropAtNewTrack ? LANE_HEIGHT : 0);

  const masterAutomationVisible = () =>
    !props.sidebar.master.collapsed && props.automation.lanes.masterVisible;

  const masterBaseHeight = () =>
    masterRowHeight(props.sidebar.master.collapsed);

  const masterTotalHeight = () =>
    masterAreaHeight(
      props.sidebar.master.collapsed,
      props.automation.lanes.masterVisible,
      props.automation.lanes.masterHeight,
    );

  const returnAreaHeight = () => props.trackLayout.returnHeightPx;

  const stickyFooterHeight = () =>
    returnAreaHeight() + masterTotalHeight();

  const fullHeight = () =>
    TIMELINE_HEADER_HEIGHT + trackAreaHeight() + stickyFooterHeight();

  const scrollContentHeight = () => fullHeight() + props.bottomPanelOffsetPx;

  const masterSelection = () =>
    props.automation.lanes.selectedTargetsByOwnerKey.master ?? {
      parameterId: "volume",
    };

  const masterTarget = () =>
    createAutomationTarget({ kind: "master" }, masterSelection().effectInstanceId);

  const masterTargetKey = () =>
    automationTargetKey(masterTarget(), masterSelection().parameterId);

  const fallbackMenuItems = (): TimelineContextMenuItem[] => [
    { kind: "label", label: "Timeline" },
    {
      kind: "item",
      label: "Show master automation lane",
      disabled: props.automation.lanes.masterVisible,
      onSelect: props.automation.actions.toggleMasterVisibility,
    },
  ];

  const RenderTrackLane: Component<{
    row: TimelineTrackLayoutRow;
    layout: TimelineTrackLayoutRow;
    isDropTarget?: Accessor<boolean>;
    isReturn?: boolean;
  }> = (laneProps) => {
    const track = () => trackById().get(laneProps.row.trackId);

    const visibleTargetKeys = () =>
      props.automation.lanes.visibleTargetKeysByTrackId[laneProps.row.trackId] ?? [];

    const laneHeight = () =>
      props.automation.lanes.heightsByLaneOwnerKey[laneProps.row.trackId] ??
      DEFAULT_AUTOMATION_LANE_HEIGHT;

    return (
      <Show when={track()}>
        {(visibleTrack) => (
          <TrackLane
            track={visibleTrack()}
            timeSignature={props.timeSignature}
            groupClipOverview={
              groupClipOverviewByTrackId().get(laneProps.row.trackId) ?? []
            }
            layout={laneProps.layout}
            isDropTarget={laneProps.isDropTarget}
            selectedClipIds={props.selection.selectedClipIds()}
            clipTabStopId={clipTabStopId()}
            rangeSelection={props.selection.rangeSelection()}
            onClipPointerDown={props.onClipPointerDown}
            onClipPointerUp={props.onClipPointerUp}
            onClipResizeStart={props.onClipResizeStart}
            canEditClipFades={props.canEditClipFades}
            onCommitClipFades={props.onCommitClipFades}
            onAddMidiClip={props.onAddMidiClipToTrack}
            onDeleteTrack={props.onDeleteTrack}
            recordingTargetLock={props.recording.recordingTargetLock}
            clipContextMenu={props.clipContextMenu}
            onRetryMedia={(clipId) => {
              void props.ensureClipBuffer(clipId);
            }}
            onReplaceMedia={(trackId, clipId) => {
              void props.replaceMissingMediaClip(trackId, clipId);
            }}
            onRemoveMissingMedia={(trackId, clipId) => {
              void props.removeMissingMediaClip(trackId, clipId);
            }}
            unplayableReason={props.unplayableReason}
            resolveAudioSource={props.resolveAudioSource}
            bpm={props.bpm}
            pixelsPerSecond={props.pixelsPerSecond}
            visibleRange={props.viewport.visibleRange}
            clipVisibleRange={props.viewport.overscanRange}
            viewportWidthPx={props.viewport.width}
            timeToX={props.viewport.timeToX}
            clientXToTime={(clientX) => {
              const scrollElement = timelineScrollElement;

              return scrollElement
                ? props.viewport.xToTime(clientX - scrollElement.getBoundingClientRect().left)
                : 0;
            }}
            gridEnabled={props.gridEnabled}
            gridDenominator={props.gridDenominator}
            viewportRedrawVersion={viewportRedrawState.version()}
            devicePixelRatio={viewportRedrawState.devicePixelRatio()}
            waveformVisible={
              laneProps.isReturn === true
              || verticalWaveformTrackIds().has(laneProps.row.trackId)
            }
            automation={{
              projectId: props.automation.projectId,
              visible:
                props.automation.lanes.visibleByTrackId[laneProps.row.trackId] === true,
              selections: visibleTargetKeys().flatMap((targetKey) => {
                const selection =
                  props.automation.lanes.selectionByTargetKey.get(targetKey);

                return selection ? [selection] : [];
              }),
              laneHeightPx: laneHeight(),
              envelopeForSelection: (selection) =>
                props.automation.envelopes.byTargetKey.get(
                  automationTargetKey(
                    createAutomationTarget(
                      { kind: "track", trackId: laneProps.row.trackId },
                      selection.effectInstanceId,
                    ),
                    selection.parameterId,
                  ),
                ),
              durationSec: props.durationSec,
              onPreview: props.automation.envelopes.preview,
              onCommit: props.automation.envelopes.commit,
              onCancelPreview: props.automation.envelopes.cancelPreview,
            }}
            onClipDblClick={(_, clipId) => props.openClipDetailFor(clipId)}
          />
        )}
      </Show>
    );
  };

  return (
    <div class="flex-1 flex min-h-0" ref={props.containerRef}>
      <div
        class="min-h-0 shrink-0"
        style={{ height: `calc(100% - ${props.bottomPanelOffsetPx}px)` }}
      >
        <Show when={mapMode.active()} fallback={<TimelineLeftBrowser browser={props.leftBrowser} />}>
          <MappingBrowser widthPx={props.leftBrowser.widthPx} />
        </Show>
      </div>
      <div class="relative min-h-0 min-w-0 flex-1">
        <TimelineContextMenu items={fallbackMenuItems}>
        <div
          data-timeline-scroll-viewport="1"
          class="relative h-full w-full min-w-0 overflow-auto overscroll-x-none"
          ref={(element) => observeScrollViewport(element)}
          onWheel={(event) => props.viewport.onWheel(event)}
        >
          <div
            class="relative flex select-none"
            style={{
              width: `${props.viewport.runwayWidth}px`,
              height: `${scrollContentHeight()}px`,
              "min-height": "100%",
            }}
          >
            <div
              class="relative sticky left-0 flex shrink-0 flex-col"
              ref={props.timelineSurfaceRef}
              style={{
                width: `${props.viewport.width}px`,
              }}
               onPointerDown={(event) => props.onLanePointerDown(event)}
            >
              <ArrangementOverview
                durationSec={props.durationSec}
                width={props.viewport.width}
                tracks={props.tracks}
                visibleRange={props.viewport.visibleRange}
                onPreviewVisibleRange={props.viewport.previewVisibleRange}
                onCommitVisibleRange={props.viewport.commitVisibleRange}
              />
              <TimelineRuler
                durationSec={props.durationSec}
                bpm={props.bpm}
                denom={props.gridDenominator}
                timeSignature={props.timeSignature}
                gridEnabled={props.gridEnabled}
                pixelsPerSecond={props.pixelsPerSecond}
                visibleRange={props.viewport.visibleRange}
                viewportWidthPx={props.viewport.width}
                timeToX={props.viewport.timeToX}
                xToTime={props.viewport.xToTime}
                onPointerDown={props.onRulerPointerDown}
                loopEnabled={props.loopEnabled}
                loopStartSec={props.loopStartSec}
                loopEndSec={props.loopEndSec}
                onSetLoopRegion={props.onSetLoopRegion}
                playheadSec={props.playheadSec}
                onLocatePlayhead={props.onLocatePlayhead}
                locators={props.locators}
              />

              <div
                class="absolute left-0 right-0 bg-timeline-background"
                style={{
                  top: `${TIMELINE_HEADER_HEIGHT}px`,
                  bottom: `${props.bottomPanelOffsetPx}px`,
                }}
              >
                <For each={props.trackLayout.scrollingRows}>
                  {(row, i) => {
                    const isDropTarget = createMemo(
                      () =>
                        props.browserDropTargetTrackId === row.trackId ||
                        (props.browserDropTargetTrackId === null &&
                          props.dropTargetLane === i()),
                    );

                    return (
                      <RenderTrackLane
                        row={row}
                        layout={row}
                        isDropTarget={isDropTarget}
                      />
                    );
                  }}
                </For>
                <TimelineOverlays
                  timeline={{
                    tracks: props.tracks,
                    trackLookup: props.trackLookup,
                    durationSec: props.durationSec,
                    pixelsPerSecond: props.pixelsPerSecond,
                    visibleStartSec: props.viewport.visibleRange.startSec,
                    viewportWidthPx: props.viewport.width,
                    bpm: props.bpm,
                    timeSignature: props.timeSignature,
                    gridDenominator: props.gridDenominator,
                    gridEnabled: props.gridEnabled,
                    loopEnabled: props.loopEnabled,
                    loopStartSec: props.loopStartSec,
                    loopEndSec: props.loopEndSec,
                    playheadSec: props.playheadSec,
                    dropAtNewTrack: props.dropAtNewTrack,
                    marqueeRect:
                      props.marqueeSurface === "scrolling"
                        ? props.marqueeRect
                        : null,
                    rowLayouts: props.trackLayout.scrollingRows,
                    trackAreaHeight: trackAreaHeight(),
                    range: props.selection.rangeSelection(),
                    insertMarker: props.selection.insertMarker(),
                  }}
                  recording={props.recording}
                />
              </div>
              <div
                class="min-h-0 grow shrink-0"
                style={{ "min-height": `${trackAreaHeight()}px` }}
              />
              <div
                class="sticky z-30 box-border shrink-0 border-t border-neutral-800 bg-timeline-background"
                style={{
                  width: `${props.viewport.width}px`,
                  height: `${stickyFooterHeight()}px`,
                  bottom: `${props.bottomPanelOffsetPx}px`,
                }}
              >
                <div
                  class="relative overflow-hidden bg-timeline-background"
                  ref={(element) => {
                    props.returnSectionRef(element);
                  }}
                  style={{ height: `${returnAreaHeight()}px` }}
                   onPointerDown={(event) => props.onReturnPointerDown(event)}
                >
                  <For each={props.trackLayout.returnRows}>
                    {(row) => {
                      const isDropTarget = createMemo(
                        () => props.browserDropTargetTrackId === row.trackId,
                      );

                      return (
                        <div
                        class="absolute left-0 right-0"
                        data-track-id={row.trackId}
                        style={{
                          top: `${row.topPx}px`,
                          height: `${row.heightPx}px`,
                        }}
                      >
                        <RenderTrackLane
                          row={row}
                          layout={{ ...row, topPx: 0 }}
                          isDropTarget={isDropTarget}
                          isReturn
                        />
                      </div>
                      );
                    }}
                  </For>
                  <GridOverlay
                    durationSec={props.durationSec}
                    pixelsPerSecond={props.pixelsPerSecond}
                    visibleStartSec={props.viewport.visibleRange.startSec}
                    viewportWidthPx={props.viewport.width}
                    bpm={props.bpm}
                    denom={props.gridDenominator}
                    timeSignature={props.timeSignature}
                    enabled={props.gridEnabled}
                  />
                  <Show
                    when={
                      props.marqueeSurface === "return"
                        ? props.marqueeRect
                        : null
                    }
                  >
                    {(marquee) => (
                      <div
                        class="pointer-events-none absolute z-20 border border-blue-300/60 bg-blue-400/12"
                        style={{
                          left: `${marquee().x}px`,
                          top: `${marquee().y}px`,
                          width: `${marquee().width}px`,
                          height: `${marquee().height}px`,
                        }}
                      />
                    )}
                  </Show>
                  <Show when={props.selection.rangeSelection()}>
                    {(range) => (
                      <Show when={intersectTimelineRangeWithViewport({
                        range: range(),
                        visibleStartSec: props.viewport.visibleRange.startSec,
                        viewportWidthPx: props.viewport.width,
                        pixelsPerSecond: props.pixelsPerSecond,
                      })}>
                        {(projection) => (
                          <For
                            each={props.trackLayout.returnRows.filter((row) =>
                              range().trackIds.includes(row.trackId),
                            )}
                          >
                            {(row) => (
                              <div
                                class="absolute z-10 pointer-events-none bg-blue-400/12 border-x border-blue-300/30"
                                style={{
                                  left: `${projection().leftPx}px`,
                                  top: `${row.topPx}px`,
                                  width: `${projection().widthPx}px`,
                                  height: `${row.heightPx}px`,
                                }}
                              />
                            )}
                          </For>
                        )}
                      </Show>
                    )}
                  </Show>
                </div>
                <div ref={props.masterTimelineRef}>
                  <div
                    class="relative overflow-hidden bg-timeline-background"
                    style={{ height: `${masterBaseHeight()}px` }}
                     onPointerDown={(event) => props.onMasterPointerDown(event)}
                  >
                    <GridOverlay
                      durationSec={props.durationSec}
                      pixelsPerSecond={props.pixelsPerSecond}
                      visibleStartSec={props.viewport.visibleRange.startSec}
                      viewportWidthPx={props.viewport.width}
                      bpm={props.bpm}
                      denom={props.gridDenominator}
                      timeSignature={props.timeSignature}
                      enabled={props.gridEnabled}
                    />
                    <div class="absolute left-0 right-0 bottom-0 h-px bg-timeline-surface-muted" />
                  </div>
                  <Show when={masterAutomationVisible()}>
                    <div
                      class="border-t border-automation/30 bg-timeline-background/95"
                      style={{
                        height: `${props.automation.lanes.masterHeight}px`,
                      }}
                    >
                      <AutomationLane
                        projectId={props.automation.projectId}
                        target={masterTarget()}
                        parameterId={masterSelection().parameterId}
                        envelope={props.automation.envelopes.byTargetKey.get(
                          masterTargetKey(),
                        )}
                        durationSec={props.durationSec}
                        bpm={props.bpm}
                        timeSignature={props.timeSignature}
                        pixelsPerSecond={props.pixelsPerSecond}
                        visibleStartSec={props.viewport.visibleRange.startSec}
                        viewportWidthPx={props.viewport.width}
                        heightPx={props.automation.lanes.masterHeight}
                        onPreview={props.automation.envelopes.preview}
                        onCommit={props.automation.envelopes.commit}
                        onCancelPreview={props.automation.envelopes.cancelPreview}
                      />
                    </div>
                  </Show>
                </div>
              </div>
              <div
                class="shrink-0"
                style={{ height: `${props.bottomPanelOffsetPx}px` }}
              />
            </div>

          </div>
        </div>
        </TimelineContextMenu>
      </div>
      <TrackSidebar
        scrollRef={(element) => {
          sidebarScrollElement = element;
          verticalScrollSync.bindSidebar(element);
        }}
        sidebar={{
          tracks: visibleTracks(),
          allTracks: props.tracks,
          trackById: trackById(),
          trackLayout: props.trackLayout,
          scrollElement: () => sidebarScrollElement,
          contentHeightPx: scrollContentHeight(),
          selectedTrackId: props.selection.selectedTrackId(),
          selectedTrackIds: selectedTrackIds(),
          sidebarWidth: props.sidebarWidth,
          bottomOffsetPx: props.bottomPanelOffsetPx,
          stickyFooterHeightPx: stickyFooterHeight(),
          master: props.sidebar.master,
          recordArmTrackId: props.recording.recordArmTrackId,
          recordingTargetLock: props.recording.recordingTargetLock,
          currentUserId: props.sidebar.currentUserId,
          subscribeTrackLevels: props.sidebar.subscribeTrackLevels,
          subscribeMasterLevels: props.sidebar.subscribeMasterLevels,
          onTrackClick: props.sidebar.onTrackClick,
          browserVst3Tracks: props.sidebar.browserVst3Tracks,
          frozenTracks,
          freeze: props.sidebar.freeze,
          canWriteTrackRouting: props.sidebar.canWriteTrackRouting,
          onSendPreview: props.sidebar.onSendPreview,
          onSendChange: props.sidebar.onSendChange,
          onSendCancel: props.sidebar.onSendCancel,
          onTrackOutputTargetChange:
            props.sidebar.onTrackOutputTargetChange,
          onVolumePreview: props.sidebar.onVolumePreview,
          onVolumeChange: props.sidebar.onVolumeChange,
          onPanPreview: props.sidebar.onPanPreview,
          onPanChange: props.sidebar.onPanChange,
          onPanCancel: props.sidebar.onPanCancel,
          onToggleMute: props.sidebar.onToggleMute,
          onToggleSolo: props.sidebar.onToggleSolo,
          onSidebarPointerDown: props.sidebar.onSidebarPointerDown,
          onToggleRecordArm: props.sidebar.onToggleRecordArm,
          onDeleteTrack: props.sidebar.onDeleteTrack,
          onToggleTrackCollapsed: props.sidebar.onToggleTrackCollapsed,
          onSetTracksCollapsed: props.sidebar.onSetTracksCollapsed,
          onGroupTracks: props.sidebar.onGroupTracks,
          onUngroupTrack: props.sidebar.onUngroupTrack,
          onMoveTrackToGroup: props.sidebar.onMoveTrackToGroup,
          onReorderTracks: props.sidebar.onReorderTracks,
          onSetTrackColor: props.sidebar.onSetTrackColor,
          onResetTrackColor: props.sidebar.onResetTrackColor,
          onAssignTrackColorToClips:
            props.sidebar.onAssignTrackColorToClips,
          onResetClipColors: props.sidebar.onResetClipColors,
          onSelectAllClipsInGroup:
            props.sidebar.onSelectAllClipsInGroup,
          rename: props.sidebar.rename,
        }}
        automation={props.automation}
      />
    </div>
  );
}
