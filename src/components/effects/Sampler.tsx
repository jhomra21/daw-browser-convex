import { takeTypedNumber } from "~/lib/when-number";
import { createEffect, createSignal, For, Show, untrack, type Component } from "solid-js";
import { MAX_SAMPLED_INSTRUMENT_VOICES, normalizeSamplerInterpolation, type SamplerAutomationParameterId, type SamplerParams, type SamplerZone } from "@daw-browser/shared";
import type { SampledInstrumentBuffer } from "@daw-browser/audio-engine/sampled-instrument-region";
import EffectShell from "~/components/effects/EffectShell";
import SimplerView from "~/components/effects/SimplerView";
import { ChoiceMenu } from "~/components/ui/device-control";
import { parseSampleDragData, SAMPLE_DRAG_DATA_TYPE, toDeviceSample } from "~/lib/sample-drag-data";
import { resolveDefaultSampleReference } from "~/lib/default-sample-cache";
import type { SamplerLoadStatus } from "~/lib/sampler-buffer-sync";

type SamplerProps = {
  onAutomationParameterTouch?: (parameterId: SamplerAutomationParameterId) => void;
  params: SamplerParams;
  status?: SamplerLoadStatus;
  canWrite: boolean;
  buffers: () => ReadonlyMap<string, SampledInstrumentBuffer> | undefined;
  subscribeBuffers: (listener: () => void) => () => void;
  onAddZone: (zone: SamplerZone) => void;
  onRemoveZone: (zoneId: string) => void;
  onReset: () => void;
  onRetryZone: (zoneId: string) => void;
  onUpdate: (updates: Partial<SamplerParams>) => void;
  onUpdateZone: (zoneId: string, updates: Partial<SamplerZone>) => void;
  onUpdateMode: (playback: SamplerParams["playback"], zoneId: string, updates: Partial<SamplerZone>) => void;
};

const Sampler: Component<SamplerProps> = (props) => {
  // Simpler edits one sample. An empty sampler and a multisample open on the zone table, which keeps the instrument's
  // own controls in reach; the first sample dropped there opens Simpler.
  const [view, setView] = createSignal<"simpler" | "zones">(untrack(() => props.params.zones.length) === 1 ? "simpler" : "zones");
  const [selectedZoneId, setSelectedZoneId] = createSignal<string | undefined>(undefined);
  const selectedZone = () => props.params.zones.find((zone) => zone.id === selectedZoneId()) ?? props.params.zones[0];

  const [buffersVersion, setBuffersVersion] = createSignal(0);

  createEffect(
    () => props.subscribeBuffers,
    (subscribeBuffers) => subscribeBuffers(() => setBuffersVersion((version) => version + 1)),
  );

  const zoneBuffer = (zone: SamplerZone) => {
    buffersVersion();

    return props.buffers()?.get(zone.id);
  };

  const drop = async (event: DragEvent) => {
    if (!props.canWrite) return;
    const raw = event.dataTransfer?.getData(SAMPLE_DRAG_DATA_TYPE);
    const reference = raw ? parseSampleDragData(raw) : undefined;

    if (!reference) return;
    event.preventDefault();
    const sample = await resolveDefaultSampleReference(reference);

    if (!sample) return;

    if (props.params.zones.length === 0) setView("simpler");
    props.onAddZone({
      id: crypto.randomUUID(),
      sample: toDeviceSample(sample),
      keyLow: 0,
      keyHigh: 127,
      velocityLow: 1,
      velocityHigh: 127,
      rootNote: 60,
      tuneCents: 0,
      gain: 1,
      pan: 0,
      roundRobinGroup: 0,
      roundRobinIndex: 0,
      playbackMode: "one-shot",
      startSec: 0,
      endSec: sample.source.durationSec,
      crossfadeSec: 0,
      chokeGroup: 0,
      envelopeMode: 'trigger',
    });
  };

  const tabClass = (active: boolean) => ["border-b-2 px-2 py-1 text-2xs uppercase tracking-widest", active ? "border-cyan-400 text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"];

  return (
    <EffectShell title="Sampler" typeLabel="Instrument" onReset={props.onReset} disabled={!props.canWrite} class="w-240 min-w-240" titleActions={(
      <div class="flex items-center gap-3" role="tablist">
        <button type="button" role="tab" aria-selected={view() === "simpler" ? "true" : "false"} class={tabClass(view() === "simpler")} onClick={() => setView("simpler")}>Simpler</button>
        <button type="button" role="tab" aria-selected={view() === "zones" ? "true" : "false"} class={tabClass(view() === "zones")} onClick={() => setView("zones")}>Zones</button>
        <Show when={view() === "simpler" && props.params.zones.length > 1}>
          <div class="w-40">
            <ChoiceMenu label="Zone" choices={props.params.zones.map((zone) => ({ value: zone.id, label: zone.sample.name ?? zone.sample.assetKey }))} value={selectedZone()?.id ?? ""} disabled={false} onSelect={setSelectedZoneId} />
          </div>
        </Show>
        <Show when={props.status?.overBudgetPinned}>
          <span class="text-destructive">Over budget</span>
        </Show>
      </div>
    )}>
      <div class="flex h-full min-h-0 flex-col text-xs text-muted-foreground">
        <Show when={view() === "zones"}>
          <div class="flex min-h-0 flex-1 flex-col gap-2 p-3">
            <div class="flex items-center gap-3">
              <span>{props.params.zones.length} zones</span>
              <span>{Math.round((props.status?.totalBytes ?? 0) / 1048576)} / {Math.round((props.status?.maxBytes ?? props.params.maxDecodedBytes) / 1048576)} MB</span>
              <span class={{ "text-destructive": props.status?.overBudgetPinned }}> {props.status?.overBudgetPinned ? "Over budget" : ""}</span>
              <label>Voices <input class="w-14 bg-app-surface px-1 text-foreground" type="number" min="1" max={MAX_SAMPLED_INSTRUMENT_VOICES} value={props.params.polyphony} onChange={(event) => { const polyphony = takeTypedNumber(event.currentTarget, props.params.polyphony);

 if (polyphony !== undefined) props.onUpdate({ polyphony }); }} /></label>
              <label>Interpol <select aria-label="Interpolation" class="bg-app-surface text-foreground" disabled={!props.canWrite} value={props.params.interpolation} onChange={(event) => props.onUpdate({ interpolation: normalizeSamplerInterpolation(event.currentTarget.value) })}><option value="normal">Normal</option><option value="good">Good</option><option value="best">Best</option></select></label>
            </div>
            <div class="min-h-14 border border-dashed border-border p-2" onDragOver={(event) => { if (props.canWrite && event.dataTransfer?.types.includes(SAMPLE_DRAG_DATA_TYPE)) event.preventDefault(); }} onDrop={drop}>
              Drop samples to add zones
            </div>
            <div class="min-h-0 flex-1 overflow-auto">
              <div class="grid grid-cols-[1fr_repeat(5,4rem)_5rem_5rem_4rem_2rem] items-center gap-1 border-b border-border px-1 py-1 text-2xs uppercase tracking-wide text-muted-foreground">
                <span>Sample</span><span>Key Lo</span><span>Key Hi</span><span>Vel Lo</span><span>Vel Hi</span>
                <span>Root</span><span>Mode</span><span>Env</span><span>Status</span><span aria-hidden="true" />
              </div>
              <For each={props.params.zones}>
                {(zone) => (
                  <>
                    <div class="grid grid-cols-[1fr_repeat(5,4rem)_5rem_5rem_4rem_2rem] items-center gap-1 border-b border-border py-1">
                      <span class="truncate text-foreground">{zone.sample.name ?? zone.sample.assetKey}</span>
                      <input aria-label="Low key" type="number" min="0" max="127" value={zone.keyLow} onChange={(event) => { const keyLow = takeTypedNumber(event.currentTarget, zone.keyLow);

 if (keyLow !== undefined) props.onUpdateZone(zone.id, { keyLow }); }} />
                      <input aria-label="High key" type="number" min="0" max="127" value={zone.keyHigh} onChange={(event) => { const keyHigh = takeTypedNumber(event.currentTarget, zone.keyHigh);

 if (keyHigh !== undefined) props.onUpdateZone(zone.id, { keyHigh }); }} />
                      <input aria-label="Low velocity" type="number" min="1" max="127" value={zone.velocityLow} onChange={(event) => { const velocityLow = takeTypedNumber(event.currentTarget, zone.velocityLow);

 if (velocityLow !== undefined) props.onUpdateZone(zone.id, { velocityLow }); }} />
                      <input aria-label="High velocity" type="number" min="1" max="127" value={zone.velocityHigh} onChange={(event) => { const velocityHigh = takeTypedNumber(event.currentTarget, zone.velocityHigh);

 if (velocityHigh !== undefined) props.onUpdateZone(zone.id, { velocityHigh }); }} />
                      <input aria-label="Root note" type="number" min="0" max="127" value={zone.rootNote} onChange={(event) => { const rootNote = takeTypedNumber(event.currentTarget, zone.rootNote);

 if (rootNote !== undefined) props.onUpdateZone(zone.id, { rootNote }); }} />
                      <select value={zone.playbackMode} onChange={(event) => props.onUpdateZone(zone.id, { playbackMode: event.currentTarget.value === "forward-loop" ? "forward-loop" : event.currentTarget.value === "crossfade-loop" ? "crossfade-loop" : "one-shot" })}><option value="one-shot">One shot</option><option value="forward-loop">Loop</option><option value="crossfade-loop">Xfade</option></select>
                      <select aria-label="Envelope mode" disabled={zone.playbackMode !== "one-shot"} value={zone.envelopeMode} onChange={(event) => props.onUpdateZone(zone.id, { envelopeMode: event.currentTarget.value === "gate" ? "gate" : "trigger" })}><option value="trigger">Trigger</option><option value="gate">Gate</option></select>
                      <button
                        class={{ "text-destructive": props.status?.zones.get(zone.id) === "error" }}
                        title={props.status?.errors.get(zone.id)}
                        disabled={props.status?.zones.get(zone.id) !== "error" && props.status?.zones.get(zone.id) !== "missing"}
                        onClick={() => props.onRetryZone(zone.id)}
                      >
                        {props.status?.zones.get(zone.id) ?? "missing"}
                      </button>
                      <button aria-label="Remove zone" onClick={() => props.onRemoveZone(zone.id)}>×</button>
                    </div>
                    {props.status?.errors.get(zone.id) && <p class="py-1 text-destructive" role="alert">{props.status.errors.get(zone.id)}</p>}
                  </>
                )}
              </For>
            </div>
          </div>
        </Show>
        <Show when={view() === "simpler"}>
          <Show
            when={selectedZone()}
            fallback={<div class="m-3 flex min-h-14 items-center justify-center border border-dashed border-border p-2" onDragOver={(event) => { if (props.canWrite && event.dataTransfer?.types.includes(SAMPLE_DRAG_DATA_TYPE)) event.preventDefault(); }} onDrop={drop}>Drop a sample here</div>}
          >
            {(zone) => (
              <>
                <Show when={props.status?.errors.get(zone().id)}>
                  {(error) => <p class="px-3 pt-2 text-destructive" role="alert">{error()}</p>}
                </Show>
                <SimplerView
                  onAutomationParameterTouch={props.onAutomationParameterTouch}
                  params={props.params}
                  zone={zone()}
                  buffer={zoneBuffer(zone())}
                  canWrite={props.canWrite}
                  onUpdate={props.onUpdate}
                  onUpdateZone={(updates) => props.onUpdateZone(zone().id, updates)}
                  onUpdateMode={(playback, updates) => props.onUpdateMode(playback, zone().id, updates)}
                />
              </>
            )}
          </Show>
        </Show>
      </div>
    </EffectShell>
  );
};

export default Sampler;
