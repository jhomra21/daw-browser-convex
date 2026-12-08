import { createEffect, createSignal, type Accessor } from "solid-js";
import { getBottomPanelMountedFootprintPx, type BottomPanelMode } from "~/lib/bottom-panel-layout";
import { clampBottomPanelHeight, defaultBottomPanelHeight, loadBottomPanelHeight, saveBottomPanelHeight } from "~/lib/bottom-panel-preferences";

export type TimelineBottomPanelMode = BottomPanelMode;

type TimelineBottomPanelStateOptions = {
  projectId: Accessor<string | null>;
};

export const useTimelineBottomPanelState = (options: TimelineBottomPanelStateOptions) => {
  const [open, setOpen] = createSignal(true);
  const [mode, setMode] = createSignal<TimelineBottomPanelMode>("effects");
  const [heightPx, setHeightPx] = createSignal(defaultBottomPanelHeight(globalThis.window?.innerHeight ?? Number.POSITIVE_INFINITY));
  const [sharedChatOpen, setSharedChatOpen] = createSignal(false);

  const bottomPanelOffsetPx = () => getBottomPanelMountedFootprintPx({ open: open(), heightPx: heightPx() });
  const preferenceScopeId = () => options.projectId() ?? "default";
  const viewportHeightPx = () => globalThis.window?.innerHeight ?? heightPx();

  createEffect(
    () => globalThis.window ? preferenceScopeId() : undefined,
    (scopeId) => {
      if (scopeId === undefined) return;
      setHeightPx(loadBottomPanelHeight(scopeId, window.innerHeight));
    },
  );

  const previewHeightPx = (value: number) => {
    setHeightPx(clampBottomPanelHeight(value, viewportHeightPx()));
  };

  const commitHeightPx = (value: number) => {
    setHeightPx(saveBottomPanelHeight(preferenceScopeId(), value, viewportHeightPx()));
  };

  return {
    open,
    setOpen,
    mode,
    setMode,
    heightPx,
    bottomPanelOffsetPx,
    previewHeightPx,
    commitHeightPx,
    sharedChatOpen,
    toggleSharedChat: () => setSharedChatOpen((value) => !value),
    closeSharedChat: () => setSharedChatOpen(false),
  };
};
