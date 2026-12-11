import type { Component } from "solid-js";
import type { JSX } from "@solidjs/web";
import { isEditableKeyboardTarget } from "~/lib/keyboard-event-target";

// The instrument (built-in or a VST3) is the one device of its track: a press on it takes focus, and Delete on that focus removes it as it does an effect card.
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
      // A control that used the key itself (a knob's typed value) prevents its default.
      if (
        (event.key !== "Delete" && event.key !== "Backspace")
        || event.defaultPrevented
        || isEditableKeyboardTarget(event.target)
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
