import {
  type Accessor,
  type Component,
  For,
  Show,
  type Setter,
  untrack,
} from "solid-js";
import type { TrackStereoLevels } from "@daw-browser/audio-engine/audio-engine";
import {
  type AutomationEnvelope,
  isClipKindCompatibleWithTrack,
} from "@daw-browser/shared";
import { canTrackReceiveAudioClip, getTrackChannelRole } from "@daw-browser/timeline-core/track-routing";
import type { Track } from "@daw-browser/timeline-core/types";
import type { TimelineWorkspaceAutomationModel } from "~/hooks/useTimelineAutomationController";
import type { TimelineTrackLayoutRow } from "~/lib/timeline-track-layout";
import { GROUP_INDENT_PX, GROUP_RAIL_WIDTH, LANE_HEIGHT } from "~/lib/timeline-utils";
import { cn } from "~/lib/utils";
import { RECORDING_TARGET_FINISHING, RECORDING_TARGET_LOCKED_BADGE, RECORDING_TARGET_LOCKED_REASON } from "~/lib/track-recording-target";
import { parseHexColor } from "~/lib/color";
import { instanceLimit } from "~/lib/desktop/vst-instance-failures";
import NativeLimitNotice, { BrowserVst3Notice } from "./native-limit-notice";
import { FrozenTrackNotice } from "./FrozenTrackNotice";
import { trackColorForClip } from "~/lib/clip-color";
import type { TimelineContextMenuItem } from "./context-menu/timeline-context-menu";
import TimelineContextMenu from "./context-menu/timeline-context-menu";
import { createTrackSidebarRowAutomation } from "./create-track-sidebar-row-automation";
import TrackMeter from "./TrackMeter";
import TrackSidebarRowAutomationLanes from "./TrackSidebarRowAutomationLanes";
import TrackSidebarRowMixer from "./TrackSidebarRowMixer";
import TrackSidebarRowName from "./TrackSidebarRowName";
import TrackSidebarRowRouting from "./TrackSidebarRowRouting";
import TrackSidebarRowSends from "./TrackSidebarRowSends";
import TrackSidebarRowToggles from "./TrackSidebarRowToggles";
import type { TrackSidebarModel } from "./TrackSidebar";

export type TrackSidebarRowModel = {
  sidebar: Accessor<TrackSidebarModel>;
  automation: Accessor<TimelineWorkspaceAutomationModel>;
  automationMetaByTrackId: Accessor<
    ReadonlyMap<
      string,
      {
        automatedTargetKeys: ReadonlySet<string>;
        volumeRange?: { min: number; max: number };
        volumeEnvelope?: AutomationEnvelope;
        panRange?: { min: number; max: number };
        panEnvelope?: AutomationEnvelope;
      }
    >
  >;
  appPreferences: {
    timeline: {
      defaultTrackColor: Accessor<string>;
      defaultTrackColorInput: Accessor<string>;
      defaultGroupColor: Accessor<string>;
      defaultGroupColorInput: Accessor<string>;
      mixer: Accessor<boolean>;
    };
  };
  depthByTrackId: Accessor<ReadonlyMap<string, number>>;
  trackNumbersById: Accessor<ReadonlyMap<Track["id"], number>>;
  layoutByTrackId: Accessor<ReadonlyMap<Track["id"], TimelineTrackLayoutRow>>;
  ancestorGroupColorBandsByTrackId: Accessor<
    ReadonlyMap<
      Track["id"],
      Array<{ trackId: Track["id"]; leftPx: number; color: string }>
    >
  >;
  defaultGroupColor: Accessor<string>;
  resolveGroupColor: (color: string | undefined) => string;
  displayTrackName: (track: Track) => string;
  outputTargetName: (track: Track) => string;
  groupTracks: Accessor<Track[]>;
  canWriteTrackRouting: (track: Track) => boolean;
  selectedOutputTargetId: (track: Track) => string;
  returnTracks: Accessor<Track[]>;
  handleTrackCollapseClick: (track: Track, event: MouseEvent) => void;
  isTrackDragBlockedTarget: (target: EventTarget | null) => boolean;
  startTrackDrag: (trackId: Track["id"], event: PointerEvent) => void;
  updateTrackDrag: (event: PointerEvent) => void;
  finishTrackDrag: (event: PointerEvent) => void;
  cancelTrackDrag: (event: PointerEvent) => void;
  suppressTrackClickId: Accessor<Track["id"] | undefined>;
  setSuppressTrackClickId: Setter<Track["id"] | undefined>;
  meters: Record<string, TrackStereoLevels>;
  clippedTracks: Record<string, boolean>;
  resetTrackClip: (trackId: Track["id"]) => void;
  displayVolume: (track: Track) => number;
  displayPan: (track: Track) => number;
  displaySendAmount: (track: Track, targetId: Track["id"]) => number;
  displayMeterLevel: (value: number | undefined) => number;
  quantizeVolume: (volume: number) => number;
  trackVolumeAutomationTargetKey: (trackId: Track["id"]) => string;
  previewTrackVolume: (track: Track, volume: number) => void;
  commitTrackVolume: (
    trackId: Track["id"],
    volume: number,
    previousVolume: number,
  ) => void;
  startAutomationResize: (
    trackId: Track["id"],
    startHeight: number,
    event: PointerEvent,
  ) => void;
  handleOutputTargetChange: (track: Track, value: string) => void;
};

type TrackSidebarRowProps = {
  track: Track;
  model: TrackSidebarRowModel;
};


const TrackSidebarRow: Component<TrackSidebarRowProps> = (props) => {
  const model = untrack(() => props.model);
  const track = untrack(() => props.track);

  const {
    ancestorGroupColorBandsByTrackId,
    appPreferences,
    defaultGroupColor,
    depthByTrackId,
    displayTrackName,
    displayMeterLevel,
    handleTrackCollapseClick,
    isTrackDragBlockedTarget,
    meters,
    clippedTracks,
    resetTrackClip,
    layoutByTrackId,
    trackNumbersById,
    resolveGroupColor,
    startTrackDrag,
    suppressTrackClickId,
    setSuppressTrackClickId,
    updateTrackDrag,
    finishTrackDrag,
    cancelTrackDrag,
  } = model;

  const sidebar = model.sidebar;
  const automation = createTrackSidebarRowAutomation(track, model);

  const lockedByOther =
    !!track.lockedBy && track.lockedBy !== sidebar().currentUserId;

  const isRecordArmed = () => sidebar().recordArmTrackId === track.id;
  const recordingLocked = () => sidebar().recordingTargetLock.holds(track.id);
  const isRecordingTarget = () => sidebar().recordingTargetLock.targetId() === track.id;
  const browserVst3Reason = () => sidebar().browserVst3Tracks().disabled.has(track.id) ? "uses-vst3" : sidebar().browserVst3Tracks().silenced.has(track.id) ? "routes-into-vst3" : undefined;
  const channelRole = getTrackChannelRole(track);
  const trackNumber = () => trackNumbersById().get(track.id) ?? 0;
  const isReturnTrack = channelRole === "return";
  const isGroupTrack = channelRole === "group";
  const depth = () => depthByTrackId().get(track.id) ?? 0;
  const defaultTrackColor = () => appPreferences.timeline.defaultTrackColor();

  const defaultTrackColorInput = () =>
    appPreferences.timeline.defaultTrackColorInput();

  const defaultGroupColorInput = () =>
    appPreferences.timeline.defaultGroupColorInput();

  const configuredDefaultColor = () =>
    isGroupTrack ? defaultGroupColor() : defaultTrackColor();

  const customDefaultColor = () => parseHexColor(configuredDefaultColor(), "");
  const explicitTrackColor = () => parseHexColor(track.color, "");

  const trackColor = () =>
    explicitTrackColor() || customDefaultColor() || undefined;

  const isSelected = () =>
    sidebar().selectedTrackId === track.id ||
    sidebar().selectedTrackIds.includes(track.id);

  const ancestorGroupColorBands = () =>
    ancestorGroupColorBandsByTrackId().get(track.id) ?? [];

  const railHeightPx = () => Math.max(0, clipLaneHeightPx() - 1);
  const muteDisabled = lockedByOther;
  const soloDisabled = lockedByOther;

  const recordDisabled = lockedByOther || !(
    canTrackReceiveAudioClip(track) || isClipKindCompatibleWithTrack(track, "midi")
  );

  const muted = () => !!track.muted;
  const soloed = () => !!track.soloed;

  const rowLayout = () => layoutByTrackId().get(track.id);
  const rowHeightPx = () => rowLayout()?.heightPx ?? LANE_HEIGHT;
  const clipLaneHeightPx = () => rowLayout()?.clipLaneHeightPx ?? LANE_HEIGHT;
  const showMixer = () => appPreferences.timeline.mixer();

  const contextMenuColor = () =>
    parseHexColor(
      track.color,
      isGroupTrack ? defaultGroupColorInput() : defaultTrackColorInput(),
    );

  const freezeCommand = () => sidebar().freeze.forTrack(track.id);

  const trackContextMenuItems = (): TimelineContextMenuItem[] => [
    { kind: "label", label: displayTrackName(track) },
    ...(recordingLocked()
      ? [{ kind: "label" as const, label: RECORDING_TARGET_LOCKED_REASON }]
      : []),
    {
      kind: "item",
      label: "Open effects",
      onSelect: () => sidebar().onTrackClick(track.id),
    },
    {
      kind: "item",
      label: "Rename",
      shortcut: "⌘R",
      onSelect: () => sidebar().rename.begin({ kind: "track", id: track.id }),
    },
    {
      kind: "item",
      label: isGroupTrack
        ? track.collapsed
          ? "Expand group"
          : "Collapse group"
        : "Group track",
      disabled: isReturnTrack || (!isGroupTrack && recordingLocked()),
      onSelect: () => {
        if (isGroupTrack) sidebar().onToggleTrackCollapsed(track.id);
        else sidebar().onGroupTracks([track.id]);
      },
    },
    {
      kind: "item",
      label: track.groupId ? "Remove from group" : "No group",
      disabled: !track.groupId || recordingLocked(),
      onSelect: () => sidebar().onMoveTrackToGroup(track.id, undefined),
    },
    {
      kind: "item",
      label: "Ungroup tracks",
      disabled: !isGroupTrack || recordingLocked(),
      onSelect: () => sidebar().onUngroupTrack(track.id),
    },
    {
      kind: "item",
      label: "Select all clips in group",
      disabled: !isGroupTrack,
      onSelect: () => sidebar().onSelectAllClipsInGroup(track.id),
    },
    {
      kind: "color",
      label: "Track color",
      value: contextMenuColor(),
      onChange: (color) =>
        sidebar().onSetTrackColor(
          track.id,
          parseHexColor(color, contextMenuColor()),
        ),
    },
    {
      kind: "item",
      label: "Reset track color",
      onSelect: () => sidebar().onResetTrackColor(track.id),
    },
    {
      kind: "item",
      label: isGroupTrack
        ? "Assign group colors to clips"
        : "Assign track color to clips",
      disabled: !trackColorForClip(track.color),
      onSelect: () => sidebar().onAssignTrackColorToClips(track.id),
    },
    {
      kind: "item",
      label: isGroupTrack ? "Reset group clip colors" : "Reset clip colors",
      onSelect: () => sidebar().onResetClipColors(track.id),
    },
    { kind: "separator" },
    {
      kind: "item",
      label: muted() ? "Unmute track" : "Mute track",
      disabled: muteDisabled,
      onSelect: () => sidebar().onToggleMute(track.id),
    },
    {
      kind: "item",
      label: soloed() ? "Unsolo track" : "Solo track",
      disabled: soloDisabled,
      onSelect: () => sidebar().onToggleSolo(track.id),
    },
    {
      kind: "item",
      label: isRecordArmed() ? "Disarm recording" : "Arm for recording",
      disabled: recordDisabled,
      onSelect: () => sidebar().onToggleRecordArm(track.id),
    },
    { kind: "separator" },
    {
      kind: "item",
      label: freezeCommand().label,
      shortcut: "Ctrl/Cmd + Alt + Shift + F",
      disabled: freezeCommand().reason !== undefined,
      onSelect: freezeCommand().run,
    },
    ...(freezeCommand().reason ? [{ kind: "label" as const, label: freezeCommand().reason ?? "" }] : []),
    ...(freezeCommand().refreeze
      ? [{ kind: "item" as const, label: "Refreeze Track", disabled: freezeCommand().refreeze?.reason !== undefined, onSelect: () => freezeCommand().refreeze?.run() }]
      : []),
    {
      kind: "item",
      label: freezeCommand().flatten.label,
      disabled: freezeCommand().flatten.reason !== undefined,
      onSelect: freezeCommand().flatten.run,
    },
    ...(freezeCommand().flatten.reason ? [{ kind: "label" as const, label: freezeCommand().flatten.reason ?? "" }] : []),
    {
      kind: "item",
      label: freezeCommand().bounce.label,
      disabled: freezeCommand().bounce.reason !== undefined,
      onSelect: freezeCommand().bounce.run,
    },
    ...(freezeCommand().bounce.reason ? [{ kind: "label" as const, label: freezeCommand().bounce.reason ?? "" }] : []),
    { kind: "separator" },
    {
      kind: "item",
      label: automation.visible()
        ? "Hide automation lane"
        : "Show automation lane",
      onSelect: automation.toggleVisibility,
    },
    {
      kind: "item",
      label: "Add automation lane",
      disabled: !automation.canAdd(),
      onSelect: automation.addLane,
    },
    { kind: "separator" },
    {
      kind: "item",
      label: "Delete track",
      shortcut: "⌫",
      disabled: recordingLocked(),
      onSelect: () => sidebar().onDeleteTrack(track.id),
    },
  ];

  const row = (
    <div
      class={cn(
        "track-row-divider relative",
        isSelected() ? "bg-timeline-surface-muted" : "bg-timeline-surface",
        browserVst3Reason() && "opacity-60",
      )}
      style={{ height: `${rowHeightPx()}px` }}
      onClick={() => {
        if (suppressTrackClickId() === track.id) {
          setSuppressTrackClickId(undefined);

          return;
        }

        sidebar().onTrackClick(track.id);
      }}
      onPointerDown={(event) => {
        if (
          event.target instanceof Element &&
          event.target.closest("[data-track-name]")
        ) {
          startTrackDrag(track.id, event);

          return;
        }

        if (isTrackDragBlockedTarget(event.target)) return;
        startTrackDrag(track.id, event);
      }}
      onPointerMove={updateTrackDrag}
      onPointerUp={finishTrackDrag}
      onPointerCancel={cancelTrackDrag}
      onLostPointerCapture={cancelTrackDrag}
    >
      <For each={ancestorGroupColorBands()}>
        {(band) => (
          <div
            class="absolute top-0 z-10 cursor-pointer border-r border-border"
            style={{
              left: `${band.leftPx}px`,
              width: `${GROUP_RAIL_WIDTH}px`,
              height: `${railHeightPx()}px`,
              background: band.color,
            }}
            onPointerDown={(event) => {
              event.stopPropagation();
              sidebar().onTrackClick(band.trackId);
            }}
            onClick={(event) => event.stopPropagation()}
          />
        )}
      </For>
      <Show when={isGroupTrack && depth() > 0}>
        <div
          class="absolute top-0 z-10 cursor-pointer border-r border-border"
          style={{
            left: `${depth() * GROUP_INDENT_PX}px`,
            width: `${GROUP_RAIL_WIDTH}px`,
            height: `${railHeightPx()}px`,
            background: resolveGroupColor(track.color),
          }}
          onPointerDown={(event) => {
            event.stopPropagation();
            sidebar().onTrackClick(track.id);
          }}
          onClick={(event) => event.stopPropagation()}
        />
      </Show>
      <Show when={isGroupTrack && !track.collapsed}>
        <div
          class="pointer-events-none absolute z-10 h-px bg-border"
          style={{
            top: `${clipLaneHeightPx() - 1}px`,
            left: `${depth() * GROUP_INDENT_PX + GROUP_RAIL_WIDTH}px`,
            right: "0",
          }}
        />
      </Show>

      <div class="flex" style={{ height: `${railHeightPx()}px` }}>
        {/* Like Ableton's track headers, only the name cell carries the track color; it runs the full height of the track and the line sits at its top. */}
        <div
          class="flex min-w-0 flex-1 flex-wrap content-start items-start gap-x-1 overflow-hidden px-1 pt-1"
          style={{
            "margin-left": `${depth() * GROUP_INDENT_PX}px`,
            background: trackColor()
              ? `color-mix(in srgb, ${trackColor()} ${isSelected() ? 55 : 35}%, transparent)`
              : undefined,
          }}
        >
          <button
            type="button"
            class="flex h-6 w-4 shrink-0 items-center justify-center text-xs text-foreground/70 hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary"
            onClick={(event) => {
              event.stopPropagation();
              handleTrackCollapseClick(track, event);
            }}
            aria-expanded={!track.collapsed ? "true" : "false"}
            aria-label={`${track.collapsed ? "Expand" : "Collapse"} track ${trackNumber()}`}
            title={track.collapsed ? "Expand track" : "Collapse track"}
          >
            <span aria-hidden="true">{track.collapsed ? "▶" : "▼"}</span>
          </button>
          <TrackSidebarRowName track={track} model={model} trackNumber={trackNumber()} />
          {/* Routing is Ableton's I/O section; this app has no I/O toggle, so it shows with the Mixer section. */}
          <Show when={showMixer() && !track.collapsed}>
            <TrackSidebarRowRouting
              track={track}
              model={model}
              trackNumber={trackNumber}
              recordingLocked={recordingLocked}
            />
          </Show>
          <BrowserVst3Notice reason={browserVst3Reason()} />
          <FrozenTrackNotice status={sidebar().frozenTracks().get(track.id)} />
          <NativeLimitNotice reason={instanceLimit(track.id)} />
          <Show when={isRecordingTarget()}>
            <span role="status" class="sr-only">
              <Show when={sidebar().recordingTargetLock.state() === "finishing"}>{RECORDING_TARGET_FINISHING} </Show>
              {RECORDING_TARGET_LOCKED_BADGE}. {RECORDING_TARGET_LOCKED_REASON}
            </span>
          </Show>
        </div>

        <div class="flex shrink-0 flex-col gap-1 py-1 pl-1">
          <div class="flex h-6 shrink-0 items-center">
            <Show when={showMixer()}>
              <TrackSidebarRowMixer
                track={track}
                model={model}
                trackNumber={trackNumber}
                lockedByOther={lockedByOther}
              />
            </Show>
            <div class="flex gap-1">
              <TrackSidebarRowToggles
                track={track}
                model={model}
                trackNumber={trackNumber}
                lockedByOther={lockedByOther}
                recordDisabled={recordDisabled}
              />
            </div>
          </div>
          <Show when={!track.collapsed}>
            <div class="flex items-start gap-1">
              <Show when={showMixer()}>
                <TrackSidebarRowSends
                  track={track}
                  model={model}
                  trackNumber={trackNumber}
                  lockedByOther={lockedByOther}
                  recordingLocked={recordingLocked}
                />
              </Show>
              <button
                class={cn(
                  "ml-auto h-5 w-6 shrink-0 border-[0.5px] p-0 text-xs font-bold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary",
                  automation.visible()
                    ? "border-red-400 bg-red-500/90 text-black"
                    : "border-border bg-timeline-surface-muted text-red-700 dark:text-red-300 hover:bg-red-500/20",
                )}
                type="button"
                aria-pressed={automation.visible() ? "true" : "false"}
                aria-label={
                  automation.visible()
                    ? `Hide automation for track ${trackNumber()}`
                    : `Show automation for track ${trackNumber()}`
                }
                onClick={(event) => {
                  event.stopPropagation();
                  automation.toggleVisibility();
                }}
                title={
                  automation.visible()
                    ? "Hide automation lane"
                    : "Show automation lane"
                }
              >
                A
              </button>
            </div>
          </Show>
        </div>

        <TrackMeter
          label={`Track ${trackNumber()} clip indicator`}
          lit={clippedTracks[track.id] === true}
          onReset={() => resetTrackClip(track.id)}
          left={displayMeterLevel(meters[track.id]?.left)}
          right={displayMeterLevel(meters[track.id]?.right)}
        />
      </div>
      <Show when={automation.visible()}>
        <TrackSidebarRowAutomationLanes
          track={track}
          model={model}
          trackNumber={trackNumber()}
          depth={depth()}
          automation={automation}
          topPx={clipLaneHeightPx()}
        />
      </Show>
    </div>
  );

  return (
    <TimelineContextMenu items={trackContextMenuItems}>
      {row}
    </TimelineContextMenu>
  );
};

export default TrackSidebarRow;
