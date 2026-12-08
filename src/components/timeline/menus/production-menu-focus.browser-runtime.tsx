import { createComponent } from "solid-js";
import { render } from "@solidjs/web";
import { Menubar } from "~/components/ui/menubar";
import { EditMenu } from "./edit-menu";
import { ViewMenu } from "./view-menu";
import type { TransportControlsProps } from "~/hooks/transport-types";
import { useTimelineKeyboard } from "~/hooks/useTimelineKeyboard";

const calls: string[] = [];
const record = (name: string) => () => { calls.push(name); };

const toolbar: TransportControlsProps = {
  playback: {
    isPlaying: false,
    playheadSec: 0,
    onLocate: record("transport:locate"),
    onPlay: record("transport:play"),
    onPause: record("transport:pause"),
    onStop: record("transport:stop"),
    onStopDoubleClick: record("transport:stop-double-click"),
  },
  locators: {
    atPlayhead: undefined,
    canEdit: true,
    onSet: record("locators:set"),
    onDelete: record("locators:delete"),
    onPrevious: record("locators:previous"),
    onNext: record("locators:next"),
  },
  onAddAudio: record("transport:add-audio"),
  tracksMenu: {
    syncMix: false,
    onToggleSyncMix: record("tracks:sync-mix"),
    onAddTrack: record("tracks:add"),
    onAddReturnTrack: record("tracks:add-return"),
    onAddGroupTrack: record("tracks:add-group"),
    onAddInstrumentTrack: record("tracks:add-instrument"),
  },
  midiMapMode: { onToggle: record("midi-map-mode:toggle") },
  timeline: {
    bpm: 120,
    onChangeBpm: () => {}, tempoCommitsOnRelease: false,
    timeSignature: { numerator: 4, denominator: 4 },
    timeSignatureEditable: true,
    onChangeTimeSignature: () => {},
    metronomeEnabled: false,
    onToggleMetronome: record("view:metronome"),
    gridEnabled: false,
    onToggleGrid: record("view:grid"),
    followEnabled: true,
    onToggleFollow: record("view:follow"),
    mixerVisible: false,
    onToggleMixer: record("view:mixer"),
    zoom: {
      onIn: record("view:zoom-in"),
      onOut: record("view:zoom-out"),
      onFit: record("view:zoom-fit"),
    },
    gridDenominator: 16,
    onChangeGridDenominator: (denominator) => { calls.push(`view:grid-resolution:${denominator}`); },
    loopEnabled: false,
    onToggleLoop: record("view:loop"),
  },
  recording: {
    isRecording: false,
    onToggleRecord: record("transport:record"),
  },
  edit: {
    onUndo: record("edit:undo"),
    onRedo: record("edit:redo"),
    canUndo: true,
    canRedo: true,
    canDuplicateSelection: true,
    canSplitSelection: true,
    canDeleteSelection: true,
    canCopySelection: true,
    canPasteSelection: true,
    canSelectAllClips: true,
    onDeleteSelection: record("edit:delete"),
    onRename: record("edit:rename"),
    onDuplicateSelection: record("edit:duplicate"),
    onSplitSelection: record("edit:split"),
    consolidate: { enabled: true, reason: undefined, run: record("edit:consolidate") },
    onCopySelection: record("edit:copy"),
    onPasteSelection: record("edit:paste"),
    onSelectAllClips: record("edit:select-all"),
    freeze: { label: "Freeze Track", reason: undefined, run: record("edit:freeze"), flatten: { label: "Flatten Track", reason: undefined, run: record("edit:flatten") }, bounce: { label: "Bounce Track in Place", reason: undefined, run: record("edit:bounce") } },
  },
  automation: {
    overrideCount: 0,
    onReEnable: record("automation:enable"),
  },
  projectMenu: {
    currentProjectId: "fixture-project",
    canManageSharing: false,
    viewOnly: false,
    projects: [],
    onOpenProject: record("project:open"),
    onCreateProject: record("project:create"),
    onDeleteProject: record("project:delete"),
    onRenameProject: record("project:rename"),
    onOpenExport: record("project:export"),
    onOpenDashboard: record("project:dashboard"),
    onSignIn: record("project:sign-in"),
    onLogout: record("project:logout"),
    onAbout: record("project:about"),
    onExportArchive: record("project:export-archive"),
    onImportArchive: record("project:import-archive"),
  },
  browser: {
    open: false,
    onOpen: record("view:browser-open"),
    onToggle: record("view:browser-toggle"),
    onSelectTab: (tab) => { calls.push(`view:browser-tab:${tab}`); },
  },
  midiKeyboard: {
    enabled: () => false,
    canPlay: () => false,
    targetLabel: () => null,
    octave: () => 4,
    toggle: record("midi-keyboard:toggle"),
  },
};

const arrangement = document.createElement("div");

arrangement.id = "arrangement";

arrangement.tabIndex = 0;

arrangement.style.cssText = "position: absolute; top: 320px; left: 320px; width: 200px; height: 100px";

const root = document.createElement("div");

document.body.append(arrangement, root);

document.addEventListener("keydown", (event) => {
  if (event.ctrlKey && event.key.toLowerCase() === "d") event.preventDefault();
}, { capture: true });

const dispose = render(() => {
  useTimelineKeyboard({
    enabled: () => true,
    onSpace: record("timeline:space"),
    onContinuePlayback: record("timeline:continue-playback"),
    onDelete: record("timeline:delete"),
    onDuplicate: record("timeline:duplicate"),
    onSplit: record("timeline:split"),
    onConsolidate: record("timeline:consolidate"),
    onSelectAllClips: record("timeline:select-all"),
    onCopy: () => { calls.push("timeline:copy");

 return true; },
    onPaste: () => { calls.push("timeline:paste");

 return true; },
    onAddAudioTrack: record("timeline:add-audio-track"),
    onAddReturnTrack: record("timeline:add-return-track"),
    onAddGroupTrack: record("timeline:add-group-track"),
    onGroupSelectedTracks: record("timeline:group-selected"),
    onUngroupSelectedTrack: record("timeline:ungroup-selected"),
    onAddInstrumentTrack: record("timeline:add-instrument-track"),
    onOpenExport: record("timeline:export"),
    onFreezeTrack: record("timeline:freeze"),
    onToggleFollow: record("timeline:follow"),
    onToggleLoop: record("timeline:loop"),
    onLocateStart: record("timeline:locate-start"),
    onLocateEnd: record("timeline:locate-end"),
    onNudgeClips: () => false,
    onNavigateClips: () => false,
    executeExtensionShortcut: () => { calls.push("timeline:extension");

 return true; },
    onUndo: record("timeline:undo"),
    onRedo: record("timeline:redo"),
  });

  return createComponent(Menubar, {
    class: "fixture-menubar",
    get children() {
      return [
        createComponent(ViewMenu, { toolbar }),
        createComponent(EditMenu, { toolbar }),
      ];
    },
  });
}, root);

const snapshot = () => {
  const trigger = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    .find((element) => element.textContent?.trim() === "View");

  const menu = [...document.querySelectorAll<HTMLElement>('[role="menu"]')]
    .find((element) => element.getClientRects().length > 0) ?? null;

  return {
    calls: [...calls],
    activeId: document.activeElement?.id ?? "",
    activeText: document.activeElement?.textContent?.trim() ?? "",
    activeRole: document.activeElement?.getAttribute("role") ?? "",
    activeInMenu: menu?.contains(document.activeElement) ?? false,
    viewExpanded: trigger?.getAttribute("aria-expanded") ?? null,
    menuVisible: menu !== null && trigger?.getAttribute("aria-expanded") === "true",
    menuItems: [...(menu?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])]
      .map((item) => item.textContent?.trim() ?? ""),
  };
};

Object.assign(window, {
  productionMenuFocus: {
    calls,
    snapshot,
    dispose,
  },
});
