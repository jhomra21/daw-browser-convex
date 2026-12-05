import type { Accessor, Component } from "solid-js";
import { For, Show } from "solid-js";
import { getTrackChannelRole } from "@daw-browser/timeline-core/track-routing";
import type { Track } from "@daw-browser/timeline-core/types";
import { cn } from "~/lib/utils";
import { RECORDING_TARGET_LOCKED_REASON } from "~/lib/track-recording-target";
import type { TrackSidebarRowModel } from "./TrackSidebarRow";

type TrackSidebarRowRoutingProps = {
  track: Track;
  model: TrackSidebarRowModel;
  trackNumber: Accessor<number>;
  recordingLocked: Accessor<boolean>;
};

const TrackSidebarRowRouting: Component<TrackSidebarRowRoutingProps> = (
  props,
) => {
  return (
    <div class="flex min-w-0 flex-col gap-1">
      <Show when={getTrackChannelRole(props.track) !== "group"}>
        <div class="relative focus-within:outline focus-within:outline-2 focus-within:outline-offset-[-2px] focus-within:outline-primary">
          <div
            class={cn(
              "flex h-7 w-full items-center justify-between border border-border bg-timeline-background px-2 text-xs text-foreground",
              !props.model.canWriteTrackRouting(props.track) &&
                "text-muted-foreground",
            )}
          >
            <span class="truncate">
              {props.model.outputTargetName(props.track)}
            </span>
            <svg
              class="h-3 w-3 shrink-0 text-muted-foreground"
              viewBox="0 0 12 12"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M2.5 4.5 6 8l3.5-3.5"
                stroke="currentColor"
                stroke-width="1.5"
              />
            </svg>
          </div>
          <select
            value={props.model.selectedOutputTargetId(props.track)}
            disabled={
              !props.model.canWriteTrackRouting(props.track) ||
              props.recordingLocked()
            }
            onClick={(event) => event.stopPropagation()}
            onChange={(event) =>
              props.model.handleOutputTargetChange(
                props.track,
                event.currentTarget.value,
              )
            }
            class="absolute inset-0 h-7 w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
            aria-label={`Track ${props.trackNumber()} output`}
            title={
              props.recordingLocked()
                ? RECORDING_TARGET_LOCKED_REASON
                : "Track output"
            }
          >
            <option value="">Master</option>
            <For each={props.model.groupTracks()}>
              {(groupTrack) => (
                <option value={groupTrack.id}>
                  {props.model.displayTrackName(groupTrack)}
                </option>
              )}
            </For>
          </select>
        </div>
      </Show>

      <Show when={getTrackChannelRole(props.track) === "track"}>
        <div class="relative focus-within:outline focus-within:outline-2 focus-within:outline-offset-[-2px] focus-within:outline-primary">
          <div
            class={cn(
              "flex h-7 w-full items-center justify-between border border-border bg-timeline-background px-2 text-xs text-foreground",
              (!props.model.canWriteTrackRouting(props.track) ||
                props.model.returnTracks().length === 0) &&
                "text-muted-foreground",
            )}
          >
            <span class="truncate">
              {props.model.sendTargetName(props.track)}
            </span>
            <svg
              class="h-3 w-3 shrink-0 text-muted-foreground"
              viewBox="0 0 12 12"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M2.5 4.5 6 8l3.5-3.5"
                stroke="currentColor"
                stroke-width="1.5"
              />
            </svg>
          </div>
          <select
            value={props.model.selectedSendTargetId(props.track)}
            disabled={
              !props.model.canWriteTrackRouting(props.track) ||
              props.model.returnTracks().length === 0 ||
              props.recordingLocked()
            }
            onClick={(event) => event.stopPropagation()}
            onChange={(event) =>
              props.model.handleSendTargetChange(
                props.track,
                event.currentTarget.value,
              )
            }
            class="absolute inset-0 h-7 w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
            aria-label={`Track ${props.trackNumber()} send`}
            title={
              props.recordingLocked()
                ? RECORDING_TARGET_LOCKED_REASON
                : props.model.returnTracks().length === 0
                  ? "Add a Return track to create sends"
                  : "Track send"
            }
          >
            <option value="">None</option>
            <For each={props.model.returnTracks()}>
              {(returnTrack) => (
                <option value={returnTrack.id}>
                  {props.model.displayTrackName(returnTrack)}
                </option>
              )}
            </For>
          </select>
        </div>
      </Show>
    </div>
  );
};

export default TrackSidebarRowRouting;
