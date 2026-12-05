import type { Accessor, Component } from "solid-js";
import { Show } from "solid-js";
import { getTrackChannelRole } from "@daw-browser/timeline-core/track-routing";
import MixerPanKnob from "./MixerPanKnob";
import TrackSendKnobs from "./TrackSendKnobs";
import { RECORDING_TARGET_LOCKED_REASON } from "~/lib/track-recording-target";
import type { Track } from "@daw-browser/timeline-core/types";
import type { TrackSidebarRowModel } from "./TrackSidebarRow";

type TrackSidebarRowMixerProps = {
  track: Track;
  model: TrackSidebarRowModel;
  trackNumber: Accessor<number>;
  disabled: boolean;
  lockedByOther: boolean;
  recordingLocked: Accessor<boolean>;
};

const TrackSidebarRowMixer: Component<TrackSidebarRowMixerProps> = (props) => {
  const automationMeta = () =>
    props.model.automationMetaByTrackId().get(props.track.id);

  const sendsDisabled = () =>
    props.disabled ||
    props.recordingLocked() ||
    !props.model.canWriteTrackRouting(props.track);

  return (
    <div class="flex min-h-5 flex-wrap items-center gap-x-2" data-mixer-section>
      <MixerPanKnob
        value={props.model.displayPan(props.track)}
        disabled={props.disabled}
        automated={!!automationMeta()?.panEnvelope}
        automationRange={automationMeta()?.panRange}
        mapTargetKey={props.track.id}
        ariaLabel={`Track ${props.trackNumber()} pan`}
        title={
          props.lockedByOther
            ? "Track locked by another user"
            : `Track ${props.trackNumber()} pan`
        }
        onSelect={() =>
          props.model.automation().actions.selectParameter(props.track.id, {
            parameterId: "pan",
          })
        }
        onPreview={(nextPan) =>
          props.model.sidebar().onPanPreview(props.track.id, nextPan)
        }
        onCommit={(nextPan, previousPan) => {
          if (nextPan !== previousPan)
            props.model.sidebar().onPanChange(props.track.id, nextPan);
        }}
        onCancel={(previousPan) =>
          props.model.sidebar().onPanCancel(props.track.id, previousPan)
        }
      />
      <Show when={getTrackChannelRole(props.track) === "track"}>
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
      </Show>
    </div>
  );
};

export default TrackSidebarRowMixer;
