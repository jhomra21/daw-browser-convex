import { expect, test } from "bun:test";
import { timelineKeyboardShortcutsForPlatform } from "~/components/dashboard/shortcut-registry";
import { createTimelineKeyboardHandler } from "./useTimelineKeyboard";

class TestElement extends EventTarget {
  readonly tagName: string;
  readonly isContentEditable = false;

  constructor(tagName: string) {
    super();
    this.tagName = tagName;
  }

  closest(): null {
    return null;
  }

  matches(): boolean {
    return false;
  }
}

type TestKeyboardEvent = Readonly<{
  target: EventTarget;
  composedPath: () => EventTarget[];
  key: string;
  code: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  defaultPrevented: boolean;
  stopped: boolean;
  preventDefault: () => void;
  stopPropagation: () => void;
}>;

const createKeyboardEvent = (
  target: TestElement,
  init: {
    key: string;
    code?: string;
    ctrlKey?: boolean;
    metaKey?: boolean;
    altKey?: boolean;
    shiftKey?: boolean;
  },
): TestKeyboardEvent => {
  let defaultPrevented = false;
  let stopped = false;

  return {
    target,
    composedPath: () => [target],
    key: init.key,
    code: init.code ?? "",
    ctrlKey: init.ctrlKey ?? false,
    metaKey: init.metaKey ?? false,
    altKey: init.altKey ?? false,
    shiftKey: init.shiftKey ?? false,
    get defaultPrevented() {
      return defaultPrevented;
    },
    get stopped() {
      return stopped;
    },
    preventDefault: () => {
      defaultPrevented = true;
    },
    stopPropagation: () => {
      stopped = true;
    },
  };
};

test("routes only the exact browser chord and preserves editable-target exclusion", () => {
  const previousElement = globalThis.Element;
  const previousHTMLElement = globalThis.HTMLElement;
  Reflect.set(globalThis, "Element", TestElement);
  Reflect.set(globalThis, "HTMLElement", TestElement);

  const calls: Array<{ chord: string; editableTarget: boolean }> = [];

  try {
    const onKeyDown = createTimelineKeyboardHandler({
      enabled: () => true,
      onSpace: () => {},
      onContinuePlayback: () => {},
      onDelete: () => {},
      onDuplicate: () => {},
      onSplit: () => {},
      onConsolidate: () => {},
      onSelectAllClips: () => {},
      onCopy: () => false,
      onPaste: () => false,
      onAddAudioTrack: () => {},
      onAddReturnTrack: () => {},
      onAddGroupTrack: () => {},
      onGroupSelectedTracks: () => {},
      onUngroupSelectedTrack: () => {},
      onAddInstrumentTrack: () => {},
      onOpenExport: () => {},
      onFreezeTrack: () => {},
      onToggleFollow: () => {},
      onToggleLoop: () => {},
      onLocateStart: () => {},
      onLocateEnd: () => {},
      onNudgeClips: () => false,
      onNavigateClips: () => false,
      executeExtensionShortcut: (chord, context) => {
        calls.push({
          chord: `${chord.mod}:${chord.alt}:${chord.shift}:${chord.key ?? chord.code}`,
          editableTarget: context.editableTarget,
        });

        return true;
      },
      onUndo: () => {},
      onRedo: () => {},
    });

    const event = createKeyboardEvent(new TestElement("DIV"), {
      key: "B",
      ctrlKey: true,
      altKey: true,
    });

    onKeyDown(event);
    expect(calls).toEqual([{ chord: "true:true:false:B", editableTarget: false }]);
    expect(event.defaultPrevented).toBeTrue();
    expect(event.stopped).toBeTrue();

    const homeEvent = createKeyboardEvent(new TestElement("BODY"), { key: "Home" });
    onKeyDown(homeEvent);
    expect(homeEvent.defaultPrevented).toBeTrue();

    const endEvent = createKeyboardEvent(new TestElement("BODY"), { key: "End" });
    onKeyDown(endEvent);
    expect(endEvent.defaultPrevented).toBeTrue();

    const editable = new TestElement("INPUT");
    onKeyDown(createKeyboardEvent(editable, {
      key: "b",
      metaKey: true,
      altKey: true,
    }));
    expect(calls).toHaveLength(1);

    onKeyDown(createKeyboardEvent(new TestElement("DIV"), {
      key: "b",
      metaKey: true,
      altKey: true,
      shiftKey: true,
    }));
    expect(calls).toHaveLength(1);
  } finally {
    Reflect.set(globalThis, "Element", previousElement);
    Reflect.set(globalThis, "HTMLElement", previousHTMLElement);
  }
});

test("shows redo labels for each platform", () => {
  const macShortcuts = timelineKeyboardShortcutsForPlatform(true);
  const otherShortcuts = timelineKeyboardShortcutsForPlatform(false);

  expect(macShortcuts.find((shortcut) => shortcut.label === "Redo")?.keys).toBe("Cmd + Shift + Z");
  expect(otherShortcuts.find((shortcut) => shortcut.label === "Redo")?.keys).toBe("Ctrl + Y");
});

test("documents the loop selection shortcut", () => {
  const shortcuts = timelineKeyboardShortcutsForPlatform(false);

  expect(shortcuts).toContainEqual({
    section: "Edit",
    keys: "Ctrl/Cmd + L",
    label: "Loop Selection",
  });
});

test("documents the insert MIDI clip shortcut", () => {
  expect(timelineKeyboardShortcutsForPlatform(false)).toContainEqual({
    section: "Tracks",
    keys: "Ctrl/Cmd + Shift + M",
    label: "Insert MIDI Clip(s)",
  });
});

test("Space and Shift+Space dispatch their transport shortcuts", () => {
  const previousElement = globalThis.Element;
  const previousHTMLElement = globalThis.HTMLElement;
  Reflect.set(globalThis, "Element", TestElement);
  Reflect.set(globalThis, "HTMLElement", TestElement);

  const calls: string[] = [];
  const noop = () => {};

  try {
    const onKeyDown = createTimelineKeyboardHandler({
      enabled: () => true,
      onSpace: () => { calls.push("space"); },
      onContinuePlayback: () => { calls.push("continue"); },
      onDelete: noop,
      onDuplicate: noop,
      onSplit: noop,
      onConsolidate: noop,
      onSelectAllClips: noop,
      onCopy: () => false,
      onPaste: () => false,
      onAddAudioTrack: noop,
      onAddReturnTrack: noop,
      onAddGroupTrack: noop,
      onGroupSelectedTracks: noop,
      onUngroupSelectedTrack: noop,
      onAddInstrumentTrack: noop,
      onOpenExport: noop,
      onFreezeTrack: noop,
      onToggleFollow: noop,
      onToggleLoop: noop,
      onLocateStart: noop,
      onLocateEnd: noop,
      onNudgeClips: () => false,
      onNavigateClips: () => false,
      executeExtensionShortcut: () => false,
      onUndo: noop,
      onRedo: noop,
    });

    const space = createKeyboardEvent(new TestElement("DIV"), { key: " ", code: "Space" });
    onKeyDown(space);
    const shiftSpace = createKeyboardEvent(new TestElement("DIV"), { key: " ", code: "Space", shiftKey: true });
    onKeyDown(shiftSpace);

    expect(calls).toEqual(["space", "continue"]);
    expect(shiftSpace.defaultPrevented).toBeTrue();
  } finally {
    Reflect.set(globalThis, "Element", previousElement);
    Reflect.set(globalThis, "HTMLElement", previousHTMLElement);
  }
});

test("lists Space as Play/Stop and Shift+Space as continuing from the stop position", () => {
  const space = timelineKeyboardShortcutsForPlatform(false).find((entry) => entry.keys === "Space");
  const shortcut = timelineKeyboardShortcutsForPlatform(false).find((entry) => entry.keys === "Shift + Space");

  expect(space?.label).toBe("Play/Stop");
  expect(shortcut?.label).toBe("Continue playback from where it stopped");
});

test("Ctrl/Cmd+E routes to split, is ignored in text fields, and leaves Cmd+Shift+E to export", () => {
  const previousElement = globalThis.Element;
  const previousHTMLElement = globalThis.HTMLElement;
  Reflect.set(globalThis, "Element", TestElement);
  Reflect.set(globalThis, "HTMLElement", TestElement);

  const calls: string[] = [];
  const noop = () => {};

  try {
    const onKeyDown = createTimelineKeyboardHandler({
      enabled: () => true,
      onSpace: noop,
      onContinuePlayback: noop,
      onDelete: noop,
      onDuplicate: noop,
      onSplit: () => { calls.push("split"); },
      onConsolidate: () => { calls.push("consolidate"); },
      onSelectAllClips: noop,
      onCopy: () => false,
      onPaste: () => false,
      onAddAudioTrack: noop,
      onAddReturnTrack: noop,
      onAddGroupTrack: noop,
      onGroupSelectedTracks: noop,
      onUngroupSelectedTrack: noop,
      onAddInstrumentTrack: noop,
      onOpenExport: () => { calls.push("export"); },
      onFreezeTrack: noop,
      onToggleFollow: noop,
      onToggleLoop: noop,
      onLocateStart: noop,
      onLocateEnd: noop,
      onNudgeClips: () => false,
      onNavigateClips: () => false,
      executeExtensionShortcut: () => false,
      onUndo: noop,
      onRedo: noop,
    });

    const ctrlE = createKeyboardEvent(new TestElement("DIV"), { key: "e", ctrlKey: true });
    onKeyDown(ctrlE);
    expect(ctrlE.defaultPrevented).toBeTrue();
    onKeyDown(createKeyboardEvent(new TestElement("DIV"), { key: "E", ctrlKey: true }));
    onKeyDown(createKeyboardEvent(new TestElement("INPUT"), { key: "e", ctrlKey: true }));
    onKeyDown(createKeyboardEvent(new TestElement("DIV"), { key: "e" }));
    onKeyDown(createKeyboardEvent(new TestElement("DIV"), { key: "e", ctrlKey: true, shiftKey: true }));

    expect(calls).toEqual(["split", "split", "export"]);
  } finally {
    Reflect.set(globalThis, "Element", previousElement);
    Reflect.set(globalThis, "HTMLElement", previousHTMLElement);
  }
});

test("lists Ctrl/Cmd+E as splitting at the insert marker or the time selection", () => {
  const shortcut = timelineKeyboardShortcutsForPlatform(false).find((entry) => entry.keys === "Ctrl/Cmd + E");

  expect(shortcut?.label).toBe("Split clips at the insert marker or time selection");
});
