import { createSignal, type Component } from "solid-js";
import { formatMixerPan } from "@daw-browser/shared";
import Knob from "~/components/ui/knob";
import { ParameterGestureProvider } from "~/components/effects/effect-parameter-interaction";
import { createMixerKnobGesture } from "./mixer-knob-gesture";
import { useMidiMapMode } from "~/context/midi-map-mode";

type MixerPanKnobProps = {
  value: number;
  disabled: boolean;
  automated: boolean;
  automationRange?: { min: number; max: number };
  ariaLabel: string;
  title: string;
  // The pan this knob sets, as MIDI Map Mode addresses it: a track ID.
  mapTargetKey: string;
  onSelect: () => void;
  onPreview: (value: number) => void;
  onCommit: (value: number, previousValue: number) => void;
  onCancel: (value: number) => void;
};

// One percent of full pan per step, the resolution of the "25L" text.
const PAN_STEP = 0.01;

const parsePanValue = (text: string) => {
  const normalized = text.trim().toUpperCase();

  if (normalized === "C") return 0;

  const match = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*([LR])?$/.exec(normalized);
  const percentage = Number(match?.[1]);

  if (!Number.isFinite(percentage)) return null;

  const side = match?.[2];
  const direction = side === "L" ? -1 : side === "R" ? 1 : Math.sign(percentage);

  return Math.max(-1, Math.min(1, (Math.abs(percentage) / 100) * direction));
};

const MixerPanKnob: Component<MixerPanKnobProps> = (props) => {
  const mapMode = useMidiMapMode();
  const [draft, setDraft] = createSignal<string | null>(null);

  const gesture = createMixerKnobGesture({
    value: () => props.value,
    onPreview: (value) => props.onPreview(value),
    onCommit: (value, previous) => props.onCommit(value, previous),
    onCancel: (previous) => props.onCancel(previous),
  });

  return (
    <div class="flex min-w-0 items-center gap-0.5" title={props.title}>
      <ParameterGestureProvider owner={gesture.owner}>
        <Knob
          class="-my-1"
          value={props.value}
          min={-1}
          max={1}
          step={PAN_STEP}
          size={14}
          bipolar
          resetValue={0}
          showValue={false}
          parseValue={parsePanValue}
          onValueDraftChange={setDraft}
          disabled={props.disabled}
          automated={props.automated}
          automationRange={props.automationRange}
          ariaLabel={props.ariaLabel}
          valueLabel={formatMixerPan(props.value)}
          onAutomationSelect={() => {
            if (!mapMode.select({ targetKey: props.mapTargetKey, parameterId: "pan" })) props.onSelect();
          }}
          onValueChange={gesture.change}
        />
      </ParameterGestureProvider>
      <output class="w-8 text-left font-mono text-xxs leading-none text-foreground" aria-hidden="true">
        {draft() ?? formatMixerPan(props.value)}
      </output>
    </div>
  );
};

export default MixerPanKnob;
