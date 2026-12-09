import { createEffect, createSignal, createStore, type Accessor } from "solid-js";
import type { TrackStereoLevels } from "@daw-browser/audio-engine/audio-engine";

export const clampUnit = (value: number) => Math.max(0, Math.min(1, value));

// The track and master meter levels, and their clip lights: a clipped frame latches its row's light until the user resets it.
// Both forget tracks that are gone.
export const createTrackSidebarMeters = (sidebar: Accessor<{
  allTracks: readonly { id: string }[];
  subscribeTrackLevels: (listener: (levels: ReadonlyMap<string, TrackStereoLevels>) => void) => () => void;
  subscribeMasterLevels: (listener: (levels: TrackStereoLevels) => void) => () => void;
}>) => {
  const [meters, setMeters] = createStore<Record<string, TrackStereoLevels>>({});
  const [masterLevels, setMasterLevels] = createSignal<TrackStereoLevels>({ left: 0, right: 0 });
  const [clippedTracks, setClippedTracks] = createStore<Record<string, boolean>>({});
  const [masterClipped, setMasterClipped] = createSignal(false);

  createEffect(
    () => sidebar(),
    (model) => model.subscribeTrackLevels((levelsByTrackId) => {
      setClippedTracks((clipped) => {
        for (const [trackId, levels] of levelsByTrackId) {
          if (levels.clipped) clipped[trackId] = true;
        }
      });

      setMeters((current) => {
        for (const [trackId, levels] of levelsByTrackId) {
          const left = clampUnit(levels.left);
          const right = clampUnit(levels.right);
          const previous = current[trackId];

          if (previous?.left === left && previous.right === right) continue;
          current[trackId] = { left, right };
        }
      });
    }),
  );

  createEffect(
    () => sidebar(),
    (model) => model.subscribeMasterLevels((levels) => {
      if (levels.clipped) setMasterClipped(true);
      setMasterLevels({ left: clampUnit(levels.left), right: clampUnit(levels.right) });
    }),
  );

  createEffect(
    () => new Set<string>(sidebar().allTracks.map((track) => track.id)),
    (trackIds) => {
      setMeters((current) => {
        for (const trackId of Object.keys(current)) {
          if (!trackIds.has(trackId)) delete current[trackId];
        }
      });
      setClippedTracks((current) => {
        for (const trackId of Object.keys(current)) {
          if (!trackIds.has(trackId)) delete current[trackId];
        }
      });
    },
  );

  return {
    meters,
    masterLevels,
    clippedTracks,
    masterClipped,
    resetTrackClip: (trackId: string) => setClippedTracks((clipped) => { clipped[trackId] = false; }),
    resetMasterClip: () => setMasterClipped(false),
  };
};
