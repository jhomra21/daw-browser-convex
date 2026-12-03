import { createEffect, createMemo, createSignal, untrack, type Accessor } from "solid-js";
import { isLocalId } from "@daw-browser/shared";
import type { ExternalProcessor } from "@daw-browser/external-plugins";
import type { Track } from "@daw-browser/timeline-core/types";
import { browserVst3Tracks } from "~/lib/browser-vst3-tracks";
import { listLocalExternalProcessors } from "~/lib/external-plugins";
import { subscribeToLocalProjectChanges } from "~/lib/local-project-changes";

export type BrowserVst3Tracks = ReturnType<typeof browserVst3Tracks>;

const none: BrowserVst3Tracks = { disabled: new Set(), silenced: new Set() };

const sameMembers = (left: ReadonlySet<string>, right: ReadonlySet<string>) =>
  left.size === right.size && [...left].every((id) => right.has(id));

// The tracks a browser session leaves silent because of a VST3 plug-in, for the track headers. Desktop sessions get empty
// sets. The playback compile derives the same sets from its own processor read, so a compile never waits on this one.
export const createBrowserVst3DisabledTracks = (input: {
  projectId: Accessor<string>;
  tracks: Accessor<Track[]>;
  browserSession: boolean;
}): Accessor<BrowserVst3Tracks> => {
  if (!input.browserSession) return () => none;

  const [processors, setProcessors] = createSignal<ExternalProcessor[]>([]);
  let latestRead = 0;

  createEffect(
    () => input.projectId(),
    (projectId) => {
      if (!isLocalId("project", projectId)) {
        setProcessors([]);

        return;
      }

      const reload = () => {
        const read = ++latestRead;

        void listLocalExternalProcessors(projectId)
          .then((next) => { if (read === latestRead && untrack(input.projectId) === projectId) setProcessors(next); })
          .catch(() => { if (read === latestRead && untrack(input.projectId) === projectId) setProcessors([]); });
      };

      reload();

      return subscribeToLocalProjectChanges(projectId, reload);
    },
  );

  return createMemo(() => browserVst3Tracks(input.tracks(), processors()), {
    equals: (left, right) => sameMembers(left.disabled, right.disabled) && sameMembers(left.silenced, right.silenced),
  });
};
