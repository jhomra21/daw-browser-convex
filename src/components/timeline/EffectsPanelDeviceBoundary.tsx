import { Show, type Component } from "solid-js";
import type { JSX } from "@solidjs/web";
import TimelineContextMenu, { type TimelineContextMenuItem } from "~/components/timeline/context-menu/timeline-context-menu";
import { DeviceCollapseProvider, safeDeviceContentId, type createEffectsPanelDeviceCollapse, type DeviceCollapseIdentity } from "~/components/timeline/create-effects-panel-device-collapse";
import { EffectsPanelInstrumentFrame } from "~/components/timeline/EffectsPanelInstrumentFrame";
import { instanceLimit } from "~/lib/desktop/vst-instance-failures";

export const EffectsPanelDeviceBoundary: Component<{
  identity: DeviceCollapseIdentity;
  // The effect or processor instance id the native limitation (E6) is keyed by, for a device that has one.
  instanceId?: string;
  canWrite: boolean;
  collapse: ReturnType<typeof createEffectsPanelDeviceCollapse>;
  menuItems: () => TimelineContextMenuItem[];
  // Set on the instrument, the one device of its track: its menu gets Delete device and Delete on the focused device removes it.
  onDelete?: () => void;
  children: JSX.Element;
}> = (props) => {
  const identity = () => props.identity;
  const collapsed = () => props.collapse.isCollapsed(identity());

  return (
    <DeviceCollapseProvider
      collapsed={collapsed}
      toggle={() => props.collapse.toggle(identity())}
      contentId={() => safeDeviceContentId(identity())}
      canWrite={() => props.canWrite}
      nativeLimit={() => props.instanceId === undefined ? undefined : instanceLimit(props.instanceId)}
    >
      <TimelineContextMenu
        items={() => [
          ...props.menuItems(),
          ...(props.onDelete ? [{ kind: "item", label: "Delete device", disabled: !props.canWrite, onSelect: props.onDelete } satisfies TimelineContextMenuItem] : []),
          { kind: "separator" },
          {
            kind: "item",
            label: collapsed() ? "Unfold device" : "Fold device",
            onSelect: () => props.collapse.toggle(identity()),
          },
        ]}
      >
        <Show when={props.onDelete} fallback={props.children}>
          {(onDelete) => <EffectsPanelInstrumentFrame canWrite={props.canWrite} onDelete={onDelete()}>{props.children}</EffectsPanelInstrumentFrame>}
        </Show>
      </TimelineContextMenu>
    </DeviceCollapseProvider>
  );
};
