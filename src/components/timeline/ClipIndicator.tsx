import type { Component } from "solid-js";

// Ableton-style clip LEDs, one above each channel bar; unlit they match the empty bar below them. The meter frame reports one clip flag for both channels, so they light
// together and stay lit until clicked. One button wraps both so the reset is a single tab stop.
const ClipIndicator: Component<{
  label: string;
  lit: boolean;
  onReset: () => void;
}> = (props) => (
  <button
    type="button"
    aria-label={props.label}
    data-clipped={props.lit ? "true" : "false"}
    title="Clip indicator. Click to reset."
    class="absolute inset-x-0 top-0 flex h-1 justify-center gap-1"
    onPointerDown={(event) => event.stopPropagation()}
    onClick={(event) => {
      event.stopPropagation();
      props.onReset();
    }}
  >
    <span class={`h-full w-1 ${props.lit ? "bg-meter-clipping" : "bg-meter-well"}`} />
    <span class={`h-full w-1 ${props.lit ? "bg-meter-clipping" : "bg-meter-well"}`} />
  </button>
);

export default ClipIndicator;
