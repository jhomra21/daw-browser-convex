import type { Accessor } from "solid-js";
import type { ExternalProcessor } from "@daw-browser/external-plugins";
import type { Track } from "@daw-browser/timeline-core/types";
import { readControlErrorV1 } from "@daw-browser/control";
import type { TrackEdit, useTimelineHistory } from "~/hooks/useTimelineHistory";
import { deleteLocalExternalProcessor } from "~/lib/external-plugins";
import { buildDeviceInsertHistoryEntry } from "~/lib/undo/device-insert-entry";
import { buildExternalDeviceHistoryEntry, captureExternalDevice } from "~/lib/undo/external-device-entry";
import type { DeviceRef } from "~/lib/undo/types";

// The history steps for inserting a device and for deleting a VST3. Built-in devices are deleted through project control, so their step is made in
// create-timeline-device-delete.ts; a VST3 is stored beside the project, so its step carries the plug-in row and its saved state.
export function createTimelineDeviceHistory(input: {
  projectId: Accessor<string | undefined>;
  tracks: Accessor<Track[]>;
  pushHistory: ReturnType<typeof useTimelineHistory>["pushHistory"];
  trackEdit: TrackEdit;
  notify: (title: string, message: string) => void;
  // Saves the plug-in's live state into the project first, so the step restores what the user hears.
  captureState?: (instanceId: string) => Promise<void>;
}) {
  const inserted = (targetId: Track["id"] | "master", devices: DeviceRef[]) => {
    const projectId = input.projectId();

    if (!projectId || devices.length === 0) return;
    input.pushHistory(buildDeviceInsertHistoryEntry({ projectId, tracks: input.tracks(), targetId, devices }));
  };

  const externalInserted = (processor: ExternalProcessor) => {
    const projectId = input.projectId();
    const entry = projectId && buildExternalDeviceHistoryEntry({ projectId, tracks: input.tracks(), before: null, after: { processor } });

    if (entry) input.pushHistory(entry);
  };

  const removeExternal = async (instanceId: string) => {
    const projectId = input.projectId();

    if (!projectId) return;

    try {
      // A plug-in whose live state cannot be read is deleted with the state last saved.
      await input.captureState?.(instanceId).catch(() => undefined);
      const before = await captureExternalDevice(projectId, instanceId);

      if (!before) return;
      await deleteLocalExternalProcessor(projectId, instanceId);
      const entry = buildExternalDeviceHistoryEntry({ projectId, tracks: input.tracks(), before, after: null });

      if (entry) input.pushHistory(entry);
    } catch (error) {
      input.notify("Delete device", readControlErrorV1(error)?.message ?? (error instanceof Error ? error.message : "The device could not be deleted."));
      throw error;
    }
  };

  return { inserted, externalInserted, removeExternal: (instanceId: string) => input.trackEdit(removeExternal(instanceId)) };
}
