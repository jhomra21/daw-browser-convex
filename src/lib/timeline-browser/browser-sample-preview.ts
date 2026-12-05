import type { AudioEngine } from "@daw-browser/audio-engine/audio-engine";
import { fetchRemoteAudio } from "~/lib/remote-audio-blob-cache";
import { createSampleBufferLoader } from "~/lib/sample-buffer-loader";
import type { SampleDragReference } from "~/lib/sample-drag-data";

type PreviewBuffer = { readonly duration: number };

type PreviewNode = {
  readonly numberOfInputs: number;
  connect(destination: PreviewNode): void;
  disconnect(): void;
};

type PreviewSource = PreviewNode & {
  buffer: PreviewBuffer | null;
  start(): void;
  stop(): void;
  addEventListener(type: "ended", listener: () => void, options: { once: true }): void;
};

type PreviewGain = PreviewNode & { gain: { value: number } };

export type PreviewContext = {
  destination: PreviewNode;
  createBufferSource(): PreviewSource;
  createGain(): PreviewGain;
};

type BrowserSamplePreviewDependencies = {
  enabled: () => boolean;
  context: () => Promise<PreviewContext | undefined>;
  load: (sample: SampleDragReference) => Promise<PreviewBuffer | null>;
};

/**
 * Auditions one browser sample at a time, once and untouched by the transport: source → preview gain → context destination.
 * `force` previews while the Preview toggle is off (Live's Shift+Enter and Right arrow).
 */
export const createBrowserSamplePreview = (dependencies: BrowserSamplePreviewDependencies) => {
  let active: { id: string; release: () => void } | undefined;
  // Bumped by every stop, so a load that resolves after its selection was replaced or cancelled can tell.
  let generation = 0;

  const stop = () => {
    generation += 1;
    active?.release();
    active = undefined;
  };

  const select = async (id: string, sample: SampleDragReference, force = false) => {
    if (!force && !dependencies.enabled()) return;
    const stopsPlayingSample = active?.id === id;

    stop();

    if (stopsPlayingSample) return;
    const requested = generation;

    active = { id, release: () => {} };

    try {
      const context = await dependencies.context();
      const buffer = context ? await dependencies.load(sample) : null;

      if (requested !== generation) return;

      if (!context || !buffer) {
        active = undefined;

        return;
      }

      const source = context.createBufferSource();
      const gain = context.createGain();
      source.buffer = buffer;
      source.connect(gain);
      gain.connect(context.destination);

      const disconnect = () => {
        source.disconnect();
        gain.disconnect();
      };

      const playing = {
        id,
        release: () => {
          source.stop();
          disconnect();
        },
      };

      active = playing;

      source.addEventListener("ended", () => {
        if (active !== playing) return;
        active = undefined;
        disconnect();
      }, { once: true });
      source.start();
    } catch (error) {
      console.warn("Sample preview failed", error);

      if (requested === generation) active = undefined;
    }
  };

  return { select, stop };
};

export type PreviewEngine = Pick<AudioEngine, "ensureAudio" | "resume" | "getAudioContext" | "decodeAudioData">;

/** The preview wired to the app's audio engine and the same sample loader the clips use; decoded buffers are not retained. */
export const createEngineSamplePreview = (options: {
  audioEngine: PreviewEngine;
  projectId: () => string;
  enabled: () => boolean;
}) => {
  const loader = createSampleBufferLoader({ fetchImpl: fetchRemoteAudio, projectId: options.projectId, cacheDecodedBuffers: false });

  return createBrowserSamplePreview({
    enabled: options.enabled,
    context: async () => {
      options.audioEngine.ensureAudio();
      await options.audioEngine.resume();

      return options.audioEngine.getAudioContext() ?? undefined;
    },
    load: (sample) => loader.load(
      sample.url,
      (data, targetSampleRate) => options.audioEngine.decodeAudioData(data, targetSampleRate),
    ),
  });
};
