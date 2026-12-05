import type { ControlActionV1, ProjectSnapshotV2, RecoveryPayload } from '@daw-browser/control'
import { projectLocatorSchema, type JsonValue, type ProjectLocator } from '@daw-browser/shared'

// The stored locator, or undefined for a row that is not one. A locator row's value is the record itself, so the stored row ID is the locator ID.
export const isLocator = (value: JsonValue): value is ProjectLocator => projectLocatorSchema.safeParse(value).success

/** The recovery of a `locator.remove`: the record it deletes. */
export const captureLocalLocatorRecovery = (action: ControlActionV1, snapshot: ProjectSnapshotV2): RecoveryPayload | undefined => {
  if (action.kind !== 'locator.remove') return undefined
  const { locatorId } = action
  const locator = snapshot.locators.find((entry) => entry.id === locatorId)

  return locator ? { version: 2, kind: 'locator.remove', data: { locator } } : undefined
}
