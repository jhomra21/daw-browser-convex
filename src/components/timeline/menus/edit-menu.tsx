import { Show, type Component } from "solid-js";
import { MenubarContent, MenubarItem, MenubarMenu, MenubarSeparator, MenubarShortcut } from "~/components/ui/menubar";
import { NativeMenuTrigger } from "../toolbar-context";
import type { TransportControlsProps } from "~/hooks/transport-types";
import { runUserCommand } from "~/hooks/user-commands";
import { redoShortcutKeys } from "~/components/dashboard/shortcut-registry";
import { nativeMenuItemClass } from "./menu-action-types";

export const EditMenu: Component<{ toolbar: TransportControlsProps }> = (props) => {
  const toolbar = () => props.toolbar;
  const edit = () => props.toolbar.edit;

  return (
    <MenubarMenu value="edit">
      <NativeMenuTrigger label="Edit" />
      <MenubarContent class="border-border bg-popover">
        <MenubarItem class={nativeMenuItemClass} onSelect={edit().onUndo}>
          <span>Undo</span>
          <MenubarShortcut>Ctrl/Cmd + Z</MenubarShortcut>
        </MenubarItem>
        <MenubarItem class={nativeMenuItemClass} onSelect={edit().onRedo}>
          <span>Redo</span>
          <MenubarShortcut>{redoShortcutKeys()}</MenubarShortcut>
        </MenubarItem>
        <MenubarSeparator />
        <MenubarItem
          class={nativeMenuItemClass}
          onSelect={edit().onSelectAllClips}
        >
          <span>Select All</span>
          <MenubarShortcut>Ctrl/Cmd + A</MenubarShortcut>
        </MenubarItem>
        <MenubarItem
          class={nativeMenuItemClass}
          disabled={!edit().canSplitSelection}
          onSelect={edit().onSplitSelection}
        >
          <span>Split</span>
          <MenubarShortcut>Ctrl/Cmd + E</MenubarShortcut>
        </MenubarItem>
        <MenubarItem
          class={nativeMenuItemClass}
          disabled={!edit().consolidate.enabled}
          onSelect={edit().consolidate.run}
        >
          <span>Consolidate</span>
          <MenubarShortcut>Ctrl/Cmd + J</MenubarShortcut>
        </MenubarItem>
        <Show when={edit().consolidate.reason}>
          {(reason) => <div class="px-2 pb-1 text-xs text-muted-foreground">{reason()}</div>}
        </Show>
        <MenubarItem
          class={nativeMenuItemClass}
          onSelect={() => runUserCommand("loop-selection", toolbar())}
        >
          <span>Loop Selection</span>
          <MenubarShortcut>Ctrl/Cmd + L</MenubarShortcut>
        </MenubarItem>
        <MenubarItem
          class={nativeMenuItemClass}
          onSelect={edit().onDuplicateSelection}
        >
          <span>Duplicate</span>
          <MenubarShortcut>Ctrl/Cmd + D</MenubarShortcut>
        </MenubarItem>
        <MenubarItem
          class={nativeMenuItemClass}
          onSelect={edit().onDeleteSelection}
        >
          <span>Delete</span>
          <MenubarShortcut>Delete</MenubarShortcut>
        </MenubarItem>
        <MenubarItem class={nativeMenuItemClass} onSelect={edit().onRename}>
          <span>Rename</span>
          <MenubarShortcut>Ctrl/Cmd + R</MenubarShortcut>
        </MenubarItem>
        <MenubarSeparator />
        <MenubarItem
          class={nativeMenuItemClass}
          disabled={edit().freeze.reason !== undefined}
          onSelect={edit().freeze.run}
        >
          <span>{edit().freeze.label}</span>
          <MenubarShortcut>Ctrl/Cmd + Alt + Shift + F</MenubarShortcut>
        </MenubarItem>
        <Show when={edit().freeze.reason}>
          {(reason) => <div class="px-2 pb-1 text-xs text-muted-foreground">{reason()}</div>}
        </Show>
        <MenubarItem
          class={nativeMenuItemClass}
          disabled={edit().freeze.flatten.reason !== undefined}
          onSelect={edit().freeze.flatten.run}
        >
          <span>{edit().freeze.flatten.label}</span>
        </MenubarItem>
        <Show when={edit().freeze.flatten.reason}>
          {(reason) => <div class="px-2 pb-1 text-xs text-muted-foreground">{reason()}</div>}
        </Show>
        <MenubarItem
          class={nativeMenuItemClass}
          disabled={edit().freeze.bounce.reason !== undefined}
          onSelect={edit().freeze.bounce.run}
        >
          <span>{edit().freeze.bounce.label}</span>
        </MenubarItem>
        <Show when={edit().freeze.bounce.reason}>
          {(reason) => <div class="px-2 pb-1 text-xs text-muted-foreground">{reason()}</div>}
        </Show>
        <MenubarSeparator />
        <MenubarItem
          class={nativeMenuItemClass}
          onSelect={() => runUserCommand("keyboard-shortcuts", toolbar())}
        >
          Keyboard Shortcuts
        </MenubarItem>
      </MenubarContent>
    </MenubarMenu>
  );
};
