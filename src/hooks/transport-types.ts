import type { Accessor } from "solid-js";
import type { TimeSignature } from "@daw-browser/timeline-core/types";
import type { ProjectLocator } from "@daw-browser/shared";
import type { ShareRole } from "~/lib/cloud-projects-api";
import type { ProjectMutationOutcome, TimelineProject } from "~/hooks/useTimelineData";
import type { CloudBackupStatus } from "~/lib/project-save-status";
import type { DashboardView } from "~/lib/dashboard-view";
import type { CloudMoveMenuModel } from "~/lib/cloud-move/view";
import type { TimelineBrowserTab } from "~/lib/timeline-browser/browser-types";
import type { TrackFreezeCommand } from "~/hooks/create-timeline-freeze-commands";

export type TimelineProjectMenuModel = {
  currentProjectId: string;
  currentUserId?: string;
  canManageSharing: boolean;
  // The user can play this project but not change it.
  viewOnly: boolean;
  projects: TimelineProject[];
  onOpenProject: (projectId: string) => void;
  onCreateProject: (request?: { kind: "local" | "cloud"; name: string }) => void | ProjectMutationOutcome | Promise<void | ProjectMutationOutcome>;
  onDeleteProject: (projectId: string) => void | ProjectMutationOutcome | Promise<void | ProjectMutationOutcome>;
  onRenameProject: (projectId: string, name: string) => void | ProjectMutationOutcome | Promise<void | ProjectMutationOutcome>;
  onOpenExport: () => void;
  onOpenDashboard: (view: DashboardView) => void;
  onSignIn: () => void;
  onLogout: () => void | Promise<void>;
  onAbout: () => void;
  onShare?: (role: ShareRole) => string | void | Promise<string | void>;
  onChooseProjectFolder?: () => void | Promise<void>;
  onBackUpNow?: () => void | Promise<void>;
  cloudMove?: CloudMoveMenuModel;
  onDisableBackup?: () => void | Promise<void>;
  onRestoreCloudBackup?: () => void | Promise<void>;
  onDuplicateCloudBackup?: () => void | Promise<void>;
  onDownloadForOffline?: () => void | Promise<void>;
  cloudBackupStatus?: CloudBackupStatus;
  sharedOutboxStatus?: { pending: number; failed: number } | null;
  saveFailed?: boolean;
  onRetrySharedChanges?: () => void | Promise<void>;
  onExportArchive: () => void | Promise<void>;
  onImportArchive: () => void | Promise<void>;
}

export type TransportControlsProps = {
  playback: {
    isPlaying: boolean;
    isPlayPending?: boolean;
    playheadSec: number;
    onLocate: (sec: number) => void;
    onPlay: () => void;
    onPause: () => void;
    onStop: () => void;
    onStopDoubleClick: () => void;
  };
  recording: {
    isRecording: boolean;
    isRecordingPending?: boolean;
    onToggleRecord: () => void;
  };
  automation: {
    overrideCount: number;
    onReEnable: () => void;
  };
  timeline: {
    bpm: number;
    onChangeBpm: (next: number) => void;
    // A tempo change rewrites the project, so the tempo control commits once, on release.
    tempoCommitsOnRelease: boolean;
    timeSignature: TimeSignature;
    timeSignatureEditable: boolean;
    onChangeTimeSignature: (next: TimeSignature) => void;
    metronomeEnabled: boolean;
    onToggleMetronome: () => void;
    gridEnabled: boolean;
    onToggleGrid: () => void;
    followEnabled: boolean;
    onToggleFollow: () => void;
    mixerVisible: boolean;
    onToggleMixer: () => void;
    gridDenominator: number;
    onChangeGridDenominator: (n: number) => void;
    loopEnabled: boolean;
    onToggleLoop: () => void;
    onLoopSelection?: () => void;
    zoom: {
      onIn: () => void
      onOut: () => void
      onFit: () => void
    }
  };
  locators: {
    // The locator the playhead sits on: the one the Set button deletes instead.
    atPlayhead: ProjectLocator | undefined;
    canEdit: boolean;
    onSet: () => void;
    onDelete: () => void;
    onPrevious: () => void;
    onNext: () => void;
  };
  edit: {
    onUndo: () => void;
    onRedo: () => void;
    canUndo: boolean;
    canRedo: boolean;
    canDuplicateSelection: boolean;
    canSplitSelection: boolean;
    canDeleteSelection: boolean;
    canCopySelection: boolean;
    canPasteSelection: boolean;
    canSelectAllClips: boolean;
    onDeleteSelection: () => void;
    onRename: () => void;
    onDuplicateSelection: () => void;
    onSplitSelection: () => void;
    consolidate: { enabled: boolean; reason: string | undefined; run: () => void };
    onCopySelection: () => void;
    onPasteSelection: () => void;
    onSelectAllClips: () => void;
    freeze: TrackFreezeCommand;
  };
  onAddAudio: () => void;
  tracksMenu: {
    syncMix: boolean;
    onToggleSyncMix: () => void;
    onAddTrack: () => void | Promise<void>;
    onAddReturnTrack: () => void | Promise<void>;
    onAddGroupTrack: () => void | Promise<void>;
    onAddInstrumentTrack: () => void | Promise<void>;
    onInsertMidiClip?: () => void;
  };
  projectMenu: TimelineProjectMenuModel;
  browser: {
    open: boolean;
    onOpen: () => void;
    onToggle: () => void;
    onSelectTab: (tab: TimelineBrowserTab) => void;
  };
  midiKeyboard: {
    enabled: Accessor<boolean>;
    canPlay: Accessor<boolean>;
    targetLabel: Accessor<string | null>;
    octave: Accessor<number>;
    toggle: () => void;
  };
  midiMapMode: {
    onToggle: () => void;
  };
};
