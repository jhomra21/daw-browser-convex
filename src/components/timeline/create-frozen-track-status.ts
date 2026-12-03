import { createEffect, createMemo, createSignal, type Accessor } from "solid-js";
import { isLocalId } from "@daw-browser/shared";
import type { Track } from "@daw-browser/timeline-core/types";
import { convexApi, useConvexQuery } from "~/lib/convex";
import { freezeChanges, frozenTrackStatus, type FrozenTrackChanges, type FrozenTrackStatus } from "~/lib/freeze/frozen-track-status";
import { missingFrozenTrackIds } from "~/lib/freeze/frozen-audio-availability";
import { readLocalFrozenFingerprints } from "~/lib/freeze/read-local-frozen-tracks";
import { subscribeToLocalProjectChanges } from "~/lib/local-project-changes";

const sameMembers = (left: ReadonlySet<string>, right: ReadonlySet<string>) => left.size === right.size && [...left].every((id) => right.has(id));

const sameChanges = (left: ReadonlyMap<string, FrozenTrackChanges>, right: ReadonlyMap<string, FrozenTrackChanges>) => (
  left.size === right.size && [...left].every(([id, changes]) => right.get(id)?.stale === changes.stale && right.get(id)?.edited === changes.edited)
);

// What each frozen track's header says: the tempo it was frozen at, whether the project tempo is outside the range the stretch
// keeps its quality in, whether its freeze file can be read, and whether an input it baked or its clips changed since. A local
// project is read again when it changes; a cloud project's answer arrives through a subscription, so nothing polls.
export const createFrozenTrackStatus = (input: {
  projectId: Accessor<string>;
  tracks: Accessor<Track[]>;
  bpm: Accessor<number>;
}): Accessor<ReadonlyMap<string, FrozenTrackStatus>> => {
  const [missing, setMissing] = createSignal<ReadonlySet<string>>(new Set<string>());
  const [localChanges, setLocalChanges] = createSignal<ReadonlyMap<string, FrozenTrackChanges>>(new Map());
  let latestRead = 0;
  // The files to read change only when a freeze does, not on every track edit.
  const freezeFiles = createMemo(() => input.tracks().flatMap((track) => track.freeze?.segments.map((segment) => `${track.id}:${segment.assetKey}`) ?? []).join());

  createEffect(
    () => ({ projectId: input.projectId(), files: freezeFiles() }),
    ({ projectId, files }) => {
      if (!files || !isLocalId("project", projectId)) {
        setMissing(new Set<string>());
        setLocalChanges(new Map());

        return;
      }

      const reload = () => {
        const read = ++latestRead;
        const tracks = input.tracks();

        void Promise.all([missingFrozenTrackIds(projectId, tracks), readLocalFrozenFingerprints(projectId)]).then(([nextMissing, fingerprints]) => {
          if (read !== latestRead) return;
          const nextChanges = new Map(tracks.flatMap((track) => track.freeze ? [[track.id, freezeChanges(track.freeze, fingerprints.get(track.id))] as const] : []));

          setMissing((previous) => sameMembers(previous, nextMissing) ? previous : nextMissing);
          setLocalChanges((previous) => sameChanges(previous, nextChanges) ? previous : nextChanges);
        });
      };

      reload();

      return subscribeToLocalProjectChanges(projectId, reload);
    },
  );

  const cloudStatuses = useConvexQuery(
    convexApi.trackFreezes.statuses,
    () => freezeFiles() && !isLocalId("project", input.projectId()) ? { projectId: input.projectId() } : null,
    () => ["trackFreezes", "statuses", input.projectId()],
  );

  const changes = createMemo(() => isLocalId("project", input.projectId())
    ? localChanges()
    : new Map((cloudStatuses.data ?? []).map(({ trackId, stale, edited }) => [trackId, { stale, edited }] as const)));

  return createMemo(() => new Map(input.tracks().flatMap((track) => (
    track.freeze
      ? [[track.id, frozenTrackStatus(track.freeze, input.bpm(), { missing: missing().has(track.id), stale: changes().get(track.id)?.stale ?? false, edited: changes().get(track.id)?.edited ?? false })] as const]
      : []
  ))));
};
