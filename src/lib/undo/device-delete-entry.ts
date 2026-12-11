import type { ControlActionV1, ControlPreviewRequestV1, ProjectSnapshotV2 } from '@daw-browser/control'
import type { Track } from '@daw-browser/timeline-core/types'
import { isProjectControlRevisionConflict, type ProjectControlClient } from '~/lib/project-control-client'
import { commitProjectAction } from '~/lib/project-control-commit'
import type { Deps } from './exec'
import { buildHistoryRefIndex, getTrackHistoryRef, resolveTrackId } from './refs'
import type { DeviceDeleteHistoryEntry, DeviceRef } from './types'

// A delete is the control action that removes the device, so the project captures a recovery of the device with its position in the chain,
// its params, its automation and the sidechain routes that name it. Undo restores that recovery; there is no second restore path to keep in step.
const maxConflictAttempts = 5

const deleteAction = (snapshot: ProjectSnapshotV2, input: { trackId?: Track['id']; device: DeviceRef }): ControlActionV1 | undefined => {
  const { trackId, device } = input

  if (device.kind === 'instrument') {
    if (trackId === undefined) return undefined
    const present = snapshot.processors.some((entry) => 'trackId' in entry.target && entry.target.trackId === trackId && entry.processor.kind === 'instrument')

    return present ? { kind: 'instrument.remove', target: { kind: 'track', track: { source: 'persisted', id: trackId } } } : undefined
  }

  const effect = snapshot.processors.find((entry) => (
    entry.instanceId === device.instanceId
    && (trackId === undefined ? 'master' in entry.target : 'trackId' in entry.target && entry.target.trackId === trackId)
  ))

  if (!effect) return undefined

  return {
    kind: 'effect.remove',
    target: trackId === undefined ? { kind: 'master' } : { kind: 'track', track: { source: 'persisted', id: trackId } },
    effectKind: device.effectKind,
    effect: { source: 'persisted', id: effect.id },
  }
}

// Deletes the device through project control and resolves with the recovery it captured, or undefined when the device is not in the project.
// A refusal (a frozen track, a viewer) rejects with the control error. Each revision conflict rebuilds the action from a fresh snapshot, so a
// delete that lost to another edit finds its device gone or deletes it at the new revision. Another writer that keeps winning ends the delete with the conflict.
export const removeDevice = async (control: ProjectControlClient, projectId: string, input: { trackId?: Track['id']; device: DeviceRef }) => {
  for (let attempt = 1; ; attempt++) {
    const snapshot = await control.snapshotV2()
    const action = deleteAction(snapshot, input)

    if (!action) return undefined
    const request: ControlPreviewRequestV1 = { version: 'v1', projectId, expectedRevision: snapshot.project.revision, actions: [action] }

    try {
      const preview = await control.previewV1(request)

      if (!preview.applied) return undefined
      const approval = preview.approval?.required ? await control.requestApprovalV1(request) : undefined
      const commit = await control.commitV1({ ...request, idempotencyKey: crypto.randomUUID(), ...(approval && { approvalToken: approval.approvalToken }) })
      const recovery = commit.recoveries.find((entry) => entry.actionIndex === 0 && entry.kind === action.kind)

      if (!recovery) throw new Error('Device deletion did not return a recovery descriptor.')

      return recovery.id
    } catch (error) {
      if (attempt >= maxConflictAttempts || !isProjectControlRevisionConflict(error)) throw error
    }
  }
}

export const buildDeviceDeleteHistoryEntry = (input: {
  projectId: string
  tracks: Track[]
  targetId: Track['id'] | 'master'
  device: DeviceRef
  recoveryId: string
}): DeviceDeleteHistoryEntry => ({
  type: 'device-delete',
  projectId: input.projectId,
  data: {
    trackRef: input.targetId === 'master' ? undefined : getTrackHistoryRef(input.tracks.find((track) => track.id === input.targetId)),
    device: input.device,
    recoveryId: input.recoveryId,
  },
})

// The track a device entry names now: undefined for the master chain, and a throw when the entry names a track that is gone.
export const resolveDeviceTrackId = (deps: Deps, trackRef: DeviceDeleteHistoryEntry['data']['trackRef']) => {
  if (trackRef === undefined) return undefined
  const trackId = resolveTrackId(buildHistoryRefIndex(deps.getHistoryEntries(), deps.getTracks()), trackRef)

  if (trackId === undefined) throw new Error('Track not found for device history entry')

  return trackId
}

export const applyDeviceDeleteEntry = async (entry: DeviceDeleteHistoryEntry, deps: Deps, direction: 'undo' | 'redo') => {
  const control = deps.controlClient

  if (!control) throw new Error('Control client is unavailable for device deletion history.')

  if (direction === 'undo') {
    await commitProjectAction(control, deps.projectId, () => ({ kind: 'recovery.restore', recovery: { id: entry.data.recoveryId } }))

    return
  }

  const recoveryId = await removeDevice(control, deps.projectId, { trackId: resolveDeviceTrackId(deps, entry.data.trackRef), device: entry.data.device })

  if (!recoveryId) throw new Error('Device not found for device-delete history entry')
  // The restore this redo's delete captured is the one the next undo needs.
  entry.data.recoveryId = recoveryId
  deps.persistHistory?.()
}
