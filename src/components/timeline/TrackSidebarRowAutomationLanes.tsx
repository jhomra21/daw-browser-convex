import { For, type Component } from "solid-js";
import {
  automationTargetKey,
  createAutomationTarget,
  getAutomationParameterOptionsForTarget,
} from "@daw-browser/shared";
import type { Track } from "@daw-browser/timeline-core/types";
import { GROUP_INDENT_PX } from "~/lib/timeline-utils";
import AutomationLaneHeader from "./AutomationLaneHeader";
import AutomationParameterPicker from "./automation-parameter-picker";
import type { TrackSidebarRowAutomation } from "./create-track-sidebar-row-automation";
import type { TrackSidebarRowModel } from "./TrackSidebarRow";

type TrackSidebarRowAutomationLanesProps = {
  track: Track;
  model: TrackSidebarRowModel;
  trackNumber: number;
  depth: number;
  automation: TrackSidebarRowAutomation;
  topPx: number;
};

// The automation lanes under a track's line, one header per lane, drawn over the row below it.
const TrackSidebarRowAutomationLanes: Component<TrackSidebarRowAutomationLanesProps> = (props) => {
  const actions = () => props.model.automation().actions;
  const effects = () => props.model.automation().lanes.effectInstancesByOwnerKey[props.track.id] ?? [];

  return (
    <div
      class="absolute inset-x-0 z-10 border-t border-automation/30 bg-timeline-background/95"
      style={{
        top: `${props.topPx}px`,
        height: `${props.automation.totalHeight()}px`,
      }}
      onClick={(event) => event.stopPropagation()}
    >
      <div
        class="absolute inset-x-0 top-0 h-2 -translate-y-1/2 cursor-row-resize"
        onPointerDown={(event) =>
          props.model.startAutomationResize(props.track.id, props.automation.laneHeight(), event)
        }
      />
      <For each={props.automation.targetKeys()}>
        {(targetKey, index) => {
          const envelope = () => props.model.automation().envelopes.byTargetKey.get(targetKey);

          const selection = () => {
            const currentEnvelope = envelope();

            if (currentEnvelope)
              return {
                parameterId: currentEnvelope.parameterId,
                effectInstanceId: currentEnvelope.target.effectInstanceId,
              };

            return (
              getAutomationParameterOptionsForTarget(effects(), props.track.id).find(
                (option) =>
                  automationTargetKey(
                    createAutomationTarget({ kind: "track", trackId: props.track.id }, option.effectInstanceId),
                    option.parameterId,
                  ) === targetKey,
              ) ?? { parameterId: "volume" }
            );
          };

          return (
            <AutomationLaneHeader
              heightPx={props.automation.laneHeight()}
              indentPx={props.depth * GROUP_INDENT_PX}
              owner={`track ${props.trackNumber}`}
              hasEnvelope={!!envelope()}
              pointCount={envelope()?.points.length ?? 0}
              onAdd={
                index() === props.automation.targetKeys().length - 1 && props.automation.canAdd()
                  ? props.automation.addLane
                  : undefined
              }
              onHide={() => actions().hideTrackLane(props.track.id, targetKey)}
            >
              <AutomationParameterPicker
                target={{ kind: "track", trackId: props.track.id }}
                effects={effects()}
                value={selection()}
                automatedTargetKeys={props.automation.meta()?.automatedTargetKeys}
                onChange={(nextSelection) => {
                  actions().hideTrackLane(props.track.id, targetKey);
                  actions().showTrackLane(props.track.id, nextSelection);
                  actions().selectParameter(props.track.id, nextSelection);
                }}
              />
            </AutomationLaneHeader>
          );
        }}
      </For>
    </div>
  );
};

export default TrackSidebarRowAutomationLanes;
