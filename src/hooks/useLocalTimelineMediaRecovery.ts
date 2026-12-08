import { type Accessor, createEffect, createSignal, onCleanup } from "solid-js";
import type { AudioEngine } from "@daw-browser/audio-engine/audio-engine";
import type { ClipBufferWriter, EnsureClipBuffer } from "~/lib/clip-buffer-cache";
import { createLocalAsset, deleteLocalAsset } from "~/lib/local-assets";
import { isLocalId } from "@daw-browser/shared";
import { createLocalTimelineRepository } from "~/lib/timeline-repository/local-timeline-repository";
import { runWithConcurrency } from "~/lib/run-with-concurrency";
import type { Clip, Track } from "@daw-browser/timeline-core/types";
import { readAudioFileMetadata } from "~/lib/media/audio-file-metadata";
import { isAbortError } from "~/lib/dom-errors";
import type { TimelineSnapshot } from "~/lib/timeline-repository/types";
import { listLocalTrackFreezes } from "~/lib/freeze/local-track-freeze-store";
import { subscribeToLocalProjectChanges } from "~/lib/local-project-changes";

type ProjectionActions = {
  reconcileLocalSnapshot?: (snapshot: TimelineSnapshot) => void;
  adoptLocalSnapshot?: (snapshot: TimelineSnapshot) => void;
  replaceLocalSnapshot?: (snapshot: TimelineSnapshot) => void;
  insertLocalClip: (trackId: Track["id"], clip: Clip) => void;
  removeLocalClips: (clipIds: Iterable<string>) => void;
};

type SelectionActions = {
  selectedClip: Accessor<{ clipId: string } | null>;
  setSelectedClip: (clip: null) => void;
  setSelectedClipIds: (updater: (current: Set<string>) => Set<string>) => void;
  selectTrackTarget: (
    trackId: Track["id"],
    options: { clearClipSelection: boolean; clearPrimaryClip: boolean },
  ) => void;
};

type Input = {
  projectId: Accessor<string>;
  mountedProjectGeneration: Accessor<number>;
  remoteTimelineAvailable: Accessor<boolean>;
  localTimelineReloadVersion: Accessor<number>;
  userId: Accessor<string | undefined>;
  renderTracks: Accessor<Track[]>;
  audioEngine: AudioEngine;
  audioBufferCache: ClipBufferWriter;
  preloadClipBuffer: EnsureClipBuffer;
  getClipBuffer: (clipId: string) => AudioBuffer | undefined;
  removeClip: (input: { trackId: Track["id"]; clipId: string }) => Promise<boolean>;
  projection: ProjectionActions;
  selection: SelectionActions;
  notify?: (title: string, message: string) => void;
  onLocalSaveFailed?: (projectId: string, message: string) => void;
};

const MAX_CONCURRENT_HYDRATION_LOADS = 4;

const pickReplacementAudioFile = async (): Promise<File | null> => {
  const openFilePicker = window.showOpenFilePicker;

  if (openFilePicker) {
    try {
      const [handle] = await openFilePicker({
        multiple: false,
        types: [{ description: "Audio", accept: { "audio/*": [] } }],
      });

      return await handle.getFile();
    } catch (error) {
      if (isAbortError(error)) return null;
      throw error;
    }
  }

  return await new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "audio/*";
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.click();
  });
};

const errorMessage = (error: Error) => error.message;

export const useMissingMediaRecovery = (input: Input) => {
  const [localTimelineSnapshot, setLocalTimelineSnapshot] = createSignal<
    Awaited<ReturnType<ReturnType<typeof createLocalTimelineRepository>["loadSnapshot"]>> | null
  >(null);

  const [mountedLocalMediaReady, setMountedLocalMediaReady] = createSignal(false);

  let reloadTail = Promise.resolve();
  let reloadVersion = 0;
  let mounted = true;
  let hydrationScope = "";
  let hydrationController: AbortController | undefined;

  const hydrateSnapshotMedia = async (
    snapshot: Awaited<ReturnType<ReturnType<typeof createLocalTimelineRepository>["loadSnapshot"]>>,
    guard: {
      projectId: string;
      mountedProjectGeneration: number;
      signal?: AbortSignal;
    },
  ): Promise<boolean> => {
    const projectId = guard.projectId;
    const generation = guard.mountedProjectGeneration;
    const scope = `${projectId}\u0000${generation}`;

    if (scope !== hydrationScope) {
      hydrationController?.abort();
      hydrationController = new AbortController();
      hydrationScope = scope;
    }

    const isCurrent = () => (
      !hydrationController?.signal.aborted
      && !guard.signal?.aborted
      && input.projectId() === projectId
      && input.mountedProjectGeneration() === generation
    );

    if (!isLocalId("project", projectId) || !isCurrent()) return false;

    const pending = snapshot.clips
      .filter((clip) => !clip.midi && (clip.sourceAssetKey || clip.sampleUrl));

    const signal = guard.signal ?? hydrationController?.signal;
    await runWithConcurrency(pending, MAX_CONCURRENT_HYDRATION_LOADS, async (clip) => {
      try {
        await input.preloadClipBuffer(
          clip.id,
          clip.sampleUrl,
          signal,
          clip.sourceAssetKey,
          clip.sourceSampleRate,
        );
      } catch (error) {
        if (signal?.aborted) throw error;
      }
    });

    if (!isCurrent()) return false;

    return pending.every((clip) => input.getClipBuffer(clip.id) !== undefined);
  };

  onCleanup(() => {
    mounted = false;
    reloadVersion++;
    hydrationController?.abort();
  });

  const reloadLocalTimeline = async (guard?: {
    projectId?: string;
    mountedProjectGeneration?: number;
    signal?: AbortSignal;
    // Rows were rewritten beside the timeline (Flatten, its undo): the stored clips replace the ones still pending in this session.
    authoritative?: boolean;
    // The whole stored project was replaced (a restored backup): every pending change of this session is void.
    replaced?: boolean;
  }) => {
    const rid = guard?.projectId ?? input.projectId();
    const generation = guard?.mountedProjectGeneration ?? input.mountedProjectGeneration();

    const isWanted = () => (
      !guard?.signal?.aborted
      && input.projectId() === rid
      && input.mountedProjectGeneration() === generation
    );

    // A reload for a project or generation that is no longer mounted applies nothing, so it must not supersede the current one.
    if (!isWanted()) return;
    const version = ++reloadVersion;
    const isCurrent = () => mounted && version === reloadVersion && isWanted();

    const operation = reloadTail.catch(() => undefined).then(async () => {
      const isLocalProject = isLocalId("project", rid);

      if (!isCurrent()) return;

      if (!isLocalProject && input.remoteTimelineAvailable()) {
        setLocalTimelineSnapshot(null);

        return;
      }

      const snapshot = await createLocalTimelineRepository(rid).loadSnapshot();

      if (isCurrent()) {
        setMountedLocalMediaReady(false);

        if (guard?.replaced) input.projection.replaceLocalSnapshot?.(snapshot);
        else if (guard?.authoritative) input.projection.adoptLocalSnapshot?.(snapshot);
        else input.projection.reconcileLocalSnapshot?.(snapshot);
        setLocalTimelineSnapshot(snapshot.tracks.length > 0 || isLocalProject ? snapshot : null);
        await Promise.resolve();

        const mediaReady = await hydrateSnapshotMedia(snapshot, {
          projectId: rid,
          mountedProjectGeneration: generation,
          signal: guard?.signal,
        });

        if (isCurrent()) setMountedLocalMediaReady(mediaReady);
      }
    });

    reloadTail = operation.then(() => undefined, () => undefined);
    let awaited = reloadTail;
    await operation;

    // Superseded by newer reloads: wait for the newest, since it applies the snapshot this caller awaits.
    while (isWanted() && awaited !== reloadTail) {
      awaited = reloadTail;
      await awaited;
    }
  };

  // A bump of the reload version means the stored project was replaced beside the timeline.
  let appliedReloadVersion = 0;

  createEffect(
    () => {
      const rid = input.projectId();
      const generation = input.mountedProjectGeneration();
      const remoteReady = !isLocalId("project", rid) && input.remoteTimelineAvailable();

      return { rid, generation, remoteReady, reloadVersion: remoteReady ? 0 : input.localTimelineReloadVersion() };
    },
    ({ rid, generation, remoteReady, reloadVersion }) => {
      if (remoteReady) {
        setMountedLocalMediaReady(true);
        setLocalTimelineSnapshot(null);

        return;
      }

      setMountedLocalMediaReady(false);
      const replaced = reloadVersion !== appliedReloadVersion;
      appliedReloadVersion = reloadVersion;
      const operationController = new AbortController();
      void reloadLocalTimeline({
        projectId: rid,
        mountedProjectGeneration: generation,
        signal: operationController.signal,
        replaced,
      }).catch(() => {
        if (
          !operationController.signal.aborted
          && input.projectId() === rid
          && input.mountedProjectGeneration() === generation
        ) setLocalTimelineSnapshot(null);
      });

      return () => {
        operationController.abort();
      };
    },
  );

  // A freeze is written beside the timeline, not through it, so its record reaches the snapshot here without a media reload.
  createEffect(
    () => input.projectId(),
    (rid) => {
      if (!isLocalId("project", rid)) return;
      let latestRead = 0;

      return subscribeToLocalProjectChanges(rid, () => {
        const read = ++latestRead;

        void listLocalTrackFreezes(rid).then((freezes) => {
          if (read !== latestRead || !mounted) return;

          setLocalTimelineSnapshot((snapshot) => (
            snapshot && JSON.stringify(snapshot.freezes ?? []) !== JSON.stringify(freezes) ? { ...snapshot, freezes } : snapshot
          ));
        });
      });
    },
  );

  const removeMissingMediaClip = async (trackId: Track["id"], clipId: string) => {
    const projectId = input.projectId();
    const generation = input.mountedProjectGeneration();

    const isCurrent = () => (
      input.projectId() === projectId
      && input.mountedProjectGeneration() === generation
    );

    try {
      if (!await input.removeClip({ trackId, clipId })) return;

      if (!isCurrent()) return;
      input.projection.removeLocalClips([clipId]);

      if (input.selection.selectedClip()?.clipId === clipId) input.selection.setSelectedClip(null);
      input.selection.setSelectedClipIds((current) => {
        const next = new Set(current);
        next.delete(clipId);

        return next;
      });
      input.selection.selectTrackTarget(trackId, {
        clearClipSelection: false,
        clearPrimaryClip: false,
      });
    } catch (error) {
      if (!isCurrent()) return;
      const failure = error instanceof Error ? error : new Error("The media operation could not be completed.");
      input.notify?.("Media removal failed", errorMessage(failure));
    }
  };

  const replaceMissingMediaClip = async (trackId: Track["id"], clipId: string) => {
    const rid = input.projectId();

    if (!rid || !isLocalId("project", rid)) return;
    const generation = input.mountedProjectGeneration();
    const isCurrent = () => input.projectId() === rid && input.mountedProjectGeneration() === generation;
    let newAssetId: string | undefined;

    try {
      const track = input.renderTracks().find((entry) => entry.id === trackId);
      const clip = track?.clips.find((entry) => entry.id === clipId);

      if (!clip) return;
      const file = await pickReplacementAudioFile();

      if (!file) return;
      const source = await readAudioFileMetadata(file);
      const decoded = await input.audioEngine.decodeAudioData(await file.arrayBuffer());

      if (!isCurrent()) return;

      const asset = await createLocalAsset({
        projectId: rid,
        file,
        metadata: { ...source, sourceKind: "upload" },
      });

      newAssetId = asset.id;

      if (!isCurrent()) throw new DOMException("The media replacement was canceled.", "AbortError");
      const sourceKind: Clip["sourceKind"] = "upload";

      const updated = {
        ...clip,
        name: file.name || clip.name,
        buffer: decoded,
        mediaStatus: undefined,
        duration: decoded.duration,
        sourceAssetKey: asset.id,
        sourceKind,
        sourceDurationSec: source.durationSec,
        sourceSampleRate: source.sampleRate,
        sourceChannelCount: source.channelCount,
        sampleUrl: undefined,
      };

      const row = await createLocalTimelineRepository(rid).updateClip({
        clipId,
        name: updated.name,
        duration: updated.duration,
        sourceAssetId: asset.id,
        sourceAssetKey: asset.id,
        sourceKind,
        sourceDurationSec: source.durationSec,
        sourceSampleRate: source.sampleRate,
        sourceChannelCount: source.channelCount,
        sampleUrl: null,
      });

      if (!row) throw new Error("The clip could not be updated.");
      newAssetId = undefined;
      const activeTrack = input.renderTracks().find((entry) => entry.id === trackId);
      const activeClip = activeTrack?.clips.find((entry) => entry.id === clipId);

      if (!isCurrent() || !activeClip) return;
      input.audioBufferCache.storeBuffer(clipId, decoded);
      input.projection.removeLocalClips([clipId]);
      input.projection.insertLocalClip(trackId, updated);
    } catch (error) {
      if (newAssetId) {
        const snapshot = await createLocalTimelineRepository(rid).loadSnapshot().catch(() => null);

        const referenced = snapshot?.clips.some((entry) =>
          entry.id === clipId && (entry.sourceAssetId === newAssetId || entry.sourceAssetKey === newAssetId),
        );

        if (snapshot && !referenced) await deleteLocalAsset(rid, newAssetId).catch(() => null);
      }

      if (isAbortError(error)) return;

      if (!isCurrent()) return;
      const failure = error instanceof Error ? error : new Error("The media replacement could not be completed.");
      const message = errorMessage(failure);

      if (failure.name === "LocalAssetWriteError" || newAssetId) {
        input.onLocalSaveFailed?.(rid, message);
      } else {
        input.notify?.("Media replacement failed", message);
      }
    }
  };

  return {
    localTimelineSnapshot,
    mountedLocalMediaReady,
    ensureMountedLocalMedia: async (guard: {
      projectId: string;
      mountedProjectGeneration: number;
      signal: AbortSignal;
    }) => {
      if (
        mountedLocalMediaReady()
        && input.projectId() === guard.projectId
        && input.mountedProjectGeneration() === guard.mountedProjectGeneration
      ) return;
      await reloadLocalTimeline(guard);

      if (
        !mountedLocalMediaReady()
        && input.projectId() === guard.projectId
        && input.mountedProjectGeneration() === guard.mountedProjectGeneration
      ) throw new Error("Mounted local media is unavailable.");
    },
    reloadLocalTimeline,
    removeMissingMediaClip,
    replaceMissingMediaClip,
  };
};
