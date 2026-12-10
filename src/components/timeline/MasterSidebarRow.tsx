import {
  type Component,
  Show,
  createMemo,
} from "solid-js";
import {
  automationEnvelopeValueRange,
  automationTargetKey,
  type AutomationEnvelope,
  type AutomationParameterSelection,
  type AutomationTargetDeviceInstance,
  normalizeMasterVolume,
} from "@daw-browser/shared";
import type { TrackStereoLevels } from "@daw-browser/audio-engine/audio-engine";
import { LANE_HEIGHT, clampAutomationLaneHeight } from "~/lib/timeline-utils";
import { useDrag } from "~/hooks/useDrag";
import { cn } from "~/lib/utils";
import AutomationParameterPicker from "./automation-parameter-picker";
import AutomationLaneHeader from "./AutomationLaneHeader";
import TrackMeter from "./TrackMeter";
import MixerVolumeSlider from "./MixerVolumeSlider";
import TimelineContextMenu, {
  type TimelineContextMenuItem,
} from "./context-menu/timeline-context-menu";

export type MasterSidebarModel = {
  selected: boolean;
  ready: boolean;
  canEditVolume: boolean;
  volume: number;
  collapsed: boolean;
  onClick: () => void;
  onToggleCollapsed: () => void;
  onVolumePreview: (volume: number) => void;
  onVolumeChange: (volume: number) => void;
};

const MASTER_ROW_HEIGHT = Math.round(LANE_HEIGHT / 2);

export const masterRowHeight = (collapsed: boolean) =>
  collapsed ? MASTER_ROW_HEIGHT : LANE_HEIGHT;

export const masterAreaHeight = (
  collapsed: boolean,
  automationVisible: boolean,
  automationHeight: number,
) =>
  masterRowHeight(collapsed) +
  (!collapsed && automationVisible ? automationHeight : 0);

type MasterSidebarRowProps = {
  master: MasterSidebarModel;
  // View > Mixer: shows the volume and the output, as on the track headers.
  mixer: boolean;
  levels: TrackStereoLevels;
  clipped: boolean;
  onResetClip: () => void;
  automation: {
    visible: boolean;
    heightPx: number;
    selected: AutomationParameterSelection;
    effects: readonly AutomationTargetDeviceInstance[];
    automatedTargetKeys: ReadonlySet<string>;
    selectedEnvelope: AutomationEnvelope | undefined;
    evaluatedValuesByTargetKey: ReadonlyMap<string, number>;
    onToggleVisibility: () => void;
    onResizeLane: (heightPx: number) => void;
    onSelectParameter: (selection: AutomationParameterSelection) => void;
    onManualAutomationOverride: () => void;
  };
};

const MasterSidebarRow: Component<MasterSidebarRowProps> = (props) => {
  const master = () => props.master;
  const committedVolume = () => normalizeMasterVolume(master().volume);

  const displayMasterVolume = () =>
    props.automation.evaluatedValuesByTargetKey.get(
      automationTargetKey({ kind: "master" }, "volume"),
    ) ??
    committedVolume();

  const previewVolume = (volume: number) => {
    if (!master().canEditVolume) return;
    const nextVolume = normalizeMasterVolume(volume);
    master().onVolumePreview(nextVolume);
  };

  const commitVolume = (volume: number, previousVolume: number) => {
    if (!master().canEditVolume) return;

    if (volume === previousVolume || volume === committedVolume()) return;
    master().onVolumeChange(volume);
  };

  const cancelVolume = () => {
    master().onVolumePreview(committedVolume());
  };

  const toggleAutomationVisibility = () => {
    if (master().collapsed) {
      master().onToggleCollapsed();

      if (!props.automation.visible) props.automation.onToggleVisibility();

      return;
    }

    props.automation.onToggleVisibility();
  };

  const automationHeight = () => props.automation.heightPx;
  const baseRowHeight = () => masterRowHeight(master().collapsed);

  const rowHeight = () =>
    masterAreaHeight(
      master().collapsed,
      props.automation.visible,
      automationHeight(),
    );

  const volumeAutomated = () =>
    props.automation.automatedTargetKeys.has(
      automationTargetKey({ kind: "master" }, "volume"),
    );

  const volumeEnvelope = createMemo(() =>
    props.automation.selected.parameterId === "volume" &&
    props.automation.selected.effectInstanceId === undefined
      ? props.automation.selectedEnvelope
      : undefined,
  );

  const volumeRange = () =>
    volumeEnvelope()
      ? automationEnvelopeValueRange(volumeEnvelope(), { min: 0, max: 2 })
      : undefined;

  let automationResizeStartY = 0;
  let automationResizeStartHeight = 0;

  const automationResize = useDrag({
    onDragStart: (pos) => {
      automationResizeStartY = pos.y;
      automationResizeStartHeight = automationHeight();
    },
    onDragMove: (pos) => {
      props.automation.onResizeLane(
        clampAutomationLaneHeight(automationResizeStartHeight + pos.y - automationResizeStartY),
      );
    },
  });

  const startAutomationResize = (event: PointerEvent) => {
    event.stopPropagation();
    automationResize.onPointerDown(event);
  };

  const contextMenuItems = (): TimelineContextMenuItem[] => [
    { kind: "label", label: "Master" },
    { kind: "item", label: "Open effects", onSelect: master().onClick },
    {
      kind: "item",
      label: master().collapsed ? "Expand master" : "Collapse master",
      onSelect: master().onToggleCollapsed,
    },
    {
      kind: "item",
      label: props.automation.visible
        ? "Hide master automation lane"
        : "Show master automation lane",
      disabled: master().collapsed,
      onSelect: props.automation.onToggleVisibility,
    },
  ];

  const row = (
    <div
      class={cn(
        master().selected ? "bg-timeline-surface-muted" : "bg-timeline-surface",
      )}
      style={{
        height: `${rowHeight()}px`,
        width: "100%",
      }}
      onClick={() => master().onClick()}
    >
      <div class="flex" style={{ height: `${baseRowHeight()}px` }}>
        <div class="flex min-w-0 flex-1 flex-wrap content-start items-start gap-x-1 bg-muted px-1 pt-1">
          <button
            type="button"
            class="flex h-6 w-4 shrink-0 items-center justify-center text-xs text-foreground/70 hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary"
            onClick={(event) => {
              event.stopPropagation();
              master().onToggleCollapsed();
            }}
            aria-expanded={!master().collapsed ? "true" : "false"}
            aria-label={`${master().collapsed ? "Expand" : "Collapse"} master`}
            title={master().collapsed ? "Expand master" : "Collapse master"}
          >
            <span aria-hidden="true">{master().collapsed ? "▶" : "▼"}</span>
          </button>
          <button
            class="flex h-6 min-w-0 flex-1 items-start justify-start px-0 text-left text-sm font-semibold leading-6 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary"
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              master().onClick();
            }}
            title="Show master effects"
          >
            <span class="truncate">Master</span>
          </button>
          <Show when={props.mixer && !master().collapsed}>
            <div class="flex h-6 basis-full items-center border border-border bg-timeline-background px-2 text-xs text-foreground">
              Master Out
            </div>
          </Show>
        </div>
        <div class="flex shrink-0 flex-col gap-1 py-1 pl-1">
          <div class="flex h-6 shrink-0 items-center">
            <Show when={props.mixer}>
              <div class="mr-1 flex items-center gap-1">
                <div class="relative flex h-5 w-14 items-center">
                  <Show when={master().ready}>
                    <Show when={volumeAutomated()}>
                      <span class="track-automation-indicator absolute right-0 top-0 z-10 h-2 w-2 rounded-full bg-red-500" />
                    </Show>
                    <MixerVolumeSlider
                      value={displayMasterVolume()}
                      disabled={!master().canEditVolume}
                      automated={!!volumeEnvelope()}
                      automationRange={volumeRange()}
                      ariaLabel="Master volume"
                      title="Master volume"
                      mapTargetKey="master"
                      onSelect={() => {
                        props.automation.onSelectParameter({
                          parameterId: "volume",
                        });
                        props.automation.onManualAutomationOverride();
                      }}
                      onPreview={previewVolume}
                      onCommit={commitVolume}
                      onCancel={cancelVolume}
                      onReset={() => master().onVolumeChange(1)}
                    />
                  </Show>
                </div>
                <div class="w-14" />
              </div>
            </Show>
            <div class="flex gap-1">
              {/* The activator and Solo columns of a track header, which the master does not have. */}
              <div class="w-[52px]" />
              <button
                class={cn(
                  "h-5 w-6 border-[0.5px] p-0 text-xs font-bold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary",
                  props.automation.visible
                    ? "border-red-400 bg-red-500/90 text-black"
                    : "border-border bg-timeline-surface-muted text-red-700 dark:text-red-300 hover:bg-red-500/20",
                )}
                type="button"
                aria-pressed={props.automation.visible ? "true" : "false"}
                aria-label={props.automation.visible ? "Hide master automation" : "Show master automation"}
                onClick={(event) => {
                  event.stopPropagation();
                  toggleAutomationVisibility();
                }}
                title={
                  master().collapsed
                    ? "Expand master and show automation"
                    : props.automation.visible
                      ? "Hide master automation lane"
                      : "Show master automation lane"
                }
              >
                A
              </button>
            </div>
          </div>
        </div>
        <TrackMeter
          label="Master clip indicator"
          lit={props.clipped}
          onReset={props.onResetClip}
          left={Math.max(0, Math.min(1, props.levels.left))}
          right={Math.max(0, Math.min(1, props.levels.right))}
        />
      </div>
      <Show when={!master().collapsed && props.automation.visible}>
        <div
          class="relative border-t border-automation/30 bg-timeline-background/95"
          onClick={(event) => event.stopPropagation()}
        >
          <div
            class="absolute inset-x-0 top-0 h-2 -translate-y-1/2 cursor-row-resize"
            onPointerDown={startAutomationResize}
          />
          <AutomationLaneHeader
            heightPx={automationHeight()}
            indentPx={0}
            owner="master"
            hasEnvelope={!!props.automation.selectedEnvelope}
            pointCount={props.automation.selectedEnvelope?.points.length ?? 0}
          >
            <AutomationParameterPicker
              target={{ kind: "master" }}
              effects={props.automation.effects}
              value={props.automation.selected}
              automatedTargetKeys={props.automation.automatedTargetKeys}
              onChange={props.automation.onSelectParameter}
            />
          </AutomationLaneHeader>
        </div>
      </Show>
    </div>
  );

  return (
    <TimelineContextMenu items={contextMenuItems}>{row}</TimelineContextMenu>
  );
};

export default MasterSidebarRow;
