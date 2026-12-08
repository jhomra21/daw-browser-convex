import type { Track } from '@daw-browser/timeline-core/types'
import { commitProjectAction } from '~/lib/project-control-commit'
import { removeDevice, resolveDeviceTrackId } from './device-delete-entry'
import type { Deps } from './exec'
import { getTrackHistoryRef } from './refs'
import type { DeviceInsertHistoryEntry, DeviceRef, HistoryEntry, ReplayOutcome } from './types'

// An insert is replayed with the same project control actions as a delete, the other way round: undo deletes the device, which captures a recovery
// of it with its params, automation and sidechain routes, and redo restores that recovery. A chain inserted in one drop is one section, so one undo takes it all out.
export const buildDeviceInsertHistoryEntry = (input: {
  projectId: string
  tracks: Track[]
  targetId: Track['id'] | 'master'
  devices: DeviceRef[]
}): HistoryEntry => {
  const trackRef = input.targetId === 'master' ? undefined : getTrackHistoryRef(input.tracks.find((track) => track.id === input.targetId))

  const entries = input.devices.map((device): DeviceInsertHistoryEntry => ({ type: 'device-insert', projectId: input.projectId, data: { trackRef, device } }))
  const [only] = entries

  return only && entries.length === 1 ? only : { type: 'section-edit', projectId: input.projectId, data: { entries } }
}

export const applyDeviceInsertEntry = async (entry: DeviceInsertHistoryEntry, deps: Deps, direction: 'undo' | 'redo'): Promise<ReplayOutcome | void> => {
  const control = deps.controlClient

  if (!control) throw new Error('Control client is unavailable for device insert history.')

  if (direction === 'redo') {
    const { recoveryId } = entry.data

    if (!recoveryId) throw new Error('Device insert history entry has nothing to restore.')
    await commitProjectAction(control, deps.projectId, () => ({ kind: 'recovery.restore', recovery: { id: recoveryId } }))

    return
  }

  const recoveryId = await removeDevice(control, deps.projectId, { trackId: resolveDeviceTrackId(deps, entry.data.trackRef), device: entry.data.device })

  // Someone removed the device first: nothing of this step is left to undo.
  if (!recoveryId) return { applied: false, skipped: ['device'] }
  entry.data.recoveryId = recoveryId
  deps.persistHistory?.()
}
