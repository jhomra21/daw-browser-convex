import type { ExternalProcessor } from "@daw-browser/external-plugins";
import type { Track } from "@daw-browser/timeline-core/types";

// VST3 plug-ins are native code, so a browser session cannot run them. `disabled` are the tracks that use one (an enabled
// effect insert or an instrument); `silenced` adds every track whose output chain ends in a disabled track, which would
// otherwise reach the master dry through the group that lost its plug-in. A frozen track plays its freeze file, not its
// plug-ins, so it is never disabled.
export const browserVst3Tracks = (
  tracks: readonly Pick<Track, "id" | "outputTargetId" | "freeze">[],
  processors: readonly Pick<ExternalProcessor, "targetId" | "bypassed">[],
) => {
  const frozen = new Set(tracks.flatMap((track) => track.freeze ? [track.id] : []));
  const withVst3 = new Set(processors.flatMap((processor) => processor.bypassed || frozen.has(processor.targetId) ? [] : [processor.targetId]));
  const disabled = new Set(tracks.flatMap((track) => withVst3.has(track.id) ? [track.id] : []));
  const outputTargets = new Map(tracks.map((track) => [track.id, track.outputTargetId]));

  const reachesDisabled = (trackId: string | undefined, visited: Set<string>): boolean => {
    if (trackId === undefined || visited.has(trackId)) return false;

    if (disabled.has(trackId)) return true;
    visited.add(trackId);

    return reachesDisabled(outputTargets.get(trackId), visited);
  };

  const silenced = new Set(tracks.flatMap((track) => reachesDisabled(track.id, new Set()) ? [track.id] : []));

  return { disabled, silenced };
};
