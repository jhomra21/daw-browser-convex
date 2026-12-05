import type { Accessor, Component } from "solid-js";
import MixerPanKnob from "./MixerPanKnob";
import type { Track } from "@daw-browser/timeline-core/types";
import type { TrackSidebarRowModel } from "./TrackSidebarRow";

type TrackSidebarRowMixerProps = {
  track: Track;
  model: TrackSidebarRowModel;
  trackNumber: Accessor<number>;
  disabled: boolean;
  lockedByOther: boolean;
};

const TrackSidebarRowMixer: Component<TrackSidebarRowMixerProps> = (props) => {
  const automationMeta = () =>
    props.model.automationMetaByTrackId().get(props.track.id);

  return (
    <div class="flex h-5 items-center" data-mixer-section>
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
    </div>
  );
};

export default TrackSidebarRowMixer;
