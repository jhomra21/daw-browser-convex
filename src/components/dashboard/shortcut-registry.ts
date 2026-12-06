import { isMacPlatform } from "~/lib/runtime";

type KeyboardShortcut = {
  keys: string;
  label: string;
  section: string;
};

export const redoShortcutKeys = (isMac = isMacPlatform()) => isMac ? "Cmd + Shift + Z" : "Ctrl + Y";

export const timelineKeyboardShortcutsForPlatform = (
  isMac = isMacPlatform(),
): readonly KeyboardShortcut[] => [
  { section: "Transport", keys: "Space", label: "Play/Stop" },
  { section: "Transport", keys: "Shift + Space", label: "Continue playback from where it stopped" },
  { section: "Edit", keys: "Delete / Backspace", label: "Delete selection" },
  { section: "Edit", keys: "Ctrl/Cmd + E", label: "Split clips at the insert marker or time selection" },
  { section: "Edit", keys: "Ctrl/Cmd + L", label: "Loop Selection" },
  { section: "Edit", keys: "Ctrl/Cmd + J", label: "Consolidate selected MIDI clips or the time selection into one clip" },
  { section: "Edit", keys: "Ctrl/Cmd + D", label: "Duplicate selection" },
  { section: "Edit", keys: "Ctrl/Cmd + R", label: "Rename the selected clip, locator or track" },
  { section: "Edit", keys: "Ctrl/Cmd + Z", label: "Undo" },
  { section: "Edit", keys: redoShortcutKeys(isMac), label: "Redo" },
  { section: "Transport", keys: "Home / End", label: "Move the insert marker to start or end" },
  { section: "Tracks", keys: "Ctrl/Cmd + Alt + Shift + F", label: "Freeze or unfreeze track" },
  { section: "Tracks", keys: "Shift + T", label: "Add audio track" },
  { section: "Tracks", keys: "Ctrl/Cmd + Shift + T", label: "Add instrument track" },
  { section: "Tracks", keys: "Ctrl/Cmd + Shift + M", label: "Insert MIDI Clip(s)" },
  { section: "Tracks", keys: "Shift + R", label: "Add return track" },
  { section: "Tracks", keys: "Shift + G", label: "Add group track" },
  { section: "Export", keys: "Ctrl/Cmd + Shift + E", label: "Open export mixdown" },
  { section: "Browser", keys: "Ctrl/Cmd + Alt + B", label: "Show or hide browser" },
];

export const timelineKeyboardShortcuts = timelineKeyboardShortcutsForPlatform();
