import { Show, type Component } from "solid-js";
import type { FrozenTrackStatus } from "~/lib/freeze/frozen-track-status";

// A frozen track plays its frozen audio in place of its devices. The badge says at which tempo it was frozen, and warns when
// the project tempo stretches that audio outside the range it keeps its quality in.
export const FrozenTrackNotice: Component<{ status: FrozenTrackStatus | undefined }> = (props) => (
  <Show when={props.status}>
    {(status) => (
      <span
        role="status"
        class={["basis-full whitespace-nowrap pl-5 text-[10px] leading-none", status().missing || status().outsideQuality ? "text-amber-500" : "text-foreground"]}
        title={status().missing
          ? "The frozen audio of this track cannot be read, so the track is silent. Unfreeze it to play its devices again."
          : `This track plays its frozen audio instead of its devices. Unfreeze it to edit them.${status().outsideQuality
            ? ` The project tempo is ${status().ratio.toFixed(2)}x the tempo it was frozen at. Outside 0.75x to 1.33x the stretched audio loses quality; freeze the track again at the project tempo.`
            : ""}`}
      >
        {status().missing ? "Frozen audio missing" : `Frozen at ${status().renderedBpm} BPM`}
      </span>
    )}
  </Show>
);
