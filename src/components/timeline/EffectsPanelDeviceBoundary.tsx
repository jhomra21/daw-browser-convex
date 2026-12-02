import type { Component } from "solid-js";
import type { JSX } from "@solidjs/web";
import TimelineContextMenu, { type TimelineContextMenuItem } from "~/components/timeline/context-menu/timeline-context-menu";
import { DeviceCollapseProvider, safeDeviceContentId, type createEffectsPanelDeviceCollapse, type DeviceCollapseIdentity } from "~/components/timeline/create-effects-panel-device-collapse";
import { instanceLimit } from "~/lib/desktop/vst-instance-failures";

export const EffectsPanelDeviceBoundary: Component<{
  identity: DeviceCollapseIdentity;
  // The effect or processor instance id the native limitation (E6) is keyed by, for a device that has one.
  instanceId?: string;
  canWrite: boolean;
  collapse: ReturnType<typeof createEffectsPanelDeviceCollapse>;
  menuItems: () => TimelineContextMenuItem[];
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
          { kind: "separator" },
          {
            kind: "item",
            label: collapsed() ? "Unfold device" : "Fold device",
            onSelect: () => props.collapse.toggle(identity()),
          },
        ]}
      >
        {props.children}
      </TimelineContextMenu>
    </DeviceCollapseProvider>
  );
};
