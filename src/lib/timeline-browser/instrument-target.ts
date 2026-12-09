import type { Track } from "@daw-browser/timeline-core/types";
import type { BrowserDragPayload, BrowserDropTarget } from "./browser-drag-types";

export const INSTRUMENT_NEEDS_MIDI_TRACK_MESSAGE = "Instruments need a MIDI track. Drop one on a MIDI track, or in empty space to create a new one.";

/** Where double-clicking an instrument in the browser puts it: the selected MIDI track, or a new MIDI track when the selection cannot hold an instrument. */
export const instrumentInsertTarget = (targetId: Track["id"] | "master", tracks: readonly Track[]): BrowserDropTarget => {
  if (targetId === "master") return { kind: "new-track" };
  const laneIndex = tracks.findIndex((track) => track.id === targetId);

  if (laneIndex < 0) return { kind: "none" };

  return tracks[laneIndex]?.kind === "instrument" ? { kind: "track", trackId: targetId, laneIndex } : { kind: "new-track" };
};

/** The message for an instrument dropped onto an audio track, which the drop refuses. */
export const instrumentDropRejection = (
  payload: BrowserDragPayload,
  target: BrowserDropTarget,
  tracks: readonly Track[],
): string | undefined => {
  if (payload.kind !== "midi-instrument" && payload.kind !== "instrument-preset") return undefined;

  if (target.kind !== "track") return undefined;

  return tracks.find((track) => track.id === target.trackId)?.kind === "instrument" ? undefined : INSTRUMENT_NEEDS_MIDI_TRACK_MESSAGE;
};
