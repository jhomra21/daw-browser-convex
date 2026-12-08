import { applyDeviceDeleteEntry } from './device-delete-entry'
import { applyDeviceInsertEntry } from './device-insert-entry'
import { applyExternalDeviceEntry } from './external-device-entry'
import type { Deps } from './exec'
import type { HistoryEntry, ReplayOutcome } from './types'

type DeviceEntryType = 'device-delete' | 'device-insert' | 'external-device-change'

type DeviceEntryDefinitions = {
  [Type in DeviceEntryType]: { apply: (entry: Extract<HistoryEntry, { type: Type }>, deps: Deps, direction: 'undo' | 'redo') => Promise<ReplayOutcome | void> }
}

// The replay of every entry that inserts or deletes a device, registered in exec.ts as one block.
export const DEVICE_HISTORY_ENTRIES = {
  'device-delete': { apply: applyDeviceDeleteEntry },
  'device-insert': { apply: applyDeviceInsertEntry },
  'external-device-change': { apply: applyExternalDeviceEntry },
} satisfies DeviceEntryDefinitions
