import { Show, type Component } from "solid-js";
import { nameMaxLength } from "@daw-browser/control";
import { getTrackChannelRole } from "@daw-browser/timeline-core/track-routing";
import type { Track } from "@daw-browser/timeline-core/types";
import { cn } from "~/lib/utils";
import { RenameInput } from "./RenameInput";
import type { TrackSidebarRowModel } from "./TrackSidebarRow";

type TrackSidebarRowNameProps = {
  track: Track;
  model: TrackSidebarRowModel;
  trackNumber: number;
};

// The track's name in its header: the button that selects the track, or the in-place editor while Rename is open.
const TrackSidebarRowName: Component<TrackSidebarRowNameProps> = (props) => {
  const sidebar = () => props.model.sidebar();
  const displayName = () => props.model.displayTrackName(props.track);

  const renaming = () => {
    const editing = sidebar().rename.editing();

    return editing?.kind === "track" && editing.id === props.track.id;
  };

  return (
    <Show
      when={renaming()}
      fallback={
        <button
          class={cn(
            "flex min-w-0 flex-1 items-start justify-start px-0 text-left text-sm font-semibold leading-6 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary",
            props.track.collapsed ? "h-6" : "h-7",
          )}
          type="button"
          data-track-name
          onDblClick={(event) => {
            if (getTrackChannelRole(props.track) !== "group" || !props.track.collapsed) return;
            event.stopPropagation();
            sidebar().onToggleTrackCollapsed(props.track.id);
          }}
          onClick={(event) => {
            event.stopPropagation();

            if (props.model.suppressTrackClickId() === props.track.id) {
              props.model.setSuppressTrackClickId(undefined);

              return;
            }

            sidebar().onTrackClick(props.track.id);
          }}
          aria-label={`Select track ${props.trackNumber}: ${displayName()}`}
          title={`Select track ${props.trackNumber}: ${displayName()}`}
        >
          <span class="truncate">{displayName()}</span>
        </button>
      }
    >
      <RenameInput
        name={props.track.name}
        label="Track name"
        maxLength={nameMaxLength}
        class="h-6 min-w-0 flex-1 border border-primary bg-timeline-surface px-1 text-sm font-semibold text-foreground outline-none"
        onDone={(name) => void sidebar().rename.finish({ kind: "track", id: props.track.id }, name)}
      />
    </Show>
  );
};

export default TrackSidebarRowName;
