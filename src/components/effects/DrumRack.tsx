import { createEffect, createSignal, For, Show, type Component, untrack, onSettled } from "solid-js";
import { drawWaveformSignal } from "@daw-browser/waveforms/draw-waveform-signal";
import { loadWaveformSourceData } from "@daw-browser/waveforms/select-waveform-window";
import type { WaveformSourceData } from "@daw-browser/waveforms/types";
import { formatDeviceDb, formatDeviceFrequency, formatDeviceMilliseconds, formatDevicePercent } from "~/lib/device-value-format";
import { resolveWaveformPaintStyle } from "~/lib/waveform-style";
import {
  sampledInstrumentRegion,
  sampledInstrumentRegionIdentity,
} from "@daw-browser/audio-engine/sampled-instrument-region";
import {
  DRUM_RACK_ATTACK_MS_MAX,
  DRUM_RACK_DECAY_MS_MAX,
  DRUM_RACK_DECAY_MS_MIN,
  DRUM_RACK_DETUNE_CENTS_MAX,
  DRUM_RACK_FIRST_NOTE,
  DRUM_RACK_GAIN_DB_MAX,
  DRUM_RACK_GAIN_DB_MIN,
  DRUM_RACK_HOLD_MS_MAX,
  DRUM_RACK_MAX_WINDOW_START,
  DRUM_RACK_PAD_COUNT,
  DRUM_RACK_WINDOW_PADS,
  DRUM_RACK_WINDOW_ROW,
  getDrumRackPadNoteLabel,
  getDrumRackWindowPads,
  getDrumRackWindowStart,
  normalizeSamplerInterpolation,
  type DrumRackPadParams,
  type DrumRackParams,
  type DrumRackSampleAssignment,
} from "@daw-browser/shared";
import type { SampledInstrumentBuffer } from "@daw-browser/audio-engine/sampled-instrument-region";
import EffectShell from "~/components/effects/EffectShell";
import { DeviceToggleButton } from "~/components/ui/device-control";
import Knob from "~/components/ui/knob";
import { useAppPreferences } from "~/context/app-preferences";
import { parseSampleDragData, SAMPLE_DRAG_DATA_TYPE, type SampleDragData } from "~/lib/sample-drag-data";
import { useDevicePixelRatio } from "~/lib/device-pixel-ratio";
import type { NativeInstrumentPreparation } from "~/lib/desktop/native-instrument-budget-policy";
import {
  getDrumRackWaveformBufferIdentity,
  SAMPLE_WAVEFORM_BINS,
  sampleWaveformFramesPerInterval,
} from "~/lib/drum-rack-waveform";

type DrumRackProps = {
  params: DrumRackParams;
  targetId: string;
  projectId?: string;
  onPreviewNote: (trackId: string, pitch: number, velocity?: number, durSec?: number) => void;
  canWrite: boolean;
  onAssignSampleToPad: (padId: string, sample: DrumRackSampleAssignment) => void;
  onReset: () => void;
  onUpdatePad: (padId: string, updates: Partial<DrumRackPadParams>) => void;
  onUpdateInterpolation: (interpolation: DrumRackParams["interpolation"]) => void;
  onRetry: () => void;
  buffers?: () => ReadonlyMap<string, SampledInstrumentBuffer> | undefined;
  subscribeBuffers: (listener: () => void) => () => void;
  nativeStatus?: NativeInstrumentPreparation;
};

const sampleToAssignment = (sample: SampleDragData): DrumRackSampleAssignment => ({
  assetKey: sample.assetKey,
  url: sample.url,
  name: sample.name,
  sourceKind: sample.sourceKind,
  source: sample.source,
});

const formatSampleLength = (pad: DrumRackPadParams) => {
  const duration = pad.sample?.source.durationSec;

  if (!duration) return "Empty";

  return `${duration.toFixed(duration < 10 ? 2 : 1)}s`;
};

const padDisplayName = (pad: DrumRackPadParams) => pad.name ?? getDrumRackPadNoteLabel(pad.note);

const OVERVIEW_ROWS = DRUM_RACK_PAD_COUNT / DRUM_RACK_WINDOW_ROW;

const CHOKE_GROUPS = Array.from({ length: 16 }, (_, index) => index + 1);

const formatPan = (value: number) => {
  if (value === 0) return "C";

  return `${value < 0 ? "L" : "R"}${Math.round(Math.abs(value) * 100)}`;
};

const formatTranspose = (value: number) => `${value > 0 ? "+" : ""}${value} st`;

const formatSampleRate = (sampleRate: number) => formatDeviceFrequency(sampleRate, 0);

const sampleChannelLabel = (channelCount: number) => channelCount === 1 ? "Mono" : "Stereo";

const SampleWaveform: Component<{
  sample: DrumRackSampleAssignment;
  buffer: AudioBuffer | undefined;
  sourceStartSec: number;
  sourceEndSec: number;
  devicePixelRatio: number;
}> = (props) => {
  const appPreferences = useAppPreferences();
  let canvasRef: HTMLCanvasElement | undefined;
  const [data, setData] = createSignal<WaveformSourceData | null>(null);
  const [canvasSize, setCanvasSize] = createSignal({ width: SAMPLE_WAVEFORM_BINS, height: 56 });
  let waveformRequestKey: string | undefined;

  createEffect(
    () => {
      const sample = props.sample;
      const buffer = props.buffer;
      const region = sampledInstrumentRegion(sample.source, props.sourceStartSec, props.sourceEndSec);
      const regionAssetKey = sampledInstrumentRegionIdentity(sample, region);
      const bufferIdentity = getDrumRackWaveformBufferIdentity(buffer);

      return { buffer, regionAssetKey, bufferIdentity, nextRequestKey: `${regionAssetKey}\n${bufferIdentity}` };
    },
    ({ buffer, regionAssetKey, bufferIdentity, nextRequestKey }) => {
      if (waveformRequestKey === nextRequestKey) return;
      waveformRequestKey = nextRequestKey;
      let cancelled = false;
      setData(null);

      const cancel = () => {
        cancelled = true;
      };

      if (!buffer) return cancel;

      void loadWaveformSourceData({
        assetKey: regionAssetKey,
        sourceIdentity: {
          assetKey: regionAssetKey,
          identity: bufferIdentity,
          durationSec: buffer.duration,
          frameCount: buffer.length,
          sampleRate: buffer.sampleRate,
          channelCount: buffer.numberOfChannels,
        },
        buffer,
        sourceStartFrame: 0,
        sourceEndFrame: buffer.length,
        framesPerInterval: sampleWaveformFramesPerInterval(buffer.length),
      }).then((nextPeaks) => {
        if (!cancelled) setData(nextPeaks);
      }, () => {
        if (!cancelled) setData(null);
      });

      return cancel;
    },
  );

  onSettled(() => {
    const canvas = canvasRef;

    if (!canvas) return;

    const updateSize = () => {
      const width = Math.max(1, Math.floor(canvas.clientWidth || SAMPLE_WAVEFORM_BINS));
      const height = Math.max(1, Math.floor(canvas.clientHeight || 56));
      setCanvasSize((current) => current.width === width && current.height === height ? current : { width, height });
    };

    updateSize();
    const resizeObserver = new ResizeObserver(updateSize);
    resizeObserver.observe(canvas);

    return () => resizeObserver.disconnect();
  });

  createEffect(
    () => ({
      size: canvasSize(),
      dpr: props.devicePixelRatio,
      themeTokens: appPreferences.appearance.themeTokens(),
      nextData: data(),
    }),
    ({ size, dpr, themeTokens, nextData }) => {
      const canvas = canvasRef;

      if (!canvas) return;
      const { width: cssW, height: cssH } = size;
      const pxW = Math.floor(cssW * dpr);
      const pxH = Math.floor(cssH * dpr);

      if (canvas.width !== pxW || canvas.height !== pxH) {
        canvas.width = pxW;
        canvas.height = pxH;
      }

      const ctx = canvas.getContext("2d");

      if (!ctx) return;
      const contextScaleX = pxW / cssW;
      const contextScaleY = pxH / cssH;
      ctx.setTransform(contextScaleX, 0, 0, contextScaleY, 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.clearRect(0, 0, cssW, cssH);

      const gridColor = themeTokens["device-graph-grid"];
      const waveformColor = themeTokens["clip-audio"];

      if (!nextData) {
        ctx.strokeStyle = gridColor;

        for (let x = 0; x < cssW; x += 7) {
          ctx.beginPath();
          ctx.moveTo(x, cssH);
          ctx.lineTo(Math.min(cssW, x + 7), 0);
          ctx.stroke();
        }

        return;
      }

      drawWaveformSignal(ctx, {
        data: nextData,
        sourceStartFrame: nextData.firstFrame,
        sourceEndFrame: nextData.kind === 'samples'
          ? nextData.firstFrame + (nextData.channels[0]?.length ?? 0)
          : nextData.firstFrame + nextData.intervalCount * nextData.framesPerInterval,
        startPx: 0,
        endPx: cssW,
        topY: 0,
        contentH: cssH,
        channelCount: nextData.channels.length,
        style: resolveWaveformPaintStyle({
          color: waveformColor,
          backingScaleY: contextScaleY,
        }),
      });
    },
  );

  return (
    <canvas
    ref={(element) => {
      canvasRef = element
    }}
      class="h-16 w-full opacity-80"
      role="img"
      aria-label={`${props.sample.name} waveform`}
    />
  );
};

const DrumRack: Component<DrumRackProps> = (props) => {
  const devicePixelRatio = useDevicePixelRatio();
  const [selectedPadId, setSelectedPadId] = createSignal(untrack(() => props.params.selectedPadId ?? props.params.pads[0]?.id));
  // The grid shows 16 of the 128 pads from this note up (a multiple of 4); it follows the selected pad, and the Pad Overview moves it.
  const [windowStart, setWindowStart] = createSignal(untrack(() => getDrumRackWindowStart(props.params.pads.find((pad) => pad.id === selectedPadId())?.note ?? DRUM_RACK_FIRST_NOTE, DRUM_RACK_FIRST_NOTE)));
  const [buffersVersion, setBuffersVersion] = createSignal(0);

  createEffect(
    () => props.subscribeBuffers,
    (subscribeBuffers) => {
      const unsubscribe = subscribeBuffers(() => setBuffersVersion((version) => version + 1));

      return unsubscribe;
    },
  );

  createEffect(
    () => props.params.selectedPadId ?? props.params.pads[0]?.id,
    (padId) => {
      setSelectedPadId(padId);
      const note = props.params.pads.find((pad) => pad.id === padId)?.note;

      if (note !== undefined) setWindowStart((current) => getDrumRackWindowStart(note, current));
    },
  );

  // The Pad Overview lists all 128 pads, highest row on top. A press or a drag across it puts the window's lowest row on the row under the
  // pointer; the arrow keys move it one row.
  const overviewRows = Array.from({ length: OVERVIEW_ROWS }, (_, row) => OVERVIEW_ROWS - 1 - row);

  const moveWindowTo = (start: number) => setWindowStart(Math.max(0, Math.min(DRUM_RACK_MAX_WINDOW_START, start)));

  const moveWindowToPointer = (event: PointerEvent & { currentTarget: HTMLElement }) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    const fromTop = Math.floor(((event.clientY - bounds.top) / bounds.height) * OVERVIEW_ROWS);

    moveWindowTo((OVERVIEW_ROWS - 1 - Math.max(0, Math.min(OVERVIEW_ROWS - 1, fromTop))) * DRUM_RACK_WINDOW_ROW);
  };

  const rowInWindow = (row: number) => row * DRUM_RACK_WINDOW_ROW >= windowStart() && row * DRUM_RACK_WINDOW_ROW < windowStart() + DRUM_RACK_WINDOW_PADS;

  const handleOverviewKeyDown = (event: KeyboardEvent) => {
    const direction = event.key === "ArrowUp" ? 1 : event.key === "ArrowDown" ? -1 : 0;

    if (direction === 0) return;
    event.preventDefault();
    moveWindowTo(windowStart() + direction * DRUM_RACK_WINDOW_ROW);
  };

  const selectedPad = () => props.params.pads.find((pad) => pad.id === selectedPadId()) ?? props.params.pads[0];

  const readCachedPadBuffer = (pad: DrumRackPadParams) => {
    buffersVersion();

    if (!pad.sample) return undefined;

    return props.buffers?.()?.get(pad.id)?.buffer;
  };

  const previewPad = (pad: DrumRackPadParams) => {
    if (!pad.sample || pad.mute) return;

    if (!readCachedPadBuffer(pad)) return;

    props.onPreviewNote(props.targetId, pad.note, 1, 0.35);
  };

  const assignSample = (pad: DrumRackPadParams, sample: SampleDragData) => {
    const assignment = sampleToAssignment(sample);
    props.onAssignSampleToPad(pad.id, assignment);
  };

  const acceptsSampleDrop = (event: DragEvent) => {
    if (!props.canWrite) return false;

    return event.dataTransfer?.types.includes(SAMPLE_DRAG_DATA_TYPE) === true;
  };

  const handleSampleDragOver = (event: DragEvent) => {
    if (!acceptsSampleDrop(event)) return;
    event.preventDefault();

    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
  };

  const handleSampleDrop = (event: DragEvent, pad: DrumRackPadParams) => {
    if (!props.canWrite) return;
    const raw = event.dataTransfer?.getData(SAMPLE_DRAG_DATA_TYPE);

    if (!raw) return;
    const sample = parseSampleDragData(raw);

    if (!sample) return;
    event.preventDefault();
    setSelectedPadId(pad.id);
    void assignSample(pad, sample);
  };

  return (
    <EffectShell
      title="Drum Rack"
      typeLabel="Instrument"
      onReset={props.onReset}
      disabled={!props.canWrite}
      class="w-160 min-w-160"
    >
      <div class="flex h-full min-h-0 text-xs text-muted-foreground">
        <div class="flex w-80 flex-col border-r border-border p-3">
          <Show when={props.nativeStatus}>
            {(status) => (
              <div class="mb-2 text-2xs">
                <button
                  class={{ "text-destructive": status().state === 'error' }}
                  title={status().error}
                  disabled={status().state !== 'error'}
                  onClick={() => props.onRetry()}
                >
                  {status().state}
                </button>
              </div>
            )}
          </Show>
          <Show when={props.nativeStatus?.error}>
            {(error) => <p class="py-1 text-destructive" role="alert">{error()}</p>}
          </Show>
          <label class="mb-2 flex items-center gap-2 text-2xs">
            <span>Interpol</span>
            <select
              aria-label="Interpolation"
              class="border border-border bg-app-surface px-1 py-0.5 text-foreground disabled:cursor-not-allowed disabled:opacity-50"
              value={props.params.interpolation}
              disabled={!props.canWrite}
              onChange={(event) => props.onUpdateInterpolation(normalizeSamplerInterpolation(event.currentTarget.value))}
            >
              <option value="normal">Normal</option>
              <option value="good">Good</option>
              <option value="best">Best</option>
            </select>
          </label>
          <div class="flex items-center justify-between">
            <div class="text-2xs uppercase tracking-widest text-muted-foreground">Pads</div>
            <div class="text-2xs text-muted-foreground">
              {getDrumRackPadNoteLabel(windowStart())}-{getDrumRackPadNoteLabel(windowStart() + DRUM_RACK_WINDOW_PADS - 1)}
            </div>
          </div>

          <div class="mt-3 flex gap-2">
            <div class="grid min-w-0 flex-1 grid-cols-4 gap-1.5">
              <For each={getDrumRackWindowPads(props.params, windowStart())}>
                {(pad) => (
                  <button
                    class={["relative flex h-14 flex-col justify-between border p-1.5 text-left text-2xs transition-colors", {
                      "border-cyan-500/70 bg-cyan-950/30 text-cyan-100": pad.id === selectedPadId(),
                      "border-border bg-muted/80 text-muted-foreground hover:border-border": pad.id !== selectedPadId() && !!pad.sample,
                      "border-border/60 bg-app-surface/40 text-muted-foreground hover:border-border": pad.id !== selectedPadId() && !pad.sample,
                      "opacity-40": pad.mute,
                    }]}
                    onClick={() => setSelectedPadId(pad.id)}
                    onDblClick={() => previewPad(pad)}
                    onDragOver={handleSampleDragOver}
                    onDrop={(event) => handleSampleDrop(event, pad)}
                  >
                    <span
                      class={["truncate", {
                        "text-foreground": !!pad.sample,
                        "text-muted-foreground": !pad.sample,
                      }]}
                    >
                      {padDisplayName(pad)}
                    </span>
                    <div class="flex items-center justify-between">
                      <span class="text-muted-foreground">{getDrumRackPadNoteLabel(pad.note)}</span>
                      <Show when={pad.sample}>
                        <span class="h-1.5 w-1.5 rounded-full bg-cyan-400/60" />
                      </Show>
                    </div>
                  </button>
                )}
              </For>
            </div>
            <div
              class="flex w-10 shrink-0 cursor-pointer touch-none flex-col gap-px"
              role="slider"
              tabindex={0}
              aria-label="Pad Overview"
              aria-orientation="vertical"
              aria-valuemin={0}
              aria-valuemax={DRUM_RACK_MAX_WINDOW_START}
              aria-valuenow={windowStart()}
              aria-valuetext={`${getDrumRackPadNoteLabel(windowStart())} to ${getDrumRackPadNoteLabel(windowStart() + DRUM_RACK_WINDOW_PADS - 1)}`}
              onPointerDown={(event) => {
                event.currentTarget.setPointerCapture(event.pointerId);
                moveWindowToPointer(event);
              }}
              onPointerMove={(event) => {
                if (event.buttons === 1) moveWindowToPointer(event);
              }}
              onKeyDown={handleOverviewKeyDown}
            >
              <For each={overviewRows}>
                {(row) => (
                  <div
                    class={["flex gap-px", { "bg-cyan-500/40": rowInWindow(row) }]}
                    data-in-window={String(rowInWindow(row))}
                  >
                    <For each={props.params.pads.slice(row * DRUM_RACK_WINDOW_ROW, (row + 1) * DRUM_RACK_WINDOW_ROW)}>
                      {(pad) => (
                        <div
                          class={["h-1.5 flex-1", { "bg-cyan-400": !!pad.sample, "bg-muted": !pad.sample }]}
                          data-has-sample={String(!!pad.sample)}
                        />
                      )}
                    </For>
                  </div>
                )}
              </For>
            </div>
          </div>
        </div>

        <Show when={selectedPad()}>
          {(pad) => (
            <div class="flex min-w-0 flex-1 flex-col p-3">
              <div class="flex items-start justify-between gap-3">
                <div class="min-w-0">
                  <div class="truncate font-medium text-foreground">{padDisplayName(pad())}</div>
                  <div class="mt-1 text-2xs uppercase tracking-widest text-muted-foreground">
                    {getDrumRackPadNoteLabel(pad().note)} · {formatSampleLength(pad())}
                  </div>
                </div>
                <button
                  class="flex h-6 w-6 shrink-0 items-center justify-center border border-border bg-app-surface text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
                  disabled={!pad().sample || pad().mute || !readCachedPadBuffer(pad())}
                  onClick={() => previewPad(pad())}
                  aria-label={`Preview ${padDisplayName(pad())}`}
                  title="Preview"
                >
                  <Show
                    when={true}
                  >
                    <span class="ml-px h-0 w-0 border-y-4 border-l-8 border-y-transparent border-l-current" />
                  </Show>
                </button>
              </div>

              <div class="mt-3 flex min-h-0 flex-1 flex-col justify-between">
                <Show
                  when={pad().sample}
                  fallback={
                    <div
                      class="flex h-16 items-center justify-center border border-dashed border-border/50 bg-app-surface/30 text-2xs text-muted-foreground"
                      onDragOver={handleSampleDragOver}
                      onDrop={(event) => handleSampleDrop(event, pad())}
                    >
                      Drop sample here
                    </div>
                  }
                >
                  {(sample) => (
                    <div
                      class="bg-background/80 px-2 py-2"
                      onDragOver={handleSampleDragOver}
                      onDrop={(event) => handleSampleDrop(event, pad())}
                    >
                      <SampleWaveform
                        sample={sample()}
                        buffer={readCachedPadBuffer(pad())}
                        sourceStartSec={pad().startSec}
                        sourceEndSec={pad().endSec ?? sample().source.durationSec}
                        devicePixelRatio={devicePixelRatio()}
                      />
                      <div class="mt-1 flex items-center gap-2 text-2xs leading-none text-muted-foreground">
                        <span>{formatSampleLength(pad())}</span>
                        <span>{formatSampleRate(sample().source.sampleRate)}</span>
                        <span>{sampleChannelLabel(sample().source.channelCount)}</span>
                      </div>
                    </div>
                  )}
                </Show>

                <div class="grid grid-cols-4 items-start gap-1 px-1 pt-3">
                  <Knob
                    label="Gain"
                    valueLabel={formatDeviceDb(pad().gainDb, 1, true)}
                    value={pad().gainDb}
                    resetValue={0}
                    min={DRUM_RACK_GAIN_DB_MIN}
                    max={DRUM_RACK_GAIN_DB_MAX}
                    step={0.1}
                    size={28}
                    disabled={!props.canWrite}
                    onValueChange={(gainDb) => props.onUpdatePad(pad().id, { gainDb })}
                  />
                  <Knob
                    label="Pan"
                    valueLabel={formatPan(pad().pan)}
                    value={pad().pan}
                    resetValue={0}
                    min={-1}
                    max={1}
                    step={0.01}
                    bipolar
                    size={28}
                    disabled={!props.canWrite}
                    onValueChange={(pan) => props.onUpdatePad(pad().id, { pan })}
                  />
                  <Knob
                    label="Tune"
                    valueLabel={formatTranspose(pad().transpose)}
                    value={pad().transpose}
                    resetValue={0}
                    min={-48}
                    max={48}
                    step={1}
                    bipolar
                    size={28}
                    disabled={!props.canWrite}
                    onValueChange={(transpose) => props.onUpdatePad(pad().id, { transpose })}
                  />
                  <Knob
                    label="Detune"
                    valueLabel={`${pad().detuneCents > 0 ? "+" : ""}${Math.round(pad().detuneCents)} ct`}
                    value={pad().detuneCents}
                    resetValue={0}
                    min={-DRUM_RACK_DETUNE_CENTS_MAX}
                    max={DRUM_RACK_DETUNE_CENTS_MAX}
                    step={1}
                    bipolar
                    size={28}
                    disabled={!props.canWrite}
                    onValueChange={(detuneCents) => props.onUpdatePad(pad().id, { detuneCents })}
                  />
                  <Knob
                    label="Attack"
                    valueLabel={formatDeviceMilliseconds(pad().attackMs, 0)}
                    value={pad().attackMs}
                    resetValue={0}
                    min={0}
                    max={DRUM_RACK_ATTACK_MS_MAX}
                    step={1}
                    size={28}
                    disabled={!props.canWrite}
                    onValueChange={(attackMs) => props.onUpdatePad(pad().id, { attackMs })}
                  />
                  <Knob
                    label="Hold"
                    valueLabel={pad().holdMs === undefined ? "∞" : formatDeviceMilliseconds(pad().holdMs ?? 0, 0)}
                    value={pad().holdMs ?? DRUM_RACK_HOLD_MS_MAX}
                    resetValue={DRUM_RACK_HOLD_MS_MAX}
                    min={0}
                    max={DRUM_RACK_HOLD_MS_MAX}
                    step={1}
                    size={28}
                    disabled={!props.canWrite}
                    onValueChange={(holdMs) => props.onUpdatePad(pad().id, { holdMs: holdMs >= DRUM_RACK_HOLD_MS_MAX ? undefined : holdMs })}
                  />
                  <Knob
                    label="Decay"
                    valueLabel={formatDeviceMilliseconds(pad().decayMs, 0)}
                    value={pad().decayMs}
                    resetValue={300}
                    min={DRUM_RACK_DECAY_MS_MIN}
                    max={DRUM_RACK_DECAY_MS_MAX}
                    step={1}
                    size={28}
                    disabled={!props.canWrite}
                    onValueChange={(decayMs) => props.onUpdatePad(pad().id, { decayMs })}
                  />
                  <Knob
                    label="Vel>Vol"
                    valueLabel={formatDevicePercent(pad().velocityToVolume)}
                    value={pad().velocityToVolume}
                    resetValue={1}
                    min={0}
                    max={1}
                    step={0.01}
                    size={28}
                    disabled={!props.canWrite}
                    onValueChange={(velocityToVolume) => props.onUpdatePad(pad().id, { velocityToVolume })}
                  />
                  <div class="flex flex-col items-center gap-1">
                    <div class="text-xs font-medium leading-none text-muted-foreground">Solo</div>
                    <DeviceToggleButton
                      label={pad().solo ? "On" : "Off"}
                      ariaLabel={`Solo ${padDisplayName(pad())}: ${pad().solo ? "on" : "off"}`}
                      active={pad().solo}
                      disabled={!props.canWrite}
                      class="w-10"
                      onClick={() => props.onUpdatePad(pad().id, { solo: !pad().solo })}
                    />
                  </div>
                  <div class="flex flex-col items-center gap-1">
                    <div class="text-xs font-medium leading-none text-muted-foreground">Reverse</div>
                    <DeviceToggleButton
                      label={pad().reverse ? "On" : "Off"}
                      ariaLabel={`Reverse ${padDisplayName(pad())}: ${pad().reverse ? "on" : "off"}`}
                      active={pad().reverse}
                      disabled={!props.canWrite}
                      class="w-10"
                      onClick={() => props.onUpdatePad(pad().id, { reverse: !pad().reverse })}
                    />
                  </div>
                  <div class="flex flex-col items-center gap-1">
                    <div class="text-xs font-medium leading-none text-muted-foreground">Mute</div>
                    <DeviceToggleButton
                      label={pad().mute ? "On" : "Off"}
                      ariaLabel={`Mute ${padDisplayName(pad())}: ${pad().mute ? "on" : "off"}`}
                      active={pad().mute}
                      disabled={!props.canWrite}
                      class="w-10"
                      onClick={() => props.onUpdatePad(pad().id, { mute: !pad().mute })}
                    />
                  </div>
                  <div class="flex flex-col items-center gap-1">
                    <div class="text-xs font-medium leading-none text-muted-foreground">Mode</div>
                    <DeviceToggleButton
                      label={pad().envelopeMode === "gate" ? "Gate" : "Trig"}
                      ariaLabel={`Mode of ${padDisplayName(pad())}: ${pad().envelopeMode === "gate" ? "gate" : "trigger"}`}
                      active={pad().envelopeMode === "gate"}
                      disabled={!props.canWrite}
                      class="w-10"
                      onClick={() => props.onUpdatePad(pad().id, { envelopeMode: pad().envelopeMode === "gate" ? "trigger" : "gate" })}
                    />
                  </div>
                </div>

                <label class="mt-3 flex items-center gap-2 text-2xs">
                  <span class="text-muted-foreground">Choke</span>
                  <select
                    class="border border-border bg-app-surface px-1 py-0.5 text-foreground disabled:cursor-not-allowed disabled:opacity-50"
                    value={pad().chokeGroup}
                    disabled={!props.canWrite}
                    onChange={(event) => props.onUpdatePad(pad().id, { chokeGroup: Number(event.currentTarget.value) })}
                  >
                    <option value={0}>Off</option>
                    <For each={CHOKE_GROUPS}>
                      {(group) => <option value={group}>{group}</option>}
                    </For>
                  </select>
                </label>
              </div>
            </div>
          )}
        </Show>
      </div>
    </EffectShell>
  );
};

export default DrumRack;
