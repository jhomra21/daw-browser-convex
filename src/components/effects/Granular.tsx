import type { Component } from "solid-js";
import type { JSX } from "@solidjs/web";
import { createDefaultGranularParams, type GranularAutomationParameterId, type GranularParams, type SamplerZone } from "@daw-browser/shared";
import EffectShell from "~/components/effects/EffectShell";
import Knob from "~/components/ui/knob";
import { DeviceToggleButton } from "~/components/ui/device-control";
import { formatDeviceDb, formatDevicePercent } from "~/lib/device-value-format";
import { parseSampleDragData, SAMPLE_DRAG_DATA_TYPE, toDeviceSample } from "~/lib/sample-drag-data";
import { resolveDefaultSampleReference } from "~/lib/default-sample-cache";
import { takeTypedNumber } from "~/lib/when-number";
import type { GranularLoadStatus } from "~/lib/sampler-buffer-sync";

type GranularProps = {
  onAutomationParameterTouch?: (parameterId: GranularAutomationParameterId) => void;
  params: GranularParams;
  status?: GranularLoadStatus;
  canWrite: boolean;
  onReset: () => void;
  onRetry: () => void;
  onUpdate: (updates: Partial<GranularParams>) => void;
};

const formatSeconds = (seconds: number) => seconds < 1 ? `${Math.round(seconds * 1000)} ms` : `${seconds.toFixed(2)} s`;

const defaults = createDefaultGranularParams();

const Section: Component<{ title: string; class?: string; children: JSX.Element }> = (props) => (
  <section class={`flex flex-col gap-1 border border-border bg-muted/40 p-2 ${props.class ?? ""}`}>
    <h3 class="text-2xs font-medium uppercase text-muted-foreground">{props.title}</h3>
    <div class="flex items-end gap-1">{props.children}</div>
  </section>
);

const Granular: Component<GranularProps> = (props) => {
  const drop = async (event: DragEvent) => {
    if (!props.canWrite) return;
    const raw = event.dataTransfer?.getData(SAMPLE_DRAG_DATA_TYPE);
    const reference = raw ? parseSampleDragData(raw) : undefined;

    if (!reference) return;
    event.preventDefault();
    const sample = await resolveDefaultSampleReference(reference);

    if (!sample) return;

    const zone: SamplerZone = {
      id: crypto.randomUUID(), sample: toDeviceSample(sample), keyLow: 0, keyHigh: 127, velocityLow: 1, velocityHigh: 127,
      rootNote: 60, tuneCents: 0, gain: 1, pan: 0, roundRobinGroup: 0, roundRobinIndex: 0,
      playbackMode: "one-shot", startSec: 0, endSec: sample.source.durationSec, crossfadeSec: 0, chokeGroup: 0, envelopeMode: 'trigger',
    };

    props.onUpdate({ zone });
  };

  return (
    <EffectShell
      title="Granular"
      typeLabel="Instrument"
      voices
      onReset={props.onReset}
      disabled={!props.canWrite}
      class="w-176 min-w-176"
      titleActions={<DeviceToggleButton label="HQ" ariaLabel="Hi-Quality: band-limits grains that read faster than the source (a pitch up) so they do not alias" active={props.params.hiQuality} disabled={!props.canWrite} class="px-2" onClick={() => props.onUpdate({ hiQuality: !props.params.hiQuality })} />}
    >
      <div class="flex h-full flex-col gap-2 p-2 text-xs text-muted-foreground">
        <div class="flex flex-col gap-1 border border-border bg-muted p-2" onDragOver={(event) => { if (props.canWrite && event.dataTransfer?.types.includes(SAMPLE_DRAG_DATA_TYPE)) event.preventDefault(); }} onDrop={drop}>
          <div class="flex items-center gap-3">
            <span class="max-w-48 truncate text-foreground">{props.params.zone?.sample.name ?? props.params.zone?.sample.assetKey ?? "No sample"}</span>
            <button disabled={!props.params.zone || props.status?.state === "ready"} onClick={() => props.onRetry()}>{props.status?.state ?? "missing"}</button>
            <span>{Math.round((props.status?.totalBytes ?? 0) / 1048576)} / {Math.round((props.status?.maxBytes ?? props.params.maxDecodedBytes) / 1048576)} MB</span>
            <label class="ml-auto flex items-center gap-1">Seed <input class="w-24 border border-border bg-background px-1 text-foreground" type="number" min="1" max="2147483647" value={props.params.seed} onChange={(event) => { const seed = takeTypedNumber(event.currentTarget, props.params.seed);

              if (seed !== undefined) props.onUpdate({ seed }); }} /></label>
          </div>
          <div class="flex items-center">
            <span>Drop a sample to replace the granular source</span>
          </div>
          {props.status?.error && <p class="text-destructive" role="alert">{props.status.error}</p>}
        </div>
        <div class="flex gap-2">
          <Section title="Position" class="flex-1">
            <Knob class="w-12" label="Position" percent valueLabel={formatDevicePercent(props.params.position)} value={props.params.position} resetValue={defaults.position} min={0} max={1} step={0.001} size={28} disabled={!props.canWrite} onAutomationSelect={() => props.onAutomationParameterTouch?.("position")} onValueChange={(position) => props.onUpdate({ position })} />
            <Knob class="w-12" label="Spray" valueLabel={formatSeconds(props.params.spray)} value={props.params.spray} resetValue={defaults.spray} min={0} max={2} step={0.01} size={28} disabled={!props.canWrite} onAutomationSelect={() => props.onAutomationParameterTouch?.("spray")} onValueChange={(spray) => props.onUpdate({ spray })} />
            <Knob class="w-12" label="Scan speed" visibleLabel="Speed" valueLabel={`${props.params.scanSpeed.toFixed(2)} s/s`} value={props.params.scanSpeed} resetValue={defaults.scanSpeed} min={0} max={4} step={0.01} size={28} disabled={!props.canWrite} onAutomationSelect={() => props.onAutomationParameterTouch?.("scanSpeed")} onValueChange={(scanSpeed) => props.onUpdate({ scanSpeed })} />
            <Knob class="w-12" label="Scan distance" visibleLabel="Distance" percent valueLabel={formatDevicePercent(props.params.scanDistance)} value={props.params.scanDistance} resetValue={defaults.scanDistance} min={0} max={1} step={0.01} size={28} disabled={!props.canWrite} onAutomationSelect={() => props.onAutomationParameterTouch?.("scanDistance")} onValueChange={(scanDistance) => props.onUpdate({ scanDistance })} />
            <div class="flex flex-col gap-1 self-center">
              <DeviceToggleButton label="Scan" ariaLabel="Scan" active={props.params.scan} disabled={!props.canWrite} class="px-2" onClick={() => props.onUpdate({ scan: !props.params.scan })} />
              <DeviceToggleButton label="Loop" ariaLabel="Scan loop" active={props.params.scanLoop} disabled={!props.canWrite} class="px-2" onClick={() => props.onUpdate({ scanLoop: !props.params.scanLoop })} />
              <DeviceToggleButton label="Freeze" ariaLabel="Freeze" active={props.params.freeze} disabled={!props.canWrite} class="px-2" onClick={() => props.onUpdate({ freeze: !props.params.freeze })} />
            </div>
          </Section>
          <Section title="Grain" class="flex-1">
            <Knob class="w-12" label="Grain size" visibleLabel="Size" valueLabel={formatSeconds(props.params.grainSizeMs / 1000)} value={props.params.grainSizeMs} resetValue={defaults.grainSizeMs} min={5} max={1000} step={1} logarithmic size={28} disabled={!props.canWrite} onAutomationSelect={() => props.onAutomationParameterTouch?.("grainSize")} onValueChange={(grainSizeMs) => props.onUpdate({ grainSizeMs })} />
            <Knob class="w-12" label="Shape" percent valueLabel={formatDevicePercent(props.params['shape'])} value={props.params['shape']} resetValue={defaults['shape']} min={0} max={1} step={0.01} size={28} disabled={!props.canWrite} onAutomationSelect={() => props.onAutomationParameterTouch?.("shape")} onValueChange={(skew) => props.onUpdate({ 'shape': skew })} />
            <Knob class="w-12" label="Density" valueLabel={`${props.params.densityHz.toFixed(1)} Hz`} value={props.params.densityHz} resetValue={defaults.densityHz} min={0.25} max={200} step={0.25} logarithmic size={28} disabled={!props.canWrite} onAutomationSelect={() => props.onAutomationParameterTouch?.("density")} onValueChange={(densityHz) => props.onUpdate({ densityHz })} />
            <Knob class="w-12" label="Jitter" percent valueLabel={formatDevicePercent(props.params.jitter)} value={props.params.jitter} resetValue={defaults.jitter} min={0} max={1} step={0.01} size={28} disabled={!props.canWrite} onAutomationSelect={() => props.onAutomationParameterTouch?.("jitter")} onValueChange={(jitter) => props.onUpdate({ jitter })} />
            <Knob class="w-12" label="Reverse" percent valueLabel={formatDevicePercent(props.params.reverseProbability)} value={props.params.reverseProbability} resetValue={defaults.reverseProbability} min={0} max={1} step={0.01} size={28} disabled={!props.canWrite} onAutomationSelect={() => props.onAutomationParameterTouch?.("reverseProbability")} onValueChange={(reverseProbability) => props.onUpdate({ reverseProbability })} />
          </Section>
        </div>
        <div class="flex gap-2">
          <Section title="Pitch" class="flex-1">
            <Knob class="w-14" label="Transpose" valueLabel={`${props.params.pitchSemitones.toFixed(1)} st`} value={props.params.pitchSemitones} resetValue={defaults.pitchSemitones} min={-48} max={48} step={0.1} size={28} disabled={!props.canWrite} onAutomationSelect={() => props.onAutomationParameterTouch?.("pitch")} onValueChange={(pitchSemitones) => props.onUpdate({ pitchSemitones })} />
            <Knob class="w-12" label="Key" percent valueLabel={formatDevicePercent(props.params.keyFollow)} value={props.params.keyFollow} resetValue={defaults.keyFollow} min={0} max={1} step={0.01} size={28} disabled={!props.canWrite} onAutomationSelect={() => props.onAutomationParameterTouch?.("keyFollow")} onValueChange={(keyFollow) => props.onUpdate({ keyFollow })} />
            <Knob class="w-12" label="Spread" percent valueLabel={formatDevicePercent(props.params.stereoSpread)} value={props.params.stereoSpread} resetValue={defaults.stereoSpread} min={0} max={1} step={0.01} size={28} disabled={!props.canWrite} onAutomationSelect={() => props.onAutomationParameterTouch?.("stereoSpread")} onValueChange={(stereoSpread) => props.onUpdate({ stereoSpread })} />
          </Section>
          <Section title="Amp envelope" class="flex-1">
            <Knob class="w-12" label="Attack" visibleLabel="A" valueLabel={formatSeconds(props.params.ampEnvelope.attackSec)} value={props.params.ampEnvelope.attackSec} resetValue={defaults.ampEnvelope.attackSec} min={0} max={60} step={0.001} logarithmic zeroAwareLogarithmic size={28} disabled={!props.canWrite} onAutomationSelect={() => props.onAutomationParameterTouch?.("attack")} onValueChange={(attackSec) => props.onUpdate({ ampEnvelope: { ...props.params.ampEnvelope, attackSec } })} />
            <Knob class="w-12" label="Decay" visibleLabel="D" valueLabel={formatSeconds(props.params.ampEnvelope.decaySec)} value={props.params.ampEnvelope.decaySec} resetValue={defaults.ampEnvelope.decaySec} min={0} max={60} step={0.001} logarithmic zeroAwareLogarithmic size={28} disabled={!props.canWrite} onAutomationSelect={() => props.onAutomationParameterTouch?.("decay")} onValueChange={(decaySec) => props.onUpdate({ ampEnvelope: { ...props.params.ampEnvelope, decaySec } })} />
            <Knob class="w-12" label="Sustain" visibleLabel="S" percent valueLabel={formatDevicePercent(props.params.ampEnvelope.sustain)} value={props.params.ampEnvelope.sustain} resetValue={defaults.ampEnvelope.sustain} min={0} max={1} step={0.01} size={28} disabled={!props.canWrite} onAutomationSelect={() => props.onAutomationParameterTouch?.("sustain")} onValueChange={(sustain) => props.onUpdate({ ampEnvelope: { ...props.params.ampEnvelope, sustain } })} />
            <Knob class="w-12" label="Release" visibleLabel="R" valueLabel={formatSeconds(props.params.ampEnvelope.releaseSec)} value={props.params.ampEnvelope.releaseSec} resetValue={defaults.ampEnvelope.releaseSec} min={0} max={60} step={0.001} logarithmic zeroAwareLogarithmic size={28} disabled={!props.canWrite} onAutomationSelect={() => props.onAutomationParameterTouch?.("release")} onValueChange={(releaseSec) => props.onUpdate({ ampEnvelope: { ...props.params.ampEnvelope, releaseSec } })} />
          </Section>
          <Section title="Output">
            <Knob class="w-12" label="Velocity to volume" visibleLabel="Vel>Vol" percent valueLabel={formatDevicePercent(props.params.velocityToVolume)} value={props.params.velocityToVolume} resetValue={defaults.velocityToVolume} min={0} max={1} step={0.01} size={28} disabled={!props.canWrite} onAutomationSelect={() => props.onAutomationParameterTouch?.("velocityToVolume")} onValueChange={(velocityToVolume) => props.onUpdate({ velocityToVolume })} />
            <Knob class="w-14" label="Volume" valueLabel={formatDeviceDb(props.params.volumeDb, 1, true)} value={props.params.volumeDb} resetValue={defaults.volumeDb} min={-60} max={12} step={0.1} size={28} disabled={!props.canWrite} onAutomationSelect={() => props.onAutomationParameterTouch?.("volume")} onValueChange={(volumeDb) => props.onUpdate({ volumeDb })} />
          </Section>
        </div>
      </div>
    </EffectShell>
  );
};

export default Granular;
