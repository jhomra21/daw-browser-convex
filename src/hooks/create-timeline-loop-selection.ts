import type { Accessor } from "solid-js";
import type { TimelineSelectionController } from "~/lib/timeline-selection";
import type { RuntimeTrack } from "~/lib/timeline-runtime-types";

type TimelineLoopSelectionOptions = {
  selection: TimelineSelectionController;
  tracks: Accessor<RuntimeTrack[]>;
  loop: {
    enabled: Accessor<boolean>;
    startSec: Accessor<number>;
    endSec: Accessor<number>;
    setEnabled: (value: boolean | ((current: boolean) => boolean)) => void;
    setRegion: (startSec: number, endSec: number) => void;
  };
  toggleWithoutSelection: () => void;
  canEnable: () => boolean;
  onUnavailable: () => void;
  onChanged: () => void;
};

const loopSelectionBounds = (options: TimelineLoopSelectionOptions) => {
  const range = options.selection.rangeSelection();

  if (range) return { startSec: range.startSec, endSec: range.endSec };

  const selectedIds = options.selection.selectedClipIds();

  const selectedClips = options.tracks().flatMap((track) =>
    track.clips.filter((clip) => selectedIds.has(clip.id)),
  );

  const firstClip = selectedClips[0];

  if (!firstClip) return null;

  return selectedClips.slice(1).reduce(
    (current, clip) => ({
      startSec: Math.min(current.startSec, clip.startSec),
      endSec: Math.max(current.endSec, clip.startSec + clip.duration),
    }),
    { startSec: firstClip.startSec, endSec: firstClip.startSec + firstClip.duration },
  );
};

export const createTimelineLoopSelectionCommand = (options: TimelineLoopSelectionOptions) => () => {
  const bounds = loopSelectionBounds(options);

  if (!bounds) {
    options.toggleWithoutSelection();

    return;
  }

  if (
    options.loop.enabled()
    && options.loop.startSec() === bounds.startSec
    && options.loop.endSec() === bounds.endSec
  ) {
    options.loop.setEnabled(false);
    options.onChanged();

    return;
  }

  if (!options.canEnable()) {
    options.onUnavailable();

    return;
  }

  options.loop.setRegion(bounds.startSec, bounds.endSec);
  options.loop.setEnabled(true);
  options.onChanged();
};
