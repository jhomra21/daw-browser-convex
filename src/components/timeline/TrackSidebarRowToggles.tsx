import type { Accessor, Component } from "solid-js";
import { cn } from "~/lib/utils";
import { getTrackChannelRole } from "@daw-browser/timeline-core/track-routing";
import type { Track } from "@daw-browser/timeline-core/types";
import type { TrackSidebarRowModel } from "./TrackSidebarRow";

type TrackSidebarRowTogglesProps = {
  track: Track;
  model: TrackSidebarRowModel;
  trackNumber: Accessor<number>;
  lockedByOther: boolean;
  recordDisabled: boolean;
};

// Ableton's activator (the track number box, twice as wide as the others), Solo and Arm, in the columns every header shares.
const TrackSidebarRowToggles: Component<TrackSidebarRowTogglesProps> = (props) => {
  const sidebar = () => props.model.sidebar();
  const muted = () => !!props.track.muted;
  const soloed = () => !!props.track.soloed;
  const armed = () => sidebar().recordArmTrackId === props.track.id;

  return (
    <>
      <button
        class={cn(
          "h-5 w-[76px] border-[0.5px] p-0 text-xs font-bold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary",
          props.lockedByOther
            ? "cursor-not-allowed border-border bg-timeline-surface-muted text-muted-foreground"
            : muted()
              ? "border-border bg-timeline-surface-muted text-muted-foreground hover:bg-muted"
              : "border-border bg-amber-400 text-black",
        )}
        type="button"
        disabled={props.lockedByOther}
        aria-pressed={!muted() ? "true" : "false"}
        aria-label={
          muted()
            ? `Activate track ${props.trackNumber()}`
            : `Deactivate track ${props.trackNumber()}`
        }
        title={
          props.lockedByOther
            ? "Track locked by another user"
            : muted()
              ? `Activate track ${props.trackNumber()}`
              : `Deactivate track ${props.trackNumber()}`
        }
        onClick={(event) => {
          event.stopPropagation();

          if (!props.lockedByOther) sidebar().onToggleMute(props.track.id);
        }}
      >
        {props.trackNumber()}
      </button>
      <button
        class={cn(
          "h-5 w-[34px] border-[0.5px] p-0 text-xs font-bold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary",
          props.lockedByOther
            ? "cursor-not-allowed border-border bg-muted/40 text-muted-foreground"
            : soloed()
              ? "border-blue-300 bg-blue-500/90 text-black"
              : "border-border bg-timeline-surface-muted text-foreground hover:bg-muted",
        )}
        type="button"
        aria-pressed={soloed() ? "true" : "false"}
        aria-label={
          soloed()
            ? `Unsolo track ${props.trackNumber()}`
            : `Solo track ${props.trackNumber()}`
        }
        disabled={props.lockedByOther}
        onClick={(event) => {
          event.stopPropagation();

          if (props.lockedByOther) return;
          sidebar().onToggleSolo(props.track.id);
        }}
        title={
          props.lockedByOther
            ? "Track locked by another user"
            : soloed()
              ? "Unsolo"
              : "Solo"
        }
      >
        S
      </button>
      <button
        class={cn(
          "flex h-5 w-[34px] items-center justify-center border-[0.5px] p-0 text-xs font-bold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary",
          props.recordDisabled
            ? "cursor-not-allowed border-red-900 bg-timeline-surface-muted text-red-900"
            : armed()
              ? "border-red-400 bg-red-500 text-black shadow-inner"
              : "border-red-500 text-red-700 dark:text-red-400 hover:bg-red-500/20",
        )}
        type="button"
        aria-pressed={armed() ? "true" : "false"}
        aria-label={
          armed()
            ? `Disarm track ${props.trackNumber()} for recording`
            : `Arm track ${props.trackNumber()} for recording`
        }
        title={
          props.lockedByOther
            ? "Track locked by another user"
            : getTrackChannelRole(props.track) === "return"
              ? "Return tracks cannot be armed for recording"
              : getTrackChannelRole(props.track) === "group"
                ? "Group tracks cannot be armed for recording"
                : armed()
                  ? "Disarm recording"
                  : "Arm for recording"
        }
        disabled={props.recordDisabled}
        onClick={(event) => {
          event.stopPropagation();

          if (props.recordDisabled) return;
          sidebar().onToggleRecordArm(props.track.id);
        }}
      >
        R
      </button>
    </>
  );
};

export default TrackSidebarRowToggles;
