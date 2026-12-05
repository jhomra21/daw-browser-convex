import { createSignal, type Component } from "solid-js";
import { formatMixerPan } from "@daw-browser/shared";
import Knob from "~/components/ui/knob";
import { ParameterGestureProvider } from "~/components/effects/effect-parameter-interaction";
import type { ParameterGestureHandle } from "~/components/timeline/parameter-gesture-owner";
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

// The knob reports a gesture through the owner contract every device control uses; this owner turns one gesture into
// previews while it lasts and a single commit when it ends, and a one-off value (double-click) into a single commit.
const MixerPanKnob: Component<MixerPanKnobProps> = (props) => {
  const mapMode = useMidiMapMode();
  const [draft, setDraft] = createSignal<string | null>(null);
  let gesture: { startValue: number; latest: number } | undefined;
  let oneOff = false;

  const owner: ParameterGestureHandle = {
    open: () => {
      gesture ??= { startValue: props.value, latest: props.value };
    },
    tick: (_holder, emit) => {
      if (!gesture) return false;
      emit();

      return true;
    },
    end: () => {
      const closed = gesture;

      gesture = undefined;

      if (closed && closed.latest !== closed.startValue) props.onCommit(closed.latest, closed.startValue);
    },
    cancel: () => {
      const closed = gesture;

      gesture = undefined;

      if (closed) props.onCancel(closed.startValue);
    },
    once: (emit) => {
      oneOff = true;
      emit();
      oneOff = false;
    },
    isOpen: () => gesture !== undefined,
    closed: () => 0,
  };

  const change = (value: number) => {
    if (oneOff) {
      props.onCommit(value, props.value);

      return;
    }

    if (gesture) gesture.latest = value;
    props.onPreview(value);
  };

  return (
    <div class="flex min-w-0 items-center gap-0.5" title={props.title}>
      <ParameterGestureProvider owner={owner}>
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
          onValueChange={change}
        />
      </ParameterGestureProvider>
      <output class="w-8 text-left font-mono text-xxs leading-none text-foreground" aria-hidden="true">
        {draft() ?? formatMixerPan(props.value)}
      </output>
    </div>
  );
};

export default MixerPanKnob;
