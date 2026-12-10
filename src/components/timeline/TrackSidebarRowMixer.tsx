import type { Accessor, Component } from "solid-js";
import { Show } from "solid-js";
import MixerPanField from "./MixerPanField";
import MixerVolumeSlider from "./MixerVolumeSlider";
import type { Track } from "@daw-browser/timeline-core/types";
import type { TrackSidebarRowModel } from "./TrackSidebarRow";

type TrackSidebarRowMixerProps = {
  track: Track;
  model: TrackSidebarRowModel;
  trackNumber: Accessor<number>;
  lockedByOther: boolean;
};

// The volume and pan fields on a header's line while View > Mixer is on. A collapsed row keeps only the volume, in the
// same column, so the fields line up across rows.
const TrackSidebarRowMixer: Component<TrackSidebarRowMixerProps> = (props) => {
  const automationMeta = () => props.model.automationMetaByTrackId().get(props.track.id);

  const lockedTitle = (label: string) =>
    props.lockedByOther ? "Track locked by another user" : label;

  return (
    <div class="mr-1 flex items-center gap-1" data-mixer-section>
      <div class="relative flex h-5 w-14 items-center">
        <Show when={automationMeta()?.volumeEnvelope}>
          <span class="track-automation-indicator absolute right-0 top-0 z-10 h-2 w-2 rounded-full bg-red-500" />
        </Show>
        <MixerVolumeSlider
          value={props.model.displayVolume(props.track)}
          disabled={props.lockedByOther}
          automated={!!automationMeta()?.volumeEnvelope}
          automationRange={automationMeta()?.volumeRange}
          mapTargetKey={props.track.id}
          ariaLabel={`Track ${props.trackNumber()} volume`}
          title={lockedTitle(`Track ${props.trackNumber()} volume`)}
          onSelect={() => {
            props.model.automation().actions.selectParameter(props.track.id, {
              parameterId: "volume",
            });

            if (!props.lockedByOther) {
              props.model.automation().actions.overrideTarget(
                props.model.trackVolumeAutomationTargetKey(props.track.id),
              );
            }
          }}
          onPreview={(nextVolume) => props.model.previewTrackVolume(props.track, nextVolume)}
          onCommit={(nextVolume, previousVolume) =>
            props.model.commitTrackVolume(props.track.id, nextVolume, previousVolume)
          }
          onCancel={(previousVolume) =>
            props.model.sidebar().onVolumePreview(
              props.track.id,
              previousVolume,
              !!props.track.muted,
            )
          }
          onReset={() =>
            props.model.commitTrackVolume(
              props.track.id,
              1,
              props.model.quantizeVolume(
                props.model.sidebar().trackById.get(props.track.id)?.volume ?? props.track.volume ?? 0.8,
              ),
            )
          }
        />
      </div>
      <div class="w-14">
        <Show when={!props.track.collapsed}>
          <MixerPanField
            value={props.model.displayPan(props.track)}
            disabled={props.lockedByOther}
            automated={!!automationMeta()?.panEnvelope}
            automationRange={automationMeta()?.panRange}
            mapTargetKey={props.track.id}
            ariaLabel={`Track ${props.trackNumber()} pan`}
            title={lockedTitle(`Track ${props.trackNumber()} pan`)}
            onSelect={() =>
              props.model.automation().actions.selectParameter(props.track.id, {
                parameterId: "pan",
              })
            }
            onPreview={(nextPan) => props.model.sidebar().onPanPreview(props.track.id, nextPan)}
            onCommit={(nextPan, previousPan) => {
              if (nextPan !== previousPan)
                props.model.sidebar().onPanChange(props.track.id, nextPan);
            }}
            onCancel={(previousPan) =>
              props.model.sidebar().onPanCancel(props.track.id, previousPan)
            }
          />
        </Show>
      </div>
    </div>
  );
};

export default TrackSidebarRowMixer;
