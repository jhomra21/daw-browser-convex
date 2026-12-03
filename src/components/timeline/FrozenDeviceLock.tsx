import { Show, type Component } from "solid-js";
import type { Track } from "@daw-browser/timeline-core/types";

// Covers the devices of a frozen track: the track plays its frozen audio, so edits to its devices would change nothing
// until it is unfrozen. The cover takes the pointer, so no device control can be reached.
export const FrozenDeviceLock: Component<{ track: Track | undefined }> = (props) => (
  <Show when={props.track?.freeze}>
    <div
      data-frozen-device-lock
      class="absolute inset-0 z-20 flex items-center justify-center bg-timeline-background/70 text-xs text-muted-foreground"
    >
      Frozen. Unfreeze this track to edit its devices.
    </div>
  </Show>
);
