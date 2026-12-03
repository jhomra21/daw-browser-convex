import { Show, type Component } from "solid-js";
import type { FrozenTrackStatus } from "~/lib/freeze/frozen-track-status";

const EDITED_CAVEAT = "Time-based effects were not recalculated; unfreeze to hear them live.";

const label = (status: FrozenTrackStatus) => status.state === "asset-missing"
  ? "Frozen audio missing"
  : status.state === "stale"
    ? "Frozen · needs refreeze"
    : `Frozen · ${status.renderedBpm} BPM${status.edited ? " · edited" : ""}`;

const tooltip = (status: FrozenTrackStatus) => status.state === "asset-missing"
  ? "The frozen audio of this track cannot be read, so the track is silent. Unfreeze it to play its devices again."
  : [
    "This track plays its frozen audio instead of its devices. Unfreeze it to edit them.",
    status.state === "stale" ? "A device, sample or automation it was frozen with has changed, so the frozen audio is out of date. Use Refreeze Track to render it again." : "",
    status.edited ? `Its clips changed after the freeze. ${EDITED_CAVEAT}` : "",
    status.outsideQuality ? `The project tempo is ${status.ratio.toFixed(2)}x the tempo it was frozen at. Outside 0.75x to 1.33x the stretched audio loses quality; freeze the track again at the project tempo.` : "",
  ].filter(Boolean).join(" ");

// A frozen track plays its frozen audio in place of its devices. The badge says at which tempo it was frozen, whether its
// inputs or clips changed since, and warns when the project tempo stretches that audio outside the range it keeps its quality in.
export const FrozenTrackNotice: Component<{ status: FrozenTrackStatus | undefined }> = (props) => (
  <Show when={props.status}>
    {(status) => (
      <span
        role="status"
        class={["min-w-0 basis-full truncate pl-5 text-[10px] leading-tight", status().state !== "frozen" || status().outsideQuality ? "text-amber-500" : "text-foreground"]}
        title={tooltip(status())}
      >
        {label(status())}
      </span>
    )}
  </Show>
);
