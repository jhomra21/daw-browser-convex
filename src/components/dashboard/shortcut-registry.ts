type KeyboardShortcut = {
  keys: string;
  label: string;
  section: string;
};

export const timelineKeyboardShortcutsForPlatform = (
  isMac = /Mac/.test(navigator.userAgent),
): readonly KeyboardShortcut[] => [
  { section: "Transport", keys: "Space", label: "Play or pause" },
  { section: "Edit", keys: "Delete / Backspace", label: "Delete selection" },
  { section: "Edit", keys: "Ctrl/Cmd + D", label: "Duplicate selection" },
  { section: "Edit", keys: "Ctrl/Cmd + Z", label: "Undo" },
  { section: "Edit", keys: isMac ? "Cmd + Shift + Z" : "Ctrl + Y", label: "Redo" },
  { section: "Transport", keys: "Home / End", label: "Move playhead to start or end" },
  { section: "Tracks", keys: "Ctrl/Cmd + Alt + Shift + F", label: "Freeze or unfreeze track" },
  { section: "Tracks", keys: "Shift + T", label: "Add audio track" },
  { section: "Tracks", keys: "Ctrl/Cmd + Shift + T", label: "Add instrument track" },
  { section: "Tracks", keys: "Shift + R", label: "Add return track" },
  { section: "Tracks", keys: "Shift + G", label: "Add group track" },
  { section: "Export", keys: "Ctrl/Cmd + Shift + E", label: "Open export mixdown" },
  { section: "Browser", keys: "Ctrl/Cmd + Alt + B", label: "Show or hide browser" },
];

export const timelineKeyboardShortcuts = timelineKeyboardShortcutsForPlatform();
