import type { Component } from "solid-js";
import type { JSX } from "@solidjs/web";
import { isDeviceInteractiveTarget } from "~/components/timeline/device-interaction";
import { isEditableKeyboardTarget } from "~/lib/keyboard-event-target";

// The instrument is the one device of its track: a press on it takes focus, and Delete on that focus removes it as it does an effect card.
// Only the chain is marked keyboard-local, so without this Delete on an instrument would reach the timeline and ask to delete the track.
export const EffectsPanelInstrumentFrame: Component<{
  canWrite: boolean;
  onDelete: () => void;
  children: JSX.Element;
}> = (props) => (
  <div
    class="flex h-full shrink-0 items-stretch outline-none"
    data-instrument-device=""
    data-timeline-keyboard-local="true"
    tabindex="-1"
    onPointerDown={(event) => {
      if (!isEditableKeyboardTarget(event.target)) event.currentTarget.focus({ preventScroll: true });
    }}
    onKeyDown={(event) => {
      if (
        (event.key !== "Delete" && event.key !== "Backspace")
        || isEditableKeyboardTarget(event.target)
        || isDeviceInteractiveTarget(event.target)
        || !props.canWrite
      ) return;
      event.preventDefault();
      event.stopPropagation();
      props.onDelete();
    }}
  >
    {props.children}
  </div>
);
