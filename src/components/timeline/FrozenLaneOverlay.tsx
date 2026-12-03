import { createMemo, For, Show, type Component } from "solid-js";
import type { Track } from "@daw-browser/timeline-core/types";
import { deriveFrozenTrackClips, freezeTailClipId } from "~/lib/freeze/apply-track-freezes";

// The texture of a frozen track's lane, after Live: its clips are hatched, and what rings out after them (the frozen tail) is
// a lighter, dashed cross-hatch. The overlay lets pointer events through to the real clips.
export const FrozenLaneOverlay: Component<{
  track: Track;
  bpm: number;
  clipLaneHeightPx: number;
  timeToX: (timeSec: number) => number;
}> = (props) => {
  const tailIds = createMemo(() => new Set(props.track.clips.map((clip) => freezeTailClipId(clip.id))));

  const derived = createMemo(() => {
    const freeze = props.track.freeze;

    return freeze && !props.track.collapsed ? deriveFrozenTrackClips(props.track, freeze, props.bpm) : [];
  });

  return (
    <Show when={derived().length > 0}>
      <For each={derived()}>
        {(clip) => {
          const isTail = () => tailIds().has(clip.id);
          const left = () => props.timeToX(clip.startSec);

          return (
            <div
              {...(isTail() ? { "data-frozen-tail": "" } : { "data-frozen-clip": "" })}
              class={["pointer-events-none absolute z-10 rounded-sm", isTail() ? "border border-dashed border-foreground/25 text-foreground/15" : "text-foreground/20"]}
              style={{
                left: `${left()}px`,
                width: `${Math.max(0, props.timeToX(clip.startSec + clip.duration) - left())}px`,
                top: "4px",
                height: `${Math.max(0, props.clipLaneHeightPx - 8)}px`,
                "background-image": isTail()
                  ? "repeating-linear-gradient(45deg, currentColor 0 1px, transparent 1px 6px), repeating-linear-gradient(135deg, currentColor 0 1px, transparent 1px 6px)"
                  : "repeating-linear-gradient(135deg, currentColor 0 1px, transparent 1px 5px)",
              }}
            />
          );
        }}
      </For>
    </Show>
  );
};
