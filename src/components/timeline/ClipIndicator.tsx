import type { Component } from "solid-js";

// Ableton-style clip LED: lit by the owner on a clipped meter frame, stays lit until clicked.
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
    class={`absolute inset-x-0 top-0 h-1 ${props.lit ? "bg-meter-clipping" : "bg-black/75"}`}
    onPointerDown={(event) => event.stopPropagation()}
    onClick={(event) => {
      event.stopPropagation();
      props.onReset();
    }}
  />
);

export default ClipIndicator;
