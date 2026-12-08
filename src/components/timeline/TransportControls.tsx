import { type Accessor, type Component, For, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import Icon from "~/components/ui/Icon";
import { Button } from "~/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "~/components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import { Menubar } from "~/components/ui/menubar";
import { useTransportTempoController } from "~/hooks/useTransportTempoController";
import {
  useTransportTimeSignatureController,
  type TransportTimeSignatureController,
} from "~/hooks/useTransportTimeSignatureController";
import { cn } from "~/lib/utils";
import { nativeMenuTriggerClass } from "./toolbar-context";
import type { TransportControlsProps } from "~/hooks/transport-types";
import { useProjectSaveStatus } from "~/hooks/useProjectSaveStatus";
import { useSharedOutboxFailure } from "~/hooks/useSharedOutboxFailure";
import ArrangementPosition from "./ArrangementPosition";
import { LocatorTransportButtons } from "./LocatorTransportButtons";
import { MidiMapToggle } from "./MidiMapToggle";
import CpuMeter from "./CpuMeter";
import { cpuLoadSourceKind } from "~/lib/audio-cpu-load-source";
import { EditMenu } from "./menus/edit-menu";
import { FileMenu } from "./menus/file-menu";
import { SettingsMenu } from "./menus/settings-menu";
import { TracksMenu } from "./menus/tracks-menu";
import { ViewMenu } from "./menus/view-menu";
import { gridDenominators } from "./grid-options";
import { isDesktopRenderer } from "~/lib/runtime";

type TransportBarController = {
  isRecording: boolean;
  isRecordingPending?: boolean;
  onToggleRecord: () => void;
  isPlaying: boolean;
  isPlayPending?: boolean;
  onPlay: () => void;
  onPause: () => void;
  onStop: () => void;
  onStopDoubleClick: () => void;
  tempoDraft: Accessor<string>;
  setTempoDraft: (value: string) => void;
  tempoEditing: Accessor<boolean>;
  setTempoEditing: (value: boolean) => void;
  commitTempo: () => void;
  beginTempoDrag: (event: PointerEvent) => void;
  updateTempoDrag: (event: PointerEvent) => void;
  endTempoDrag: (event: PointerEvent) => void;
  metronomeEnabled: boolean;
  onToggleMetronome: () => void;
  loopEnabled: boolean;
  onToggleLoop: () => void;
  gridEnabled: boolean;
  onToggleGrid: () => void;
  followEnabled: boolean;
  onToggleFollow: () => void;
  gridDenominator: number;
  onChangeGridDenominator: (next: number) => void;
  bpm: number;
  timeSignatureField: TransportTimeSignatureController;
};

const TimeSignatureInput: Component<{
  field: TransportTimeSignatureController;
  part: "numerator" | "denominator";
}> = (props) => {
  const draft = () => props.part === "numerator" ? props.field.numeratorDraft() : props.field.denominatorDraft();
  const setDraft = (value: string) => props.part === "numerator" ? props.field.setNumeratorDraft(value) : props.field.setDenominatorDraft(value);

  return (
    <input
      type="text"
      value={draft()}
      size={Math.max(draft().length, 1) + 1}
      disabled={!props.field.editable()}
      aria-label={`Time signature ${props.part}`}
      inputmode="numeric"
      class="w-auto appearance-none border border-border bg-timeline-surface px-1 py-1 text-center text-xs text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary disabled:opacity-50"
      onFocus={() => props.field.setEditing(true)}
      onBlur={() => {
        if (props.field.editing()) props.field.commit();
        props.field.setEditing(false);
      }}
      onInput={(event) => setDraft(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          props.field.commit();
          props.field.setEditing(false);
          event.currentTarget.blur();
        } else if (event.key === "Escape") {
          event.preventDefault();
          props.field.revert();
          props.field.setEditing(false);
          event.currentTarget.blur();
        }
      }}
    />
  );
};

export const TransportBar: Component<{ transport: TransportBarController }> = (
  props,
) => {
  const transport = () => props.transport;

  const centerIconButtonClass =
    "h-7 w-7 text-muted-foreground hover:bg-timeline-surface-muted hover:text-foreground";

  return (
    <div class="justify-self-center flex items-center gap-1">
      <Button
        variant="ghost"
        size="icon"
        onClick={transport().onToggleRecord}
        aria-busy={transport().isRecordingPending === undefined ? undefined : transport().isRecordingPending ? "true" : "false"}
        aria-pressed={transport().isRecording ? "true" : "false"}
        aria-label={
          transport().isRecording ? "Stop recording" : "Start recording"
        }
        class={cn(
          centerIconButtonClass,
          transport().isRecording && "bg-red-500 hover:bg-red-500/90",
        )}
      >
        <span
          class={cn(
            "h-3.5 w-3.5 rounded-full",
            transport().isRecording ? "bg-background" : "bg-current",
          )}
        />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        onClick={() => {
          if (transport().isPlaying) {
            transport().onPause();

            return;
          }

          if (transport().isPlayPending) return;
          transport().onPlay();
        }}
        aria-busy={transport().isPlayPending === undefined ? undefined : transport().isPlayPending ? "true" : "false"}
        aria-label={transport().isPlaying ? "Pause" : "Play"}
        class={centerIconButtonClass}
      >
        <Show
          when={transport().isPlaying}
          fallback={<Icon name="play" class="h-4 w-4 fill-current" />}
        >
          <Icon name="pause" class="h-4 w-4" />
        </Show>
      </Button>
      <Button
        variant="ghost"
        size="icon"
        onClick={transport().onStop}
        onDblClick={transport().onStopDoubleClick}
        aria-label="Stop"
        class={centerIconButtonClass}
      >
        <Icon name="stop" class="h-4 w-4 fill-current" />
      </Button>
      <div class="flex items-center">
        <label class="flex items-center gap-1 text-xs text-muted-foreground pr-1">
          <input
            type="text"
            value={transport().tempoDraft()}
            size={Math.max(transport().tempoDraft().length + 1, 2)}
            class="w-auto appearance-none border border-border bg-timeline-surface px-2 py-1 text-xs text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary"
            inputmode="numeric"
            pattern="[0-9]*"
            onFocus={() => transport().setTempoEditing(true)}
            onBlur={() => {
              if (transport().tempoEditing()) {
                transport().commitTempo();
              }

              transport().setTempoEditing(false);
            }}
            onInput={(event) =>
              transport().setTempoDraft(event.currentTarget.value)
            }
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                transport().commitTempo();
                transport().setTempoEditing(false);
                event.currentTarget.blur();
              } else if (event.key === "Escape") {
                event.preventDefault();
                transport().setTempoDraft(String(transport().bpm));
                transport().setTempoEditing(false);
                event.currentTarget.blur();
              }
            }}
            onPointerDown={(event) => {
              if (event.button !== 0) return;
              transport().beginTempoDrag(event);
            }}
            onPointerMove={(event) => transport().updateTempoDrag(event)}
            onPointerUp={(event) => transport().endTempoDrag(event)}
            onPointerCancel={(event) => transport().endTempoDrag(event)}
          />
          <span class="text-xs text-muted-foreground">BPM</span>
        </label>
        <div role="group" aria-label="Time signature" class="flex items-center gap-0.5 pr-1 text-xs text-muted-foreground">
          <TimeSignatureInput field={transport().timeSignatureField} part="numerator" />
          <span aria-hidden="true">/</span>
          <TimeSignatureInput field={transport().timeSignatureField} part="denominator" />
        </div>
        <Button
          variant="ghost"
          size="icon"
          onClick={transport().onToggleMetronome}
          aria-pressed={transport().metronomeEnabled ? "true" : "false"}
          aria-label="Metronome"
          class={centerIconButtonClass}
        >
          <Icon name="metronome" class="h-4 w-4" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          onClick={transport().onToggleLoop}
          aria-pressed={transport().loopEnabled ? "true" : "false"}
          aria-label="Loop region"
          class={cn(
            centerIconButtonClass,
            transport().loopEnabled && "text-green-400",
          )}
        >
          <Icon name="repeat" class="h-4 w-4" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          onClick={transport().onToggleGrid}
          aria-pressed={transport().gridEnabled ? "true" : "false"}
          aria-label="Snap to grid"
          class={cn(
            centerIconButtonClass,
            transport().gridEnabled && "text-green-400",
          )}
        >
          <Icon name="grid" class="h-4 w-4" />
        </Button>
      <Button
        variant="ghost"
        size="sm"
        onClick={transport().onToggleFollow}
        aria-pressed={transport().followEnabled ? "true" : "false"}
        aria-label="Follow"
        title="Follow playback (Option+Shift+F on Mac, Ctrl+Shift+F on Windows)"
        class={cn(
          "h-7 px-2 text-xs text-muted-foreground hover:bg-timeline-surface-muted hover:text-foreground",
          transport().followEnabled && "bg-timeline-surface-muted text-foreground",
        )}
      >
        Follow
      </Button>
        <DropdownMenu>
          <DropdownMenuTrigger
            as={Button}
            variant="ghost"
            size="sm"
            class={nativeMenuTriggerClass}
            aria-label="Grid size"
          >
            {`1/${transport().gridDenominator}`}
          </DropdownMenuTrigger>
          <DropdownMenuContent
            class="w-full border-border bg-timeline-surface"
            style={{ width: "10rem" }}
          >
            <div class="p-1">
              <div class="px-2 pb-1 text-xs text-muted-foreground">Grid</div>
              <For each={gridDenominators}>
                {(denominator) => (
                  <DropdownMenuItem
                    class="cursor-pointer text-foreground"
                    onSelect={() =>
                      transport().onChangeGridDenominator(denominator)
                    }
                  >
                    1/{denominator}
                  </DropdownMenuItem>
                )}
              </For>
            </div>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
};

const SaveStatus: Component<{ projectMenu: TransportControlsProps["projectMenu"] }> = (props) => {
  const currentProject = () =>
    props.projectMenu.projects.find((project) => project.projectId === props.projectMenu.currentProjectId);

  const sharedOutboxFailure = useSharedOutboxFailure(() => ({
    projectId: props.projectMenu.currentProjectId,
    userId: props.projectMenu.currentUserId,
  }));

  const status = useProjectSaveStatus(() => ({
    projectId: props.projectMenu.currentProjectId,
    userId: props.projectMenu.currentUserId,
    mode: currentProject()?.mode,
    sharedOutboxStatus: props.projectMenu.sharedOutboxStatus,
    cloudBackupStatus: props.projectMenu.cloudBackupStatus,
    saveFailed: props.projectMenu.saveFailed,
    sharedOutboxFailure: sharedOutboxFailure(),
  }));

  const isLocal = () => status().compactLabel === "Local";

  return (
    <TopRightIconButton
      tooltip={status().label}
      class={status().class}
    >
      <Show when={isLocal()} fallback={<CloudSaveIcon />}>
        <LocalSaveIcon />
      </Show>
    </TopRightIconButton>
  );
};

type TopRightIconButtonProps = {
  tooltip: string;
  class?: string;
  ariaPressed?: boolean;
  onClick?: () => void;
  children: JSX.Element;
};

const TopRightIconButton: Component<TopRightIconButtonProps> = (props) => (
  <Tooltip>
    <TooltipTrigger
      as={Button}
      variant="ghost"
      size="icon"
      onClick={props.onClick}
      aria-pressed={props.ariaPressed === undefined ? undefined : props.ariaPressed ? "true" : "false"}
      aria-label={props.tooltip}
      class={cn(
        nativeMenuTriggerClass,
        "h-7 w-7 p-0",
        props.class,
      )}
    >
      {props.children}
    </TooltipTrigger>
    <TooltipContent>{props.tooltip}</TooltipContent>
  </Tooltip>
);

const LocalSaveIcon: Component = () => (
  <svg viewBox="0 0 20 20" class="h-4 w-4" aria-hidden="true">
    <path d="M4 5.5C4 4.7 4.7 4 5.5 4h9c.8 0 1.5.7 1.5 1.5v9c0 .8-.7 1.5-1.5 1.5h-9c-.8 0-1.5-.7-1.5-1.5z" fill="none" stroke="currentColor" stroke-width="1.5" />
    <path d="M7 4v4h6V4M7 13h6" stroke="currentColor" stroke-width="1.5" />
  </svg>
);

const CloudSaveIcon: Component = () => (
  <svg viewBox="0 0 20 20" class="h-4 w-4" aria-hidden="true">
    <path d="M6.5 15h7a3 3 0 0 0 .4-6 4.4 4.4 0 0 0-8.3-1.4A3.7 3.7 0 0 0 6.5 15Z" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="1.5" />
  </svg>
);

const PianoKeysIcon: Component = () => (
  <svg viewBox="0 0 20 20" class="h-4 w-4" aria-hidden="true">
    <rect x="2.5" y="4" width="15" height="12" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.5" />
    <path d="M6 4v12M10 4v12M14 4v12" stroke="currentColor" stroke-width="1" />
    <path d="M5 4h2.4v6H5zM9 4h2.4v6H9zM13 4h2.4v6H13z" fill="currentColor" />
  </svg>
);

const AutomationReEnableIcon: Component = () => (
  <svg viewBox="0 0 20 20" class="h-4 w-4" aria-hidden="true">
    <path d="M5 12.5 8 9.5l2.5 2.5L15 7.5" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.6" />
    <path d="M4.5 5.5A7 7 0 1 1 3 10" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.4" />
    <path d="M3 5.5h1.5V7" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.4" />
  </svg>
);

const MidiKeyboardToggle: Component<{ midiKeyboard: TransportControlsProps["midiKeyboard"] }> = (props) => {
  const midiKeyboard = () => props.midiKeyboard;
  const baseNoteLabel = () => `C${midiKeyboard().octave() + 4}`;

  const title = () => {
    const targetLabel = midiKeyboard().targetLabel();

    if (!midiKeyboard().enabled()) return "Turn on computer MIDI keyboard input";

    if (!targetLabel) return "Computer MIDI keyboard is on. Select an instrument track to play.";

    return `Computer MIDI keyboard is on: ${targetLabel}, ${baseNoteLabel()}`;
  };

  return (
    <TopRightIconButton
      onClick={midiKeyboard().toggle}
      ariaPressed={midiKeyboard().enabled()}
      tooltip={title()}
      class={cn(
        midiKeyboard().enabled() && "border-amber-500/60 bg-amber-500/20 text-amber-300",
        midiKeyboard().enabled() && midiKeyboard().canPlay() && "border-green-500/50 bg-green-600/20 text-green-300",
      )}
    >
      <PianoKeysIcon />
    </TopRightIconButton>
  );
};

const TransportControls: Component<TransportControlsProps> = (props) => {
  const tempo = useTransportTempoController({
    bpm: () => props.timeline.bpm,
    commitOnRelease: () => props.timeline.tempoCommitsOnRelease,
    onChangeBpm: (bpm) => props.timeline.onChangeBpm(bpm),
  });

  const timeSignatureField = useTransportTimeSignatureController({
    timeSignature: () => props.timeline.timeSignature,
    editable: () => props.timeline.timeSignatureEditable,
    onChange: (next) => props.timeline.onChangeTimeSignature(next),
  });

  return (
    <div class="grid grid-cols-[1fr_auto_1fr] items-center gap-2 border-b border-border bg-timeline-background p-2">
      <div class="justify-self-start flex items-center gap-1">
        <Button
          variant="ghost"
          size="sm"
          aria-pressed={props.browser.open ? "true" : "false"}
          aria-label={props.browser.open ? "Hide browser sidebar" : "Show browser sidebar"}
          class={cn(
            nativeMenuTriggerClass,
            "focus:outline-none",
            props.browser.open && "bg-timeline-surface-muted text-foreground",
          )}
          onClick={props.browser.onToggle}
        >
          <Icon
            name={props.browser.open ? "sidebar-open" : "sidebar-closed"}
            class="h-4 w-4"
          />
        </Button>
        <Show when={!isDesktopRenderer()}>
          <Menubar class="flex items-center gap-1">
            <FileMenu toolbar={props} />
            <EditMenu toolbar={props} />
            <ViewMenu toolbar={props} />
            <SettingsMenu toolbar={props} />
            <TracksMenu tracksMenu={props.tracksMenu} />
          </Menubar>
        </Show>
      </div>

      <div class="justify-self-center flex items-center gap-2">
        <ArrangementPosition
          playheadSec={props.playback.playheadSec}
          bpm={props.timeline.bpm}
          timeSignature={props.timeline.timeSignature}
          onLocate={props.playback.onLocate}
        />
        <TransportBar
          transport={{
            ...props.recording,
            ...props.playback,
            ...props.timeline,
            tempoDraft: tempo.tempoDraft,
            setTempoDraft: tempo.setTempoDraft,
            tempoEditing: tempo.tempoEditing,
            setTempoEditing: tempo.setTempoEditing,
            commitTempo: tempo.commitTempo,
            beginTempoDrag: tempo.beginTempoDrag,
            updateTempoDrag: tempo.updateTempoDrag,
            endTempoDrag: tempo.endTempoDrag,
            timeSignatureField,
          }}
        />
        <LocatorTransportButtons locators={props.locators} />
      </div>

      <div class="justify-self-end flex items-center gap-3">
        <Show when={props.automation.overrideCount > 0}>
          <TopRightIconButton
            onClick={props.automation.onReEnable}
            tooltip={`Re-enable automation (${props.automation.overrideCount})`}
            class="border-red-500/60 bg-red-500/20 text-red-200"
          >
            <AutomationReEnableIcon />
          </TopRightIconButton>
        </Show>
        <MidiMapToggle />
        <MidiKeyboardToggle midiKeyboard={props.midiKeyboard} />
        <Show when={props.projectMenu.viewOnly}>
          <span
            data-view-only
            title="You can play this project but not edit it."
            class="border border-border px-1.5 py-0.5 text-[11px] uppercase tracking-wide text-muted-foreground"
          >
            View only
          </span>
        </Show>
        <SaveStatus projectMenu={props.projectMenu} />
        <Show when={cpuLoadSourceKind()}>
          <CpuMeter />
        </Show>
      </div>
    </div>
  );
};

export default TransportControls;
