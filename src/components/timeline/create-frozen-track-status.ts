import { createEffect, createMemo, createSignal, type Accessor } from "solid-js";
import { isLocalId } from "@daw-browser/shared";
import type { Track } from "@daw-browser/timeline-core/types";
import { frozenTrackStatus, type FrozenTrackStatus } from "~/lib/freeze/frozen-track-status";
import { missingFrozenTrackIds } from "~/lib/freeze/frozen-audio-availability";
import { subscribeToLocalProjectChanges } from "~/lib/local-project-changes";

const sameMembers = (left: ReadonlySet<string>, right: ReadonlySet<string>) => left.size === right.size && [...left].every((id) => right.has(id));

// What each frozen track's header says: the tempo it was frozen at, whether the project tempo is outside the range the stretch
// keeps its quality in, and whether its freeze file can be read. The files are read again when the project changes.
export const createFrozenTrackStatus = (input: {
  projectId: Accessor<string>;
  tracks: Accessor<Track[]>;
  bpm: Accessor<number>;
}): Accessor<ReadonlyMap<string, FrozenTrackStatus>> => {
  const [missing, setMissing] = createSignal<ReadonlySet<string>>(new Set<string>());
  let latestRead = 0;
  // The files to read change only when a freeze does, not on every track edit.
  const freezeFiles = createMemo(() => input.tracks().flatMap((track) => track.freeze?.segments.map((segment) => `${track.id}:${segment.assetKey}`) ?? []).join());

  createEffect(
    () => ({ projectId: input.projectId(), files: freezeFiles() }),
    ({ projectId, files }) => {
      if (!files || !isLocalId("project", projectId)) {
        setMissing(new Set<string>());

        return;
      }

      const reload = () => {
        const read = ++latestRead;

        void missingFrozenTrackIds(projectId, input.tracks()).then((next) => {
          if (read === latestRead) setMissing((previous) => sameMembers(previous, next) ? previous : next);
        });
      };

      reload();

      return subscribeToLocalProjectChanges(projectId, reload);
    },
  );

  return createMemo(() => new Map(input.tracks().flatMap((track) => (
    track.freeze ? [[track.id, frozenTrackStatus(track.freeze, input.bpm(), missing().has(track.id))] as const] : []
  ))));
};
