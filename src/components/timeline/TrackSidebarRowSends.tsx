import type { Accessor, Component } from "solid-js";
import { Show } from "solid-js";
import { getTrackChannelRole } from "@daw-browser/timeline-core/track-routing";
import type { Track } from "@daw-browser/timeline-core/types";
import { RECORDING_TARGET_LOCKED_REASON } from "~/lib/track-recording-target";
import TrackSendKnobs from "./TrackSendKnobs";
import type { TrackSidebarRowModel } from "./TrackSidebarRow";

type TrackSidebarRowSendsProps = {
  track: Track;
  model: TrackSidebarRowModel;
  trackNumber: Accessor<number>;
  lockedByOther: boolean;
  recordingLocked: Accessor<boolean>;
};

// One send knob per return, on the header's second row while View > Mixer is on. Group and return tracks have none.
const TrackSidebarRowSends: Component<TrackSidebarRowSendsProps> = (props) => {
  const sendsDisabled = () =>
    props.lockedByOther ||
    props.recordingLocked() ||
    !props.model.canWriteTrackRouting(props.track);

  return (
    <Show when={getTrackChannelRole(props.track) === "track"}>
      <div class="flex min-w-0 flex-1 flex-wrap items-center gap-x-2" data-mixer-section>
        <TrackSendKnobs
          track={props.track}
          model={props.model}
          trackNumber={props.trackNumber()}
          disabled={sendsDisabled()}
          disabledReason={
            props.lockedByOther
              ? "Track locked by another user"
              : props.recordingLocked()
                ? RECORDING_TARGET_LOCKED_REASON
                : undefined
          }
        />
      </div>
    </Show>
  );
};

export default TrackSidebarRowSends;
