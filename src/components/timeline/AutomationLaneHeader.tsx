import type { Component } from "solid-js";
import { Show } from "solid-js";
import type { JSX } from "@solidjs/web";

type AutomationLaneHeaderProps = {
  heightPx: number;
  // Where the owner's name cell starts, so a lane under a grouped track lines up with it.
  indentPx: number;
  hasEnvelope: boolean;
  pointCount: number;
  // What the lane belongs to, for the buttons' labels: "track 3" or "master".
  owner: string;
  // The "+" of Ableton's lane header: only the track's last lane carries it.
  onAdd?: () => void;
  onHide?: () => void;
  // The device and parameter chooser.
  children: JSX.Element;
};

// An automation lane's header like Ableton's: a tinted cell on the left holding the chooser, and the lane's own buttons
// under the Solo and Arm columns of the header above it.
const AutomationLaneHeader: Component<AutomationLaneHeaderProps> = (props) => (
  <div
    class="flex border-b border-automation/20 text-xxs"
    style={{ height: `${props.heightPx}px` }}
  >
    <div
      class="flex min-w-0 flex-1 items-start gap-1 bg-automation/10 px-1 pt-1"
      style={{ "margin-left": `${props.indentPx}px` }}
    >
      <span
        class={["mt-2.5 h-1.5 w-1.5 shrink-0 rounded-full bg-red-500", { "opacity-30": !props.hasEnvelope }]}
        title="Automation"
      />
      {props.children}
    </div>
    <div class="flex shrink-0 items-start gap-2 pl-1 pr-[26px] pt-1.5">
      <span class="w-[76px] truncate text-right leading-5 text-muted-foreground">{props.pointCount} pts</span>
      <Show when={props.onAdd} fallback={<span class="w-[34px]" aria-hidden="true" />}>
        <button
          type="button"
          class="h-5 w-[34px] border-[0.5px] border-border bg-timeline-surface-muted text-xs font-semibold text-red-700 hover:bg-red-500/20 dark:text-red-200"
          aria-label={`Add automation lane for ${props.owner}`}
          title="Add another automation lane"
          onClick={(event) => {
            event.stopPropagation();
            props.onAdd?.();
          }}
        >
          +
        </button>
      </Show>
      <Show when={props.onHide}>
        <button
          type="button"
          class="h-5 w-[34px] border-[0.5px] border-border bg-timeline-surface-muted text-xs font-semibold text-error-foreground hover:border-red-400"
          aria-label={`Hide automation lane for ${props.owner}`}
          title="Hide automation lane"
          onClick={(event) => {
            event.stopPropagation();
            props.onHide?.();
          }}
        >
          ×
        </button>
      </Show>
    </div>
  </div>
);

export default AutomationLaneHeader;
