import type { Component } from "solid-js";
import { createDefaultGranularParams, type GranularParams, type SamplerZone } from "@daw-browser/shared";
import EffectShell from "~/components/effects/EffectShell";
import Knob from "~/components/ui/knob";
import { formatDeviceDb, formatDevicePercent } from "~/lib/device-value-format";
import { parseSampleDragData, SAMPLE_DRAG_DATA_TYPE } from "~/lib/sample-drag-data";
import { takeTypedNumber } from "~/lib/when-number";
import type { GranularLoadStatus } from "~/lib/sampler-buffer-sync";

type GranularProps = {
  params: GranularParams;
  status?: GranularLoadStatus;
  canWrite: boolean;
  onReset: () => void;
  onRetry: () => void;
  onUpdate: (updates: Partial<GranularParams>) => void;
};

const formatSeconds = (seconds: number) => seconds < 1 ? `${Math.round(seconds * 1000)} ms` : `${seconds.toFixed(2)} s`;

const defaults = createDefaultGranularParams();

const Granular: Component<GranularProps> = (props) => {
  const drop = (event: DragEvent) => {
    if (!props.canWrite) return;
    const raw = event.dataTransfer?.getData(SAMPLE_DRAG_DATA_TYPE);
    const sample = raw ? parseSampleDragData(raw) : undefined;

    if (!sample) return;
    event.preventDefault();

    const zone: SamplerZone = {
      id: crypto.randomUUID(), sample, keyLow: 0, keyHigh: 127, velocityLow: 1, velocityHigh: 127,
      rootNote: 60, tuneCents: 0, gain: 1, pan: 0, roundRobinGroup: 0, roundRobinIndex: 0,
      playbackMode: "one-shot", startSec: 0, endSec: sample.source.durationSec, crossfadeSec: 0, chokeGroup: 0, envelopeMode: 'trigger',
    };

    props.onUpdate({ zone });
  };

  return (
    <EffectShell title="Granular" typeLabel="Instrument" onReset={props.onReset} disabled={!props.canWrite}  class="w-176 min-w-176">
      <div class="flex h-full flex-col gap-3 p-3 text-xs text-muted-foreground">
        <div class="flex items-center gap-3">
          <span class="max-w-48 truncate text-foreground">{props.params.zone?.sample.name ?? props.params.zone?.sample.assetKey ?? "No sample"}</span>
          <button disabled={!props.params.zone || props.status?.state === "ready"} onClick={() => props.onRetry()}>{props.status?.state ?? "missing"}</button>
          <span>{Math.round((props.status?.totalBytes ?? 0) / 1048576)} / {Math.round((props.status?.maxBytes ?? props.params.maxDecodedBytes) / 1048576)} MB</span>
        </div>
        {props.status?.error && <p class="text-destructive" role="alert">{props.status.error}</p>}
        <div class="border border-dashed border-border p-2" onDragOver={(event) => { if (props.canWrite && event.dataTransfer?.types.includes(SAMPLE_DRAG_DATA_TYPE)) event.preventDefault(); }} onDrop={drop}>
          Drop a sample to replace the granular source
        </div>
        <div class="grid grid-cols-4 gap-2">
          <label>Grain ms <input type="number" min="5" max="1000" value={props.params.grainSizeMs} onChange={(event) => { const grainSizeMs = takeTypedNumber(event.currentTarget, props.params.grainSizeMs);

 if (grainSizeMs !== undefined) props.onUpdate({ grainSizeMs }); }} /></label>
          <label>Density Hz <input type="number" min="0.25" max="200" step="0.25" value={props.params.densityHz} onChange={(event) => { const densityHz = takeTypedNumber(event.currentTarget, props.params.densityHz);

 if (densityHz !== undefined) props.onUpdate({ densityHz }); }} /></label>
          <label>Position <input type="number" min="0" max="1" step="0.01" value={props.params.position} onChange={(event) => { const position = takeTypedNumber(event.currentTarget, props.params.position);

 if (position !== undefined) props.onUpdate({ position }); }} /></label>
          <label>Spray s <input type="number" min="0" max="2" step="0.01" value={props.params.spray} onChange={(event) => { const spray = takeTypedNumber(event.currentTarget, props.params.spray);

 if (spray !== undefined) props.onUpdate({ spray }); }} /></label>
          <label>Pitch <input type="number" min="-48" max="48" step="0.1" value={props.params.pitchSemitones} onChange={(event) => { const pitchSemitones = takeTypedNumber(event.currentTarget, props.params.pitchSemitones);

 if (pitchSemitones !== undefined) props.onUpdate({ pitchSemitones }); }} /></label>
          <label>Reverse <input type="number" min="0" max="1" step="0.01" value={props.params.reverseProbability} onChange={(event) => { const reverseProbability = takeTypedNumber(event.currentTarget, props.params.reverseProbability);

 if (reverseProbability !== undefined) props.onUpdate({ reverseProbability }); }} /></label>
          <label>Spread <input type="number" min="0" max="1" step="0.01" value={props.params.stereoSpread} onChange={(event) => { const stereoSpread = takeTypedNumber(event.currentTarget, props.params.stereoSpread);

 if (stereoSpread !== undefined) props.onUpdate({ stereoSpread }); }} /></label>
          <label>Seed <input type="number" min="1" max="2147483647" value={props.params.seed} onChange={(event) => { const seed = takeTypedNumber(event.currentTarget, props.params.seed);

 if (seed !== undefined) props.onUpdate({ seed }); }} /></label>
          <label>Window <select value={props.params["windowShape"]} onChange={(event) => props.onUpdate({ ["windowShape"]: event.currentTarget.value === "tukey" ? "tukey" : event.currentTarget.value === "gaussian" ? "gaussian" : "hann" })}><option value="hann">Hann</option><option value="tukey">Tukey</option><option value="gaussian">Gaussian</option></select></label>
          <label class="flex items-center gap-1"><input type="checkbox" checked={props.params.freeze} onChange={(event) => props.onUpdate({ freeze: event.currentTarget.checked })} /> Freeze</label>
          <label class="flex items-center gap-1"><input type="checkbox" checked={props.params.scan} onChange={(event) => props.onUpdate({ scan: event.currentTarget.checked })} /> Scan</label>
          <label class="flex items-center gap-1"><input type="checkbox" checked={props.params.scanLoop} onChange={(event) => props.onUpdate({ scanLoop: event.currentTarget.checked })} /> Loop</label>
          <label class="flex items-center gap-1" title="Band-limits grains that read faster than the source (a pitch up) so they do not alias"><input type="checkbox" checked={props.params.hiQuality} onChange={(event) => props.onUpdate({ hiQuality: event.currentTarget.checked })} /> Hi-Quality</label>
        </div>
        <div class="flex items-end gap-2">
          <Knob class="w-14" label="Volume" valueLabel={formatDeviceDb(props.params.volumeDb, 1, true)} value={props.params.volumeDb} resetValue={defaults.volumeDb} min={-60} max={12} step={0.1} size={28} disabled={!props.canWrite} onValueChange={(volumeDb) => props.onUpdate({ volumeDb })} />
          <Knob class="w-12" label="Attack" visibleLabel="A" valueLabel={formatSeconds(props.params.ampEnvelope.attackSec)} value={props.params.ampEnvelope.attackSec} resetValue={defaults.ampEnvelope.attackSec} min={0} max={60} step={0.001} logarithmic zeroAwareLogarithmic size={28} disabled={!props.canWrite} onValueChange={(attackSec) => props.onUpdate({ ampEnvelope: { ...props.params.ampEnvelope, attackSec } })} />
          <Knob class="w-12" label="Decay" visibleLabel="D" valueLabel={formatSeconds(props.params.ampEnvelope.decaySec)} value={props.params.ampEnvelope.decaySec} resetValue={defaults.ampEnvelope.decaySec} min={0} max={60} step={0.001} logarithmic zeroAwareLogarithmic size={28} disabled={!props.canWrite} onValueChange={(decaySec) => props.onUpdate({ ampEnvelope: { ...props.params.ampEnvelope, decaySec } })} />
          <Knob class="w-12" label="Sustain" visibleLabel="S" valueLabel={formatDevicePercent(props.params.ampEnvelope.sustain)} value={props.params.ampEnvelope.sustain} resetValue={defaults.ampEnvelope.sustain} min={0} max={1} step={0.01} size={28} disabled={!props.canWrite} onValueChange={(sustain) => props.onUpdate({ ampEnvelope: { ...props.params.ampEnvelope, sustain } })} />
          <Knob class="w-12" label="Release" visibleLabel="R" valueLabel={formatSeconds(props.params.ampEnvelope.releaseSec)} value={props.params.ampEnvelope.releaseSec} resetValue={defaults.ampEnvelope.releaseSec} min={0} max={60} step={0.001} logarithmic zeroAwareLogarithmic size={28} disabled={!props.canWrite} onValueChange={(releaseSec) => props.onUpdate({ ampEnvelope: { ...props.params.ampEnvelope, releaseSec } })} />
          <Knob class="w-12" label="Key" valueLabel={formatDevicePercent(props.params.keyFollow)} value={props.params.keyFollow} resetValue={defaults.keyFollow} min={0} max={1} step={0.01} size={28} disabled={!props.canWrite} onValueChange={(keyFollow) => props.onUpdate({ keyFollow })} />
          <Knob class="w-12" label="Jitter" valueLabel={formatDevicePercent(props.params.jitter)} value={props.params.jitter} resetValue={defaults.jitter} min={0} max={1} step={0.01} size={28} disabled={!props.canWrite} onValueChange={(jitter) => props.onUpdate({ jitter })} />
          <Knob class="w-12" label="Scan speed" visibleLabel="Speed" valueLabel={`${props.params.scanSpeed.toFixed(2)} s/s`} value={props.params.scanSpeed} resetValue={defaults.scanSpeed} min={0} max={4} step={0.01} size={28} disabled={!props.canWrite} onValueChange={(scanSpeed) => props.onUpdate({ scanSpeed })} />
          <Knob class="w-12" label="Scan distance" visibleLabel="Dist" valueLabel={formatDevicePercent(props.params.scanDistance)} value={props.params.scanDistance} resetValue={defaults.scanDistance} min={0} max={1} step={0.01} size={28} disabled={!props.canWrite} onValueChange={(scanDistance) => props.onUpdate({ scanDistance })} />
          <Knob class="w-12" label="Velocity to volume" visibleLabel="Vel>Vol" valueLabel={formatDevicePercent(props.params.velocityToVolume)} value={props.params.velocityToVolume} resetValue={defaults.velocityToVolume} min={0} max={1} step={0.01} size={28} disabled={!props.canWrite} onValueChange={(velocityToVolume) => props.onUpdate({ velocityToVolume })} />
        </div>
      </div>
    </EffectShell>
  );
};

export default Granular;
