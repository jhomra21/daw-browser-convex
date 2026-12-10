import type { Component } from "solid-js";
import { cn } from "~/lib/utils";
import ClipIndicator from "./ClipIndicator";

type TrackMeterProps = {
  label: string;
  lit: boolean;
  onReset: () => void;
  left: number;
  right: number;
};

// Ableton's stereo meter at the right edge of a header: it spans the row's full height, with the clip LED on top.
const TrackMeter: Component<TrackMeterProps> = (props) => (
  <div class="track-meter-strip relative my-1.5 ml-2 mr-1.5 shrink-0 self-stretch">
    <ClipIndicator label={props.label} lit={props.lit} onReset={props.onReset} />
    <div class="absolute inset-x-0 bottom-0 top-1.5 flex items-end justify-center gap-1" aria-hidden="true">
      <div class="relative h-full w-1 overflow-hidden bg-meter-well">
        <div
          class={cn("absolute bottom-0 w-full transition-all duration-75", props.left >= 0.98 ? "bg-meter-clipping" : "bg-meter-safe")}
          style={{ height: `${props.left * 100}%` }}
        />
      </div>
      <div class="relative h-full w-1 overflow-hidden bg-meter-well">
        <div
          class={cn("absolute bottom-0 w-full transition-all duration-75", props.right >= 0.98 ? "bg-meter-clipping" : "bg-meter-safe")}
          style={{ height: `${props.right * 100}%` }}
        />
      </div>
    </div>
  </div>
);

export default TrackMeter;
