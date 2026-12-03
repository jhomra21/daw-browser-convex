import { maxVst3WorkerFrames } from "@daw-browser/plugin-host-protocol"
import type { Accessor } from "solid-js"
import type { ExternalSidechainRoute, Track } from "@daw-browser/timeline-core/types"
import { isLocalId } from "@daw-browser/shared"
import { browserVst3Tracks } from "~/lib/browser-vst3-tracks"
import { applyTrackFreezes } from "~/lib/freeze/apply-track-freezes"
import type { FrozenStretchPrewarm } from "~/lib/freeze/frozen-stretch-prewarm"
import { missingFrozenTrackIds, silenceTracks } from "~/lib/freeze/frozen-audio-availability"
import {
  awaitCompileInstruments,
  compileEffectsProjection,
} from "~/components/timeline/timeline-playback-wiring"
import type { EffectsPanelExportSnapshot } from "~/components/timeline/create-effects-panel-controller"
import type { createProcessorEditRegistry } from "~/components/timeline/create-processor-edit-registry"
import type { useTimelineData } from "~/hooks/useTimelineData"
import type { useTimelineMasterVolume } from "~/hooks/useTimelineMasterVolume"
import { overlayHeldInstruments } from "~/components/timeline/mapped-instrument-params"
import { compileNativeExternalAttachmentPlan } from "~/lib/desktop/native-external-attachment-plan"
import { resolveNativeLivePlaybackProcessors } from "~/lib/desktop/native-live-playback-processors"
import { type createLocalExternalProcessorCache, getLocalExternalProcessor, readLocalExternalProcessorState } from "~/lib/external-plugins"
import { createExportRenderStateSnapshot } from "~/lib/export/export-render-state"
import { withInstrumentOverride } from "~/lib/export/export-effect-rows"
import type { ExportAutomationPatch } from "~/lib/desired-playback-state"
import { compileLivePlaybackSnapshot, type LivePlaybackCompileContext, type LivePlaybackTransport } from "~/lib/live-playback-snapshot"

type PlaybackSnapshotCompilerInput = {
  projectId: Accessor<string>
  userId: Accessor<string>
  fullView: Pick<ReturnType<typeof useTimelineData>["fullView"], "data">
  renderTracks: Accessor<Track[]>
  bpm: Accessor<number>
  sidechainRoutes: Accessor<ExternalSidechainRoute[]>
  masterVolume: Pick<ReturnType<typeof useTimelineMasterVolume>, "volume">
  effectsExportSnapshot: Accessor<EffectsPanelExportSnapshot | undefined>
  processorEdits: Pick<ReturnType<typeof createProcessorEditRegistry>, "sequence">
  localExternalProcessors: Pick<ReturnType<typeof createLocalExternalProcessorCache>, "read">
  // A browser session cannot host a VST3, so the tracks that use one are left out of its snapshot.
  browserSession: boolean
  playbackRevision: () => number
  // A browser session starts without a frozen track whose stretch at the project tempo is still being prepared; it sounds once ready.
  frozenStretch?: Pick<FrozenStretchPrewarm, "pendingTrackIds">
  // Names the frozen tracks the session starts without; play again once their stretch is ready.
  onFrozenStretchPending?: (trackIds: ReadonlySet<string>) => void
  // The values controllers hold now, by automation target key: what an instrument is compiled at while its lane is overridden.
  heldValues: Accessor<ReadonlyMap<string, number>>
}

export const createPlaybackSnapshotCompiler = (input: PlaybackSnapshotCompilerInput) => {
  const {
    projectId,
    userId,
    fullView,
    renderTracks,
    bpm,
    sidechainRoutes,
    masterVolume,
    effectsExportSnapshot,
    processorEdits,
    localExternalProcessors,
    browserSession,
    playbackRevision,
    heldValues,
    frozenStretch,
    onFrozenStretchPending,
  } = input

  return async (
    transport: LivePlaybackTransport,
    context: LivePlaybackCompileContext | undefined,
    automationPatches: () => ExportAutomationPatch[],
  ) => {
    const effects = effectsExportSnapshot();
    const instrumentReadiness = await awaitCompileInstruments(effects, context);

    try {
      const effectsProjection = compileEffectsProjection(effects, instrumentReadiness);
      const processorStateSequence = processorEdits.sequence();
      const snapshotTracks = renderTracks();
      const snapshotBpm = bpm();

      const snapshotTimeSignature = {
        numerator: fullView.data?.project.timeSignatureNumerator ?? 4,
        denominator: fullView.data?.project.timeSignatureDenominator ?? 4,
      };

      const snapshotSidechains = effects?.snapshotSidechainRoutes() ?? sidechainRoutes();

      const projectedEffects = !instrumentReadiness && context?.instrumentOverride
        ? withInstrumentOverride(effectsProjection ?? { replaceAudioEffectTargets: [], upsertDeviceRows: [] }, context.instrumentOverride.targetId, context.instrumentOverride.instrument)
        : effectsProjection;

      const compiledProjectId = projectId();

      // The processor list does not depend on the render state, so its read (a cache hit unless the project changed) runs beside it.
      const persistedProcessors = isLocalId("project", compiledProjectId)
        ? localExternalProcessors.read(compiledProjectId)
        : undefined;

      const renderState = await createExportRenderStateSnapshot({
        projectId: projectId(),
        userId: userId(),
        masterVolume: masterVolume.volume(),
        externalPluginPolicy: "native-playback",
        cloudRows: fullView.data
          ? {
              effects: fullView.data.effects,
              automationEnvelopes: fullView.data.automationEnvelopes,
            }
          : undefined,
        effectsProjection: projectedEffects,
        automationPatches: automationPatches(),
      });

      context?.mark?.("compile-render-state-ready");

      const hydratedRenderState = instrumentReadiness?.hydrateInstrumentBuffers(renderState)
        ?? effects?.hydrateInstrumentBuffers?.(renderState) ?? renderState;

      // A frozen track plays its freeze file in place of its devices: everything below sees an audio track without them.
      const frozen = applyTrackFreezes({
        tracks: snapshotTracks,
        fx: hydratedRenderState.fx,
        automationEnvelopes: hydratedRenderState.automationEnvelopes,
        sidechainRoutes: snapshotSidechains,
        processors: persistedProcessors ? await persistedProcessors : [],
        freezes: snapshotTracks.flatMap((track) => track.freeze ? [track.freeze] : []),
        bpm: snapshotBpm,
      });

      const pending = browserSession ? frozenStretch?.pendingTrackIds(snapshotTracks, snapshotBpm) ?? new Set<string>() : new Set<string>();

      if (pending.size > 0) onFrozenStretchPending?.(pending);
      const unplayable = new Set([...await missingFrozenTrackIds(compiledProjectId, snapshotTracks), ...pending]);
      const playbackTracks = silenceTracks(frozen.tracks, unplayable);
      const { silenced } = browserVst3Tracks(playbackTracks, browserSession ? frozen.processors : []);

      const result = compileLivePlaybackSnapshot({
        revision: playbackRevision(),
        processorStateSequence,
        bpm: snapshotBpm,
        timeSignature: snapshotTimeSignature,
        transport,
        tracks: playbackTracks.filter((track) => !silenced.has(track.id)),
        renderState: { ...hydratedRenderState, fx: overlayHeldInstruments(frozen.fx, heldValues()), automationEnvelopes: frozen.automationEnvelopes },
        sidechainRoutes: frozen.sidechainRoutes.filter((route) => !silenced.has(route.sourceTrackId) && !silenced.has(route.targetTrackId)),
      });

      if (!result.supported || !persistedProcessors || browserSession) return result;

      const liveProcessors = frozen.processors
        .filter((processor) => !processor.bypassed && processor.health.state !== "degraded");

      const processors = await resolveNativeLivePlaybackProcessors({
        projectId: compiledProjectId,
        persisted: liveProcessors,
        seed: context?.externalProcessor,
        readPersisted: getLocalExternalProcessor,
      });

      context?.mark?.("compile-processors-ready");

      if (processors.length === 0) return result;

      const attachmentPlan = compileNativeExternalAttachmentPlan({
        target: "native",
        graph: result.snapshot.mixer.graph,
        processors,
        workerTransport: {
          slotCount: 2,
          maximumFrames: maxVst3WorkerFrames,
          maximumEventsPerBlock: 128,
        },
      });

      if (!attachmentPlan.supported) {
        return {
          supported: true as const,
          snapshot: {
            ...result.snapshot,
            requiresNativePlayback: true,
          },
        };
      }

      const nativeExternalAttachmentStates = await Promise.all(attachmentPlan.plan.attachments
        .filter((attachment) => !attachment.bypassed)
        .map(async (attachment) => {
          const processor = processors.find((candidate) => candidate.instanceId === attachment.instanceId)

          if (!processor?.manifest.supportsState) return undefined

          const state = processor
            ? await readLocalExternalProcessorState(compiledProjectId, processor)
            : undefined

          return state ? { instanceId: attachment.instanceId, ...state } : undefined
        }))

      const nativeExternalAttachmentStateRequirements = processors
        .filter((processor) => !processor.bypassed
          && processor.manifest.supportsState
          && (processor.state !== undefined || processor.launchReference?.state !== undefined))
        .map((processor) => processor.instanceId)

      return {
        supported: true as const,
        snapshot: {
          ...result.snapshot,
          nativeExternalAttachmentPlan: attachmentPlan.plan,
          nativeExternalAttachmentStates: nativeExternalAttachmentStates.filter((state): state is NonNullable<typeof state> => state !== undefined),
          nativeExternalAttachmentStateRequirements,
          requiresNativePlayback: true,
        },
      };
    } finally {
      instrumentReadiness?.release();
      context?.mark?.("compile-end");
    }
  }
}
