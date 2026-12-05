import { For, createSignal, type Component } from "solid-js";
import {
  formatMixerVolumeDb,
  linearFromDb,
  mixerSliderPositionToGain,
  mixerVolumeToSliderPosition,
  MIXER_VOLUME_SLIDER_STEP,
} from "@daw-browser/shared";
import type { Track } from "@daw-browser/timeline-core/types";
import Knob from "~/components/ui/knob";
import { ParameterGestureProvider } from "~/components/effects/effect-parameter-interaction";
import { createMixerKnobGesture } from "./mixer-knob-gesture";
import { parseTypedValue } from "~/hooks/typed-value-draft";
import type { TrackSidebarRowModel } from "./TrackSidebarRow";

// A send amount is a gain from 0 to 1 (0 dB), shown in dB like the volume fader. The knob turns along the fader's dB
// scale, so its value is a fader position and tops out at the position of 0 dB. Unlike the volume, the amount is not
// rounded to 0.01: that would make everything under -46 dB the same as off.
const FULL_SEND_POSITION = mixerVolumeToSliderPosition(1);

const amountFromPosition = (position: number) => Math.min(1, mixerSliderPositionToGain(position));

const parseSendDb = (text: string) => {
  if (/^\s*-?inf\s*$/i.test(text)) return 0;
  const decibels = parseTypedValue(text, { min: -60, max: 0, unit: "dB" });

  return decibels === null ? null : mixerVolumeToSliderPosition(linearFromDb(decibels));
};

type SendKnobProps = {
  amount: number;
  disabled: boolean;
  ariaLabel: string;
  title: string;
  onPreview: (amount: number) => void;
  onCommit: (amount: number) => void;
  onCancel: () => void;
};

const SendKnob: Component<SendKnobProps> = (props) => {
  const [draft, setDraft] = createSignal<string | null>(null);

  const gesture = createMixerKnobGesture({
    value: () => props.amount,
    onPreview: (amount) => props.onPreview(amount),
    onCommit: (amount) => props.onCommit(amount),
    onCancel: () => props.onCancel(),
  });

  return (
    <div class="flex shrink-0 items-center gap-0.5" title={props.title}>
      <ParameterGestureProvider owner={gesture.owner}>
        <Knob
          class="-my-1"
          value={mixerVolumeToSliderPosition(props.amount)}
          min={0}
          max={FULL_SEND_POSITION}
          step={MIXER_VOLUME_SLIDER_STEP}
          size={14}
          resetValue={0}
          showValue={false}
          parseValue={parseSendDb}
          onValueDraftChange={setDraft}
          disabled={props.disabled}
          ariaLabel={props.ariaLabel}
          valueLabel={formatMixerVolumeDb(props.amount)}
          onValueChange={(position) => gesture.change(amountFromPosition(position))}
        />
      </ParameterGestureProvider>
      <output class="w-8 text-left font-mono text-xxs leading-none text-foreground" aria-hidden="true">
        {draft() ?? formatMixerVolumeDb(props.amount)}
      </output>
    </div>
  );
};

type TrackSendKnobsProps = {
  track: Track;
  model: TrackSidebarRowModel;
  trackNumber: number;
  disabled: boolean;
  disabledReason: string | undefined;
};

// One knob per return track, in the order the returns are listed.
const TrackSendKnobs: Component<TrackSendKnobsProps> = (props) => (
  <For each={props.model.returnTracks()}>
    {(returnTrack, index) => (
      <div class="flex shrink-0 items-center gap-0.5">
        <span class="text-xxs leading-none text-muted-foreground" aria-hidden="true">
          {String.fromCharCode(65 + index())}
        </span>
        <SendKnob
          amount={props.model.displaySendAmount(props.track, returnTrack.id)}
          disabled={props.disabled}
          ariaLabel={`Track ${props.trackNumber} send ${props.model.displayTrackName(returnTrack)}`}
          title={props.disabledReason ?? `Send to ${props.model.displayTrackName(returnTrack)}`}
          onPreview={(amount) => props.model.sidebar().onSendPreview(props.track.id, returnTrack.id, amount)}
          onCommit={(amount) => props.model.sidebar().onSendChange(props.track.id, returnTrack.id, amount)}
          onCancel={() => props.model.sidebar().onSendCancel(props.track.id)}
        />
      </div>
    )}
  </For>
);

export default TrackSendKnobs;
