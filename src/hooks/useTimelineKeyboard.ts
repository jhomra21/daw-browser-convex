import { onSettled, onCleanup, type Accessor } from "solid-js";

import {
  isArrangementKeyboardTarget,
  isLocalSpaceKeyboardTarget,
  isLocalTimelineKeyboardTarget,
  keyboardTargetOwner,
} from "~/lib/keyboard-event-target";
import type { ShortcutChord, ShortcutResolutionContext } from "~/lib/extensions";
import { isMacDesktop } from "~/lib/runtime";

// On desktop macOS the Edit menu owns Cmd+L, Cmd+Z, Cmd+Shift+Z, Cmd+D, Cmd+E and Cmd+J as key equivalents.
type KeyboardHandlers = {
  enabled: Accessor<boolean>;
  onSpace: () => void;
  // Shift+Space: play from where playback last stopped rather than from the insert marker.
  onContinuePlayback: () => void;
  onDelete: () => void;
  onDuplicate: () => void;
  onSplit: () => void;
  onConsolidate: () => void;
  onSelectAllClips: () => void;
  onCopy: () => boolean;
  onPaste: () => boolean;
  onAddAudioTrack: () => void;
  onAddReturnTrack: () => void;
  onAddGroupTrack: () => void;
  onGroupSelectedTracks: () => void;
  onUngroupSelectedTrack: () => void;
  onAddInstrumentTrack: () => void;
  onInsertMidiClip?: () => void;
  onOpenExport: () => void;
  onFreezeTrack: () => void;
  onToggleFollow: () => void;
  onToggleLoop: () => void;
  onLoopSelection?: () => void;
  onLocateStart: () => void;
  onLocateEnd: () => void;
  // The clip actions return false when no clip is selected, leaving the key to its default.
  onNudgeClips: (direction: -1 | 1) => boolean;
  onNavigateClips: (axis: "time" | "track", direction: -1 | 1) => boolean;
  executeExtensionShortcut: (
    chord: ShortcutChord,
    context: ShortcutResolutionContext,
  ) => boolean;
  onUndo: () => void;
  onRedo: () => void;
  onRename?: () => boolean;
};

type TimelineKeyboardEvent = Pick<
  KeyboardEvent,
  | "altKey"
  | "code"
  | "ctrlKey"
  | "key"
  | "metaKey"
  | "preventDefault"
  | "shiftKey"
  | "stopPropagation"
  | "target"
> & { composedPath: () => EventTarget[] };

type ShortcutContext = {
  e: TimelineKeyboardEvent;
  path: EventTarget[];
  handlers: KeyboardHandlers;
  // On desktop macOS the native menu's key equivalent fires first, so handling its keys here would double-fire.
  menuOwnsCommandKey: boolean;
};

type TimelineShortcut = {
  id: string;
  matches: (e: TimelineKeyboardEvent) => boolean;
  run: (context: ShortcutContext) => void;
};

const keyIs = (e: TimelineKeyboardEvent, letter: string) => e.key === letter || e.key === letter.toUpperCase();
const mod = (e: TimelineKeyboardEvent) => e.ctrlKey || e.metaKey;
const bareShift = (e: TimelineKeyboardEvent) => !e.ctrlKey && !e.metaKey && e.shiftKey;

const arrowDirection = (e: TimelineKeyboardEvent) => {
  if (e.key === "ArrowLeft" || e.key === "ArrowUp") return -1;

  return e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : undefined;
};

const consume = (e: TimelineKeyboardEvent) => {
  e.preventDefault();
  e.stopPropagation();
};

// The first matching shortcut owns the event, whether or not it acts on it. Order is part of the contract.
const timelineShortcuts: readonly TimelineShortcut[] = [
  {
    id: "freeze-track",
    // Option changes the character on macOS, so the physical key identifies it.
    matches: (e) => mod(e) && e.altKey && e.shiftKey && e.code === "KeyF",
    run: ({ e, handlers }) => {
      consume(e);
      handlers.onFreezeTrack();
    },
  },
  {
    id: "toggle-follow",
    matches: (e) =>
      e.shiftKey &&
      ((e.ctrlKey && !e.metaKey && !e.altKey) || (e.altKey && !e.ctrlKey && !e.metaKey)) &&
      keyIs(e, "f"),
    run: ({ e, handlers }) => {
      if (e.altKey && isMacDesktop()) return;
      consume(e);
      handlers.onToggleFollow();
    },
  },
  {
    id: "loop-selection",
    matches: (e) => mod(e) && !e.altKey && !e.shiftKey && keyIs(e, "l"),
    run: ({ e, handlers, menuOwnsCommandKey }) => {
      if (menuOwnsCommandKey) return;
      consume(e);

      if (handlers.onLoopSelection) handlers.onLoopSelection();
      else handlers.onToggleLoop();
    },
  },
  {
    id: "locate-start",
    matches: (e) => e.key === "Home" && !mod(e) && !e.altKey && !e.shiftKey,
    run: ({ e, path, handlers }) => {
      if (!isArrangementKeyboardTarget(path)) return;
      consume(e);
      handlers.onLocateStart();
    },
  },
  {
    id: "locate-end",
    matches: (e) => e.key === "End" && !mod(e) && !e.altKey && !e.shiftKey,
    run: ({ e, path, handlers }) => {
      if (!isArrangementKeyboardTarget(path)) return;
      consume(e);
      handlers.onLocateEnd();
    },
  },
  {
    id: "nudge-clips",
    matches: (e) => (e.key === "ArrowLeft" || e.key === "ArrowRight") && !mod(e) && !e.altKey && !e.shiftKey,
    run: ({ e, path, handlers }) => {
      const direction = arrowDirection(e);

      if (direction && isArrangementKeyboardTarget(path) && handlers.onNudgeClips(direction)) consume(e);
    },
  },
  {
    id: "navigate-clips",
    matches: (e) => e.altKey && !mod(e) && !e.shiftKey && arrowDirection(e) !== undefined,
    run: ({ e, path, handlers }) => {
      const direction = arrowDirection(e);

      if (!direction || !isArrangementKeyboardTarget(path)) return;
      const axis = e.key === "ArrowLeft" || e.key === "ArrowRight" ? "time" : "track";

      if (handlers.onNavigateClips(axis, direction)) consume(e);
    },
  },
  {
    id: "group-tracks",
    matches: (e) => mod(e) && !e.altKey && keyIs(e, "g"),
    run: ({ e, handlers }) => {
      consume(e);

      if (e.shiftKey) handlers.onUngroupSelectedTrack();
      else handlers.onGroupSelectedTracks();
    },
  },
  {
    id: "extension-ctrl-alt-b",
    matches: (e) => mod(e) && e.altKey && !e.shiftKey && keyIs(e, "b"),
    run: ({ e, handlers }) => {
      consume(e);
      handlers.executeExtensionShortcut(
        { mod: true, alt: true, shift: false, key: e.key },
        { editableTarget: false },
      );
    },
  },
  {
    id: "add-instrument-track",
    matches: (e) => mod(e) && e.shiftKey && keyIs(e, "t"),
    run: ({ e, handlers }) => {
      consume(e);
      handlers.onAddInstrumentTrack();
    },
  },
  {
    id: "insert-midi-clip",
    matches: (e) => mod(e) && e.shiftKey && !e.altKey && keyIs(e, "m"),
    run: ({ e, path, handlers, menuOwnsCommandKey }) => {
      if (path.some(isLocalTimelineKeyboardTarget) || menuOwnsCommandKey) return;
      consume(e);
      handlers.onInsertMidiClip?.();
    },
  },
  {
    id: "add-audio-track",
    matches: (e) => bareShift(e) && keyIs(e, "t"),
    run: ({ e, handlers }) => {
      consume(e);
      handlers.onAddAudioTrack();
    },
  },
  {
    id: "add-return-track",
    matches: (e) => bareShift(e) && keyIs(e, "r"),
    run: ({ e, handlers }) => {
      consume(e);
      handlers.onAddReturnTrack();
    },
  },
  {
    id: "add-group-track",
    matches: (e) => bareShift(e) && keyIs(e, "g"),
    run: ({ e, handlers }) => {
      consume(e);
      handlers.onAddGroupTrack();
    },
  },
  {
    id: "duplicate",
    matches: (e) => mod(e) && keyIs(e, "d"),
    run: ({ e, path, handlers, menuOwnsCommandKey }) => {
      if (path.some(isLocalTimelineKeyboardTarget)) return;

      if (menuOwnsCommandKey) return;
      consume(e);
      handlers.onDuplicate();
    },
  },
  {
    id: "split",
    matches: (e) => mod(e) && !e.altKey && !e.shiftKey && keyIs(e, "e"),
    run: ({ e, path, handlers, menuOwnsCommandKey }) => {
      if (path.some(isLocalTimelineKeyboardTarget)) return;

      if (menuOwnsCommandKey) return;
      consume(e);
      handlers.onSplit();
    },
  },
  {
    id: "consolidate",
    matches: (e) => mod(e) && !e.altKey && !e.shiftKey && keyIs(e, "j"),
    run: ({ e, path, handlers, menuOwnsCommandKey }) => {
      if (path.some(isLocalTimelineKeyboardTarget)) return;

      if (menuOwnsCommandKey) return;
      consume(e);
      handlers.onConsolidate();
    },
  },
  {
    id: "copy",
    matches: (e) => mod(e) && keyIs(e, "c"),
    run: ({ e, handlers }) => {
      if (handlers.onCopy()) consume(e);
    },
  },
  {
    id: "paste",
    matches: (e) => mod(e) && keyIs(e, "v"),
    run: ({ e, handlers }) => {
      if (handlers.onPaste()) consume(e);
    },
  },
  {
    id: "select-all",
    matches: (e) => mod(e) && !e.altKey && !e.shiftKey && keyIs(e, "a"),
    run: ({ e, path, handlers, menuOwnsCommandKey }) => {
      if (menuOwnsCommandKey) return;
      consume(e);

      const localTarget = path.find((target): target is Element => (
        target instanceof Element && isLocalTimelineKeyboardTarget(target)
      ));

      const localOwner = localTarget?.closest('[data-timeline-keyboard-local="true"]');

      if (localOwner) localOwner.dispatchEvent(new Event("timeline-local-select-all"));
      else handlers.onSelectAllClips();
    },
  },
  {
    id: "rename",
    matches: (e) => mod(e) && !e.altKey && !e.shiftKey && keyIs(e, "r"),
    run: ({ e, handlers, menuOwnsCommandKey }) => {
      if (menuOwnsCommandKey) return;

      if (handlers.onRename?.()) consume(e);
    },
  },
  {
    id: "undo-redo",
    matches: (e) => mod(e) && keyIs(e, "z"),
    run: ({ e, handlers, menuOwnsCommandKey }) => {
      if (menuOwnsCommandKey) return;
      consume(e);

      if (e.shiftKey) handlers.onRedo();
      else handlers.onUndo();
    },
  },
  {
    id: "redo",
    matches: (e) => mod(e) && !e.shiftKey && keyIs(e, "y"),
    run: ({ e, handlers }) => {
      consume(e);
      handlers.onRedo();
    },
  },
  {
    id: "export-mixdown",
    matches: (e) => mod(e) && e.shiftKey && keyIs(e, "e"),
    run: ({ e, handlers }) => {
      consume(e);
      handlers.onOpenExport();
    },
  },
  {
    id: "continue-playback",
    matches: (e) => e.code === "Space" && bareShift(e) && !e.altKey,
    run: ({ e, handlers }) => {
      consume(e);
      handlers.onContinuePlayback();
    },
  },
  {
    id: "play-pause",
    matches: (e) => e.code === "Space",
    run: ({ e, path, handlers }) => {
      if (path.some(isLocalSpaceKeyboardTarget)) return;
      consume(e);
      handlers.onSpace();
    },
  },
  {
    id: "delete",
    matches: (e) => e.key === "Delete" || e.key === "Backspace",
    run: ({ e, path, handlers }) => {
      if (path.some(isLocalTimelineKeyboardTarget)) return;
      consume(e);
      handlers.onDelete();
    },
  },
];

export const createTimelineKeyboardHandler = (handlers: KeyboardHandlers) => (
  e: TimelineKeyboardEvent,
) => {
  if (!handlers.enabled()) return;

  // The composed path includes editable nodes inside open shadow roots and
  // actual portal ancestry even though this listener runs in window capture.
  const path = e.composedPath();

  if (keyboardTargetOwner(path)) return;

  const shortcut = timelineShortcuts.find((candidate) => candidate.matches(e));

  shortcut?.run({
    e,
    path,
    handlers,
    menuOwnsCommandKey: e.metaKey && !e.ctrlKey && !e.altKey && isMacDesktop(),
  });
};

export function useTimelineKeyboard(handlers: KeyboardHandlers) {
  const captureOptions: AddEventListenerOptions = { capture: true };
  const onKeyDown = createTimelineKeyboardHandler(handlers);
  onSettled(() => {
    window.addEventListener("keydown", onKeyDown, captureOptions);
  });

  onCleanup(() => {
    window.removeEventListener("keydown", onKeyDown, captureOptions);
  });
}
