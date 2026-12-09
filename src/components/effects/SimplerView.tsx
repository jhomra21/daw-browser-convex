import type { JSX } from "@solidjs/web";
import { createSignal, Show, type Component } from "solid-js";
import {
  createDefaultSamplerParams,
  MAX_SAMPLED_INSTRUMENT_VOICES,
  normalizeSamplerInterpolation,
  type SamplerAutomationParameterId,
  type SamplerEnvelope,
  type SamplerFilterMode,
  type SamplerParams,
  type SamplerZone,
} from "@daw-browser/shared";
import type { SampledInstrumentBuffer } from "@daw-browser/audio-engine/sampled-instrument-region";
import { useParameterGesture } from "~/components/effects/effect-parameter-interaction";
import SampleWaveform from "~/components/effects/SampleWaveform";
import { PlayheadLines } from "~/components/effects/device-meters";
import {
  clampMarker,
  detuneOf,
  fadeOf,
  isLooping,
  isOneShotMode,
  loopEndOf,
  loopStartOf,
  markerRange,
  markerValue,
  maxFadeOf,
  moveMarker,
  setFade,
  setLoop,
  setOneShotMode,
  transposeOf,
  type SimplerMarker,
} from "~/components/effects/simpler-zone";
import { ChoiceMenu, DeviceToggleButton } from "~/components/ui/device-control";
import Knob from "~/components/ui/knob";
import { useDrag } from "~/hooks/useDrag";
import { useDevicePixelRatio } from "~/lib/device-pixel-ratio";
import { formatDeviceDb, formatDeviceFrequency, formatDevicePercent } from "~/lib/device-value-format";

type SimplerViewProps = {
  onAutomationParameterTouch?: (parameterId: SamplerAutomationParameterId) => void;
  params: SamplerParams;
  zone: SamplerZone;
  buffer: SampledInstrumentBuffer | undefined;
  canWrite: boolean;
  onUpdate: (updates: Partial<SamplerParams>) => void;
  onUpdateZone: (updates: Partial<SamplerZone>) => void;
  onUpdateMode: (playback: SamplerParams["playback"], updates: Partial<SamplerZone>) => void;
};

const FILTER_MODES = [
  { value: "lowpass", label: "Low-pass" },
  { value: "highpass", label: "High-pass" },
  { value: "bandpass", label: "Band-pass" },
  { value: "notch", label: "Notch" },
] satisfies { value: SamplerFilterMode; label: string }[];

const INTERPOLATIONS = [
  { value: "normal", label: "Normal" },
  { value: "good", label: "Good" },
  { value: "best", label: "Best" },
] satisfies { value: SamplerParams["interpolation"]; label: string }[];

const defaults = createDefaultSamplerParams();

const MARKER_KEY_STEP_SEC = 0.001;
const MARKER_KEY_PAGE_SEC = 0.1;

const formatSeconds = (seconds: number) => seconds < 1 ? `${Math.round(seconds * 1000)} ms` : `${seconds.toFixed(2)} s`;

const formatPan = (value: number) => value === 0 ? "C" : `${value < 0 ? "L" : "R"}${Math.round(Math.abs(value) * 100)}`;

const formatSigned = (value: number, unit: string) => `${value > 0 ? "+" : ""}${Math.round(value)} ${unit}`;

const formatSignedHz = (value: number) => `${value > 0 ? "+" : ""}${Math.abs(value) >= 1000 ? `${(value / 1000).toFixed(1)} kHz` : `${Math.round(value)} Hz`}`;

const formatGain = (gain: number) => gain === 0 ? "-inf dB" : formatDeviceDb(20 * Math.log10(gain), 1);

const Section: Component<{ title: string; headerAction?: JSX.Element; children: JSX.Element }> = (props) => (
  <section class="flex flex-col gap-1 border-l border-border pl-2">
    <div class="flex items-center justify-between gap-2 text-2xs uppercase leading-none tracking-widest text-muted-foreground">
      <span>{props.title}</span>
      {props.headerAction}
    </div>
    <div class="flex items-start gap-0.5">{props.children}</div>
  </section>
);

// A flag on the sample display: it drags with the pointer and nudges with the arrow keys, and never leaves the range the core accepts.
// A drag only previews; the zone is written once on release, because Start and End each change which region is decoded.
const MarkerFlag: Component<{
  label: string;
  marker: SimplerMarker;
  zone: SamplerZone;
  disabled: boolean;
  track: () => HTMLElement | undefined;
  onMove: (sec: number) => void;
  // The label and the grab area sit on the side of the flag that faces into the display, so a flag at either end stays inside it.
  labelSide: "left" | "right";
  labelRow: "top" | "bottom";
  class: string;
}> = (props) => {
  const [previewSec, setPreviewSec] = createSignal<number | undefined>(undefined);
  const duration = () => props.zone.sample.source.durationSec;
  const valueSec = () => previewSec() ?? markerValue(props.zone, props.marker);

  const gesture = useParameterGesture({
    onClosed: () => {
      drag.cancelDrag();
      setPreviewSec(undefined);
    },
  });

  const drag = useDrag({
    disabled: () => props.disabled,
    onDragStart: (_position, event) => {
      event.stopPropagation();
      setPreviewSec(markerValue(props.zone, props.marker));
      gesture.open();
    },
    onDragMove: (position, event) => {
      event.preventDefault();
      const rect = props.track()?.getBoundingClientRect();

      if (!rect || rect.width === 0) return;
      setPreviewSec(clampMarker(props.zone, props.marker, (position.x - rect.left) / rect.width * duration()));
    },
    onDragEnd: () => {
      const sec = previewSec();
      setPreviewSec(undefined);

      const move = props.onMove;

      if (sec !== undefined) gesture.tick(() => move(sec));
      gesture.end();
    },
    onDragCancel: () => {
      setPreviewSec(undefined);
      gesture.cancel();
    },
  });

  const handleKeyDown = (event: KeyboardEvent) => {
    if (props.disabled) return;
    const [min, max] = markerRange(props.zone, props.marker);
    const value = markerValue(props.zone, props.marker);

    const next = {
      ArrowLeft: value - MARKER_KEY_STEP_SEC,
      ArrowDown: value - MARKER_KEY_STEP_SEC,
      ArrowRight: value + MARKER_KEY_STEP_SEC,
      ArrowUp: value + MARKER_KEY_STEP_SEC,
      PageDown: value - MARKER_KEY_PAGE_SEC,
      PageUp: value + MARKER_KEY_PAGE_SEC,
      Home: min,
      End: max,
    }[event.key];

    if (next === undefined) return;
    event.preventDefault();
    const move = props.onMove;
    gesture.once(() => move(next));
  };

  return (
    <div
      role="slider"
      tabindex={props.disabled ? undefined : 0}
      aria-label={props.label}
      aria-disabled={props.disabled ? "true" : "false"}
      aria-valuemin={markerRange(props.zone, props.marker)[0]}
      aria-valuemax={markerRange(props.zone, props.marker)[1]}
      aria-valuenow={valueSec()}
      aria-valuetext={`${valueSec().toFixed(3)} s`}
      title={`${props.label} ${valueSec().toFixed(3)} s`}
      class="group absolute inset-y-0 z-10 w-0 touch-none focus-visible:outline-none"
      style={{ left: `${valueSec() / duration() * 100}%` }}
      onPointerDown={drag.onPointerDown}
      onKeyDown={handleKeyDown}
    >
      <div class={["absolute inset-y-0 w-3 cursor-ew-resize group-focus-visible:bg-foreground/20", props.labelSide === "right" ? "left-0" : "right-0"]} />
      <div class={["absolute inset-y-0 w-px", props.labelSide === "right" ? "left-0" : "right-0", props.class]} />
      <div class={["absolute whitespace-nowrap px-0.5 text-2xs leading-3 text-background", props.labelRow === "top" ? "top-0" : "bottom-0", props.labelSide === "right" ? "left-0" : "right-0", props.class]}>{props.label}</div>
    </div>
  );
};

const AdsrKnobs: Component<{
  name: string;
  envelope: SamplerEnvelope;
  defaults: SamplerEnvelope;
  disabled: boolean;
  onSelect?: (stage: "attack" | "decay" | "sustain" | "release") => void;
  onChange: (updates: Partial<SamplerEnvelope>) => void;
}> = (props) => (
  <>
    <Knob class="w-12" label="Attack" visibleLabel="A" ariaLabel={`${props.name} Attack`} valueLabel={formatSeconds(props.envelope.attackSec)} value={props.envelope.attackSec} resetValue={props.defaults.attackSec} min={0} max={60} step={0.001} logarithmic zeroAwareLogarithmic size={28} disabled={props.disabled} onAutomationSelect={() => props.onSelect?.("attack")} onValueChange={(attackSec) => props.onChange({ attackSec })} />
    <Knob class="w-12" label="Decay" visibleLabel="D" ariaLabel={`${props.name} Decay`} valueLabel={formatSeconds(props.envelope.decaySec)} value={props.envelope.decaySec} resetValue={props.defaults.decaySec} min={0} max={60} step={0.001} logarithmic zeroAwareLogarithmic size={28} disabled={props.disabled} onAutomationSelect={() => props.onSelect?.("decay")} onValueChange={(decaySec) => props.onChange({ decaySec })} />
    <Knob class="w-12" label="Sustain" visibleLabel="S" ariaLabel={`${props.name} Sustain`} percent valueLabel={formatDevicePercent(props.envelope.sustain)} value={props.envelope.sustain} resetValue={props.defaults.sustain} min={0} max={1} step={0.01} size={28} disabled={props.disabled} onAutomationSelect={() => props.onSelect?.("sustain")} onValueChange={(sustain) => props.onChange({ sustain })} />
    <Knob class="w-12" label="Release" visibleLabel="R" ariaLabel={`${props.name} Release`} valueLabel={formatSeconds(props.envelope.releaseSec)} value={props.envelope.releaseSec} resetValue={props.defaults.releaseSec} min={0} max={60} step={0.001} logarithmic zeroAwareLogarithmic size={28} disabled={props.disabled} onAutomationSelect={() => props.onSelect?.("release")} onValueChange={(releaseSec) => props.onChange({ releaseSec })} />
  </>
);

const SimplerView: Component<SimplerViewProps> = (props) => {
  const devicePixelRatio = useDevicePixelRatio();
  let track: HTMLDivElement | undefined;
  const [envelopeTab, setEnvelopeTab] = createSignal<"amp" | "filter">("amp");
  const oneShot = () => isOneShotMode(props.params.playback);
  const looping = () => isLooping(props.zone);
  const duration = () => props.zone.sample.source.durationSec;
  const percent = (sec: number) => `${sec / duration() * 100}%`;
  const disabled = () => !props.canWrite;

  return (
    <div class="flex min-h-0 flex-1 gap-2 p-1.5 text-xs text-muted-foreground">
      <div class="flex w-12 shrink-0 flex-col gap-1">
        <DeviceToggleButton label="Classic" ariaLabel="Classic mode" active={!oneShot()} disabled={disabled()} class="py-2" onClick={() => props.onUpdateMode("classic", setOneShotMode(props.zone, false))} />
        <DeviceToggleButton label="1-Shot" ariaLabel="1-Shot mode" active={oneShot()} disabled={disabled()} class="py-2" onClick={() => props.onUpdateMode("one-shot", setOneShotMode(props.zone, true))} />
      </div>
      <div class="flex min-w-0 flex-1 flex-col gap-0.5">
        <div class="relative h-16 bg-background/80" ref={(element) => { track = element; }}>
          <SampleWaveform
            sample={props.zone.sample}
            buffer={props.buffer?.buffer}
            sourceStartSec={props.zone.startSec}
            sourceEndSec={props.zone.endSec ?? duration()}
            durationSec={duration()}
            devicePixelRatio={devicePixelRatio()}
            class="absolute inset-0 h-full w-full opacity-80"
          />
          <PlayheadLines />
          <div class="absolute inset-y-0 left-0 bg-background/70" style={{ width: percent(props.zone.startSec) }} />
          <div class="absolute inset-y-0 right-0 bg-background/70" style={{ left: percent(props.zone.endSec ?? duration()) }} />
          <Show when={!oneShot() && looping()}>
            <div class="absolute inset-y-0 bg-amber-400/10" style={{ left: percent(loopStartOf(props.zone)), width: percent(loopEndOf(props.zone) - loopStartOf(props.zone)) }} />
            <div class="absolute inset-y-0 bg-amber-400/30" style={{ left: percent(loopEndOf(props.zone) - fadeOf(props.zone)), width: percent(fadeOf(props.zone)) }} />
          </Show>
          <MarkerFlag label="Start" marker="start" labelSide="right" labelRow="top" zone={props.zone} disabled={disabled()} track={() => track} onMove={(sec) => props.onUpdateZone(moveMarker(props.zone, "start", sec))} class="bg-cyan-400" />
          <MarkerFlag label="End" marker="end" labelSide="left" labelRow="top" zone={props.zone} disabled={disabled()} track={() => track} onMove={(sec) => props.onUpdateZone(moveMarker(props.zone, "end", sec))} class="bg-cyan-400" />
          <Show when={!oneShot() && looping()}>
            <MarkerFlag label="Loop start" marker="loopStart" labelSide="right" labelRow="bottom" zone={props.zone} disabled={disabled()} track={() => track} onMove={(sec) => props.onUpdateZone(moveMarker(props.zone, "loopStart", sec))} class="bg-amber-400" />
            <MarkerFlag label="Loop end" marker="loopEnd" labelSide="left" labelRow="bottom" zone={props.zone} disabled={disabled()} track={() => track} onMove={(sec) => props.onUpdateZone(moveMarker(props.zone, "loopEnd", sec))} class="bg-amber-400" />
          </Show>
        </div>
        <div class="flex items-start gap-1">
          <Knob class="w-14" label="Gain" valueLabel={formatGain(props.zone.gain)} value={props.zone.gain} resetValue={1} min={0} max={4} step={0.01} size={28} disabled={disabled()} onValueChange={(gain) => props.onUpdateZone({ gain })} />
          <Knob class="w-12" label="Pan" valueLabel={formatPan(props.zone.pan)} value={props.zone.pan} resetValue={0} min={-1} max={1} step={0.01} bipolar size={28} disabled={disabled()} onValueChange={(pan) => props.onUpdateZone({ pan })} />
          <Knob class="w-12" label="Transpose" visibleLabel="Transp" valueLabel={formatSigned(transposeOf(props.zone), "st")} value={transposeOf(props.zone)} resetValue={0} min={-48} max={48} step={1} bipolar size={28} disabled={disabled()} onValueChange={(semitones) => props.onUpdateZone({ tuneCents: semitones * 100 + detuneOf(props.zone) })} />
          <Knob class="w-12" label="Detune" valueLabel={formatSigned(detuneOf(props.zone), "ct")} value={detuneOf(props.zone)} resetValue={0} min={-50} max={50} step={1} bipolar size={28} disabled={disabled()} onValueChange={(cents) => props.onUpdateZone({ tuneCents: transposeOf(props.zone) * 100 + cents })} />
          <Show
            when={oneShot()}
            fallback={(
              <>
                <div class="flex flex-col items-center gap-1 px-1">
                  <div class="text-xs font-medium leading-none text-muted-foreground">Loop</div>
                  <DeviceToggleButton label={looping() ? "On" : "Off"} ariaLabel="Loop" active={looping()} disabled={disabled()} class="w-10" onClick={() => props.onUpdateZone(setLoop(props.zone, !looping()))} />
                </div>
                <Knob class="w-12" label="Fade" valueLabel={formatSeconds(fadeOf(props.zone))} value={fadeOf(props.zone)} resetValue={0} min={0} max={maxFadeOf(props.zone)} step={0.001} size={28} disabled={disabled() || !looping()} onValueChange={(fadeSec) => props.onUpdateZone(setFade(props.zone, fadeSec))} />
                <Knob class="w-12" label="Voices" valueLabel={String(props.params.polyphony)} value={props.params.polyphony} resetValue={defaults.polyphony} min={1} max={MAX_SAMPLED_INSTRUMENT_VOICES} step={1} size={28} disabled={disabled()} onValueChange={(polyphony) => props.onUpdate({ polyphony })} />
                <div class="flex flex-col items-center gap-1 px-1">
                  <div class="text-xs font-medium leading-none text-muted-foreground">Retrig</div>
                  <DeviceToggleButton label={props.params.retrigger ? "On" : "Off"} ariaLabel="Retrigger" active={props.params.retrigger} disabled={disabled()} class="w-10" onClick={() => props.onUpdate({ retrigger: !props.params.retrigger })} />
                </div>
              </>
            )}
          >
            <div class="flex flex-col items-center gap-1 px-1">
              <div class="text-xs font-medium leading-none text-muted-foreground">Mode</div>
              <DeviceToggleButton label={props.zone.envelopeMode === "gate" ? "Gate" : "Trigger"} ariaLabel={`Envelope mode: ${props.zone.envelopeMode}`} active={props.zone.envelopeMode === "gate"} disabled={disabled()} class="w-14" onClick={() => props.onUpdateZone({ envelopeMode: props.zone.envelopeMode === "gate" ? "trigger" : "gate" })} />
            </div>
          </Show>
          <div class="flex w-20 flex-col items-center gap-1 px-1">
            <div class="text-xs font-medium leading-none text-muted-foreground">Interpol</div>
            <ChoiceMenu label="Interpolation" choices={INTERPOLATIONS} value={props.params.interpolation} disabled={disabled()} onSelect={(value) => props.onUpdate({ interpolation: normalizeSamplerInterpolation(value) })} />
          </div>
        </div>
        <div class="flex items-start gap-1">
          <Section title="Filter" headerAction={<DeviceToggleButton label={props.params.filterEnabled ? "On" : "Off"} ariaLabel="Filter enabled" active={props.params.filterEnabled} disabled={disabled()} class="px-1.5 py-0.5" onClick={() => props.onUpdate({ filterEnabled: !props.params.filterEnabled })} />}>
            <div class="flex w-20 flex-col gap-1 pr-1">
              <ChoiceMenu label="Filter type" choices={FILTER_MODES} value={props.params.filterMode} disabled={disabled() || !props.params.filterEnabled} onSelect={(filterMode) => props.onUpdate({ filterMode })} />
            </div>
            <Knob class="w-14" label="Frequency" visibleLabel="Freq" valueLabel={formatDeviceFrequency(props.params.filterFrequencyHz, 1)} value={props.params.filterFrequencyHz} resetValue={defaults.filterFrequencyHz} min={20} max={20_000} step={1} logarithmic size={28} disabled={disabled() || !props.params.filterEnabled} onAutomationSelect={() => props.onAutomationParameterTouch?.("filter.frequency")} onValueChange={(filterFrequencyHz) => props.onUpdate({ filterFrequencyHz })} />
            <Knob class="w-12" label="Resonance" visibleLabel="Res" percent valueLabel={formatDevicePercent(props.params.filterResonance)} value={props.params.filterResonance} resetValue={defaults.filterResonance} min={0} max={1} step={0.01} size={28} disabled={disabled() || !props.params.filterEnabled} onAutomationSelect={() => props.onAutomationParameterTouch?.("filter.q")} onValueChange={(filterResonance) => props.onUpdate({ filterResonance })} />
            <Knob class="w-12" label="Filter envelope amount" visibleLabel="Env" percent valueLabel={formatDevicePercent(props.params.filterEnvelope.amount)} value={props.params.filterEnvelope.amount} resetValue={0} min={-1} max={1} step={0.01} bipolar size={28} disabled={disabled() || !props.params.filterEnabled} onAutomationSelect={() => props.onAutomationParameterTouch?.("filter.envAmount")} onValueChange={(amount) => props.onUpdate({ filterEnvelope: { ...props.params.filterEnvelope, amount } })} />
          </Section>
          <Section title="Env">
            <div class="flex flex-col gap-1 pr-1">
              <DeviceToggleButton label="Amp" ariaLabel="Amp envelope" active={envelopeTab() === "amp"} class="w-12" onClick={() => setEnvelopeTab("amp")} />
              <DeviceToggleButton label="Filter" ariaLabel="Filter envelope" active={envelopeTab() === "filter"} class="w-12" onClick={() => setEnvelopeTab("filter")} />
            </div>
            <Show
              when={envelopeTab() === "filter"}
              fallback={<AdsrKnobs name="Amp" envelope={props.params.ampEnvelope} defaults={defaults.ampEnvelope} disabled={disabled()} onSelect={(stage) => props.onAutomationParameterTouch?.(`amp.${stage}`)} onChange={(updates) => props.onUpdate({ ampEnvelope: { ...props.params.ampEnvelope, ...updates } })} />}
            >
              <AdsrKnobs name="Filter" envelope={props.params.filterEnvelope} defaults={defaults.filterEnvelope} disabled={disabled()} onChange={(updates) => props.onUpdate({ filterEnvelope: { ...props.params.filterEnvelope, ...updates } })} />
            </Show>
          </Section>
          <Section title="LFO">
            <div class="pr-1">
              <DeviceToggleButton label={props.params.lfo.enabled ? "On" : "Off"} ariaLabel="LFO enabled" active={props.params.lfo.enabled} disabled={disabled()} class="w-9" onClick={() => props.onUpdate({ lfo: { ...props.params.lfo, enabled: !props.params.lfo.enabled } })} />
            </div>
            <Knob class="w-14" label="Rate" valueLabel={`${props.params.lfo.frequencyHz.toFixed(props.params.lfo.frequencyHz >= 10 ? 1 : 2)} Hz`} value={props.params.lfo.frequencyHz} resetValue={defaults.lfo.frequencyHz} min={0.01} max={100} step={0.01} logarithmic size={28} disabled={disabled() || !props.params.lfo.enabled} onAutomationSelect={() => props.onAutomationParameterTouch?.("lfo.rate")} onValueChange={(frequencyHz) => props.onUpdate({ lfo: { ...props.params.lfo, frequencyHz } })} />
            <Knob class="w-14" label="Pitch" valueLabel={formatSigned(props.params.lfo.pitchCents, "ct")} value={props.params.lfo.pitchCents} resetValue={0} min={-2400} max={2400} step={1} bipolar size={28} disabled={disabled() || !props.params.lfo.enabled} onAutomationSelect={() => props.onAutomationParameterTouch?.("lfo.pitchDepth")} onValueChange={(pitchCents) => props.onUpdate({ lfo: { ...props.params.lfo, pitchCents } })} />
            <Knob class="w-16" label="LFO filter depth" visibleLabel="Filter" valueLabel={formatSignedHz(props.params.lfo.filterHz)} value={props.params.lfo.filterHz} resetValue={0} min={-20_000} max={20_000} step={10} bipolar size={28} disabled={disabled() || !props.params.lfo.enabled} onAutomationSelect={() => props.onAutomationParameterTouch?.("lfo.filterDepth")} onValueChange={(filterHz) => props.onUpdate({ lfo: { ...props.params.lfo, filterHz } })} />
            <Knob class="w-12" label="LFO amp depth" visibleLabel="Amp" percent valueLabel={formatDevicePercent(props.params.lfo.amp)} value={props.params.lfo.amp} resetValue={0} min={0} max={1} step={0.01} size={28} disabled={disabled() || !props.params.lfo.enabled} onAutomationSelect={() => props.onAutomationParameterTouch?.("lfo.ampDepth")} onValueChange={(amp) => props.onUpdate({ lfo: { ...props.params.lfo, amp } })} />
            <Knob class="w-12" label="LFO pan depth" visibleLabel="Pan" percent valueLabel={formatDevicePercent(props.params.lfo.pan)} value={props.params.lfo.pan} resetValue={0} min={0} max={1} step={0.01} size={28} disabled={disabled() || !props.params.lfo.enabled} onAutomationSelect={() => props.onAutomationParameterTouch?.("lfo.panDepth")} onValueChange={(pan) => props.onUpdate({ lfo: { ...props.params.lfo, pan } })} />
          </Section>
        </div>
      </div>
    </div>
  );
};

export default SimplerView;
