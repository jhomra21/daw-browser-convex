import { createEffect, createSignal, onSettled, type Component } from "solid-js";
import { drawWaveformSignal } from "@daw-browser/waveforms/draw-waveform-signal";
import { loadWaveformSourceData } from "@daw-browser/waveforms/select-waveform-window";
import type { WaveformSourceData } from "@daw-browser/waveforms/types";
import { resolveWaveformPaintStyle } from "~/lib/waveform-style";
import { sampledInstrumentRegion, sampledInstrumentRegionIdentity } from "@daw-browser/audio-engine/sampled-instrument-region";
import type { DrumRackSampleAssignment } from "@daw-browser/shared";
import { useAppPreferences } from "~/context/app-preferences";
import { getDrumRackWaveformBufferIdentity, SAMPLE_WAVEFORM_BINS, sampleWaveformFramesPerInterval } from "~/lib/drum-rack-waveform";

const SampleWaveform: Component<{
  sample: DrumRackSampleAssignment;
  buffer: AudioBuffer | undefined;
  sourceStartSec: number;
  sourceEndSec: number;
  devicePixelRatio: number;
  // The canvas spans [0, durationSec] of the source and the buffer is drawn where it sits; omitted, the buffer fills the canvas.
  durationSec?: number;
  class?: string;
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
      span: props.durationSec === undefined ? undefined : { startSec: props.sourceStartSec, endSec: props.sourceEndSec, durationSec: props.durationSec },
    }),
    ({ size, dpr, themeTokens, nextData, span }) => {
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
        startPx: span ? span.startSec / span.durationSec * cssW : 0,
        endPx: span ? span.endSec / span.durationSec * cssW : cssW,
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
      class={props.class ?? "h-16 w-full opacity-80"}
      role="img"
      aria-label={`${props.sample.name} waveform`}
    />
  );
};

export default SampleWaveform;
