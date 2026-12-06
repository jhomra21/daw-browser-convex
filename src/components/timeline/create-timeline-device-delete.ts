import type { Accessor } from "solid-js";
import type { Track } from "@daw-browser/timeline-core/types";
import { readControlErrorV1 } from "@daw-browser/control";
import type { TrackEdit, useTimelineHistory } from "~/hooks/useTimelineHistory";
import type { convexApi, convexClient } from "~/lib/convex";
import { createProjectControlClient } from "~/lib/project-control-client";
import { buildDeviceDeleteHistoryEntry, removeDevice } from "~/lib/undo/device-delete-entry";
import type { DeviceRef } from "~/lib/undo/types";

// Deleting a device is a control action, so the project captures what undo restores, and the one history entry points at that recovery.
// Resolves false when the device is no longer in the project. A refusal, such as a frozen track, is reported here and rejects.
export default function createTimelineDeviceDelete(input: {
  projectId: Accessor<string | undefined>;
  userId: Accessor<string | undefined>;
  tracks: Accessor<Track[]>;
  convexClient: typeof convexClient;
  convexApi: typeof convexApi;
  pushHistory: ReturnType<typeof useTimelineHistory>["pushHistory"];
  trackEdit: TrackEdit;
  notify: (title: string, message: string) => void;
}) {
  const deleteDevice = async (targetId: Track["id"] | "master", device: DeviceRef) => {
    const projectId = input.projectId();

    if (!projectId) return false;

    try {
      const control = createProjectControlClient({ projectId, userId: input.userId(), convexClient: input.convexClient, convexApi: input.convexApi });
      const recoveryId = await removeDevice(control, projectId, { trackId: targetId === "master" ? undefined : targetId, device });

      if (!recoveryId) return false;
      input.pushHistory(buildDeviceDeleteHistoryEntry({ projectId, tracks: input.tracks(), targetId, device, recoveryId }));

      return true;
    } catch (error) {
      input.notify("Delete device", readControlErrorV1(error)?.message ?? (error instanceof Error ? error.message : "The device could not be deleted."));
      throw error;
    }
  };

  return (targetId: Track["id"] | "master", device: DeviceRef) => input.trackEdit(deleteDevice(targetId, device));
}
