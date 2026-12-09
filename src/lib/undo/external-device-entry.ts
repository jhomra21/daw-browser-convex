import type { Track } from '@daw-browser/timeline-core/types'
import { isLocalId } from '@daw-browser/shared'
import {
  deleteLocalExternalProcessor,
  getLocalExternalProcessor,
  readLocalExternalProcessorState,
  restoreLocalExternalProcessor,
} from '~/lib/external-plugins'
import { resolveDeviceTrackId } from './device-delete-entry'
import type { Deps } from './exec'
import { getTrackHistoryRef } from './refs'
import type { ExternalDeviceHistoryEntry, ExternalDeviceSnapshot, ReplayOutcome } from './types'

const toBase64 = (bytes: Uint8Array) => {
  let binary = ''

  for (const byte of bytes) binary += String.fromCharCode(byte)

  return btoa(binary)
}

const fromBase64 = (text: string) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0))

// The plug-in as it is stored now: its row and the state bytes its row points at. A state file that cannot be read is left out,
// which restores the plug-in exactly as it already loads.
export const captureExternalDevice = async (projectId: string, instanceId: string): Promise<ExternalDeviceSnapshot | undefined> => {
  const processor = await getLocalExternalProcessor(projectId, instanceId)

  if (!processor) return undefined
  const saved = await readLocalExternalProcessorState(projectId, processor).catch(() => undefined)

  return saved ? { processor, state: toBase64(saved.bytes) } : { processor }
}

export const buildExternalDeviceHistoryEntry = (input: {
  projectId: string
  tracks: Track[]
  before: ExternalDeviceSnapshot | null
  after: ExternalDeviceSnapshot | null
}): ExternalDeviceHistoryEntry | undefined => {
  const snapshot = input.before ?? input.after

  if (!snapshot) return undefined
  const { targetId, instanceId } = snapshot.processor

  return {
    type: 'external-device-change',
    projectId: input.projectId,
    data: {
      trackRef: targetId === 'master' ? undefined : getTrackHistoryRef(input.tracks.find((track) => track.id === targetId)),
      instanceId,
      before: input.before,
      after: input.after,
    },
  }
}

export const applyExternalDeviceEntry = async (entry: ExternalDeviceHistoryEntry, deps: Deps, direction: 'undo' | 'redo'): Promise<ReplayOutcome | void> => {
  if (!isLocalId('project', deps.projectId)) throw new Error('VST3 history is only available in local projects.')
  const { instanceId, before, after } = entry.data
  const present = direction === 'undo' ? before : after

  if (present) {
    const targetId = resolveDeviceTrackId(deps, entry.data.trackRef) ?? 'master'
    const sha256 = (present.processor.state ?? present.processor.launchReference?.state)?.sha256
    const state = present.state && sha256 ? { bytes: fromBase64(present.state), sha256 } : undefined
    const restored = await restoreLocalExternalProcessor(deps.projectId, { ...present.processor, targetId }, state)

    return restored ? undefined : { applied: false, skipped: ['VST3 device'] }
  }

  // Take the plug-in out as it is now, so the next replay puts back what it holds at this moment.
  const current = await captureExternalDevice(deps.projectId, instanceId)

  if (!current) return { applied: false, skipped: ['VST3 device'] }

  if (direction === 'undo') entry.data.after = current
  else entry.data.before = current
  await deleteLocalExternalProcessor(deps.projectId, instanceId)
  deps.persistHistory?.()
}
