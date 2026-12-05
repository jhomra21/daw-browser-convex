import type { Component } from "solid-js";
import { MenubarContent, MenubarItem, MenubarMenu, MenubarSeparator, MenubarShortcut } from "~/components/ui/menubar";
import { cn } from "~/lib/utils";
import { NativeMenuTrigger } from "../toolbar-context";
import type { TransportControlsProps } from "~/hooks/transport-types";
import { MenuCheckMark } from "./menu-check-mark";
import { nativeMenuItemClass } from "./menu-action-types";

export const TracksMenu: Component<{ tracksMenu: TransportControlsProps["tracksMenu"] }> = (props) => {
  const tracksMenu = () => props.tracksMenu;

  return (
    <MenubarMenu value="tracks">
      <NativeMenuTrigger label="Tracks" />
      <MenubarContent class="border-border bg-popover">
        <MenubarItem
          class={cn(nativeMenuItemClass, "flex w-full items-center gap-2", tracksMenu().syncMix && "text-blue-300")}
          onSelect={tracksMenu().onToggleSyncMix}
        >
          <MenuCheckMark checked={tracksMenu().syncMix} />
          <span>Sync Mix</span>
        </MenubarItem>
        <MenubarSeparator />
        <MenubarItem class={nativeMenuItemClass} onSelect={tracksMenu().onAddTrack}>
          <span>Add Audio Track</span>
          <MenubarShortcut>Shift + T</MenubarShortcut>
        </MenubarItem>
        <MenubarItem
          class={nativeMenuItemClass}
          onSelect={tracksMenu().onAddReturnTrack}
        >
          <span>Add Return Track</span>
          <MenubarShortcut>Shift + R</MenubarShortcut>
        </MenubarItem>
        <MenubarItem
          class={nativeMenuItemClass}
          onSelect={tracksMenu().onAddGroupTrack}
        >
          <span>Add Group Track</span>
          <MenubarShortcut>Shift + G</MenubarShortcut>
        </MenubarItem>
        <MenubarItem
          class={nativeMenuItemClass}
          onSelect={tracksMenu().onAddInstrumentTrack}
        >
          <span>Add Instrument Track</span>
          <MenubarShortcut>Ctrl/Cmd + Shift + T</MenubarShortcut>
        </MenubarItem>
        <MenubarSeparator />
        <MenubarItem
          class={nativeMenuItemClass}
          onSelect={() => tracksMenu().onInsertMidiClip?.()}
        >
          <span>Insert MIDI Clip(s)</span>
          <MenubarShortcut>Ctrl/Cmd + Shift + M</MenubarShortcut>
        </MenubarItem>
      </MenubarContent>
    </MenubarMenu>
  );
};
