import { compareProjectLocators, MAX_PROJECT_LOCATORS, type ProjectLocator } from '@daw-browser/shared'
import { same } from './canonical'
import { planError } from './plan-error'

type LocatorSnapshot = { locators?: ProjectLocator[] }

const locatorsOf = (snapshot: LocatorSnapshot, actionIndex: number) => (
  snapshot.locators ?? planError(actionIndex, 'validation', 'Locators require a V2 project snapshot.')
)

const insert = (locators: ProjectLocator[], locator: ProjectLocator, actionIndex: number) => {
  if (locators.some((entry) => entry.id === locator.id)) planError(actionIndex, 'validation', `Locator "${locator.id}" already exists.`)

  if (locators.length >= MAX_PROJECT_LOCATORS) {
    planError(actionIndex, 'limit-exceeded', `A project holds at most ${MAX_PROJECT_LOCATORS} locators.`)
  }

  locators.push(structuredClone(locator))
  locators.sort(compareProjectLocators)

  return true
}

export const addProjectLocator = (snapshot: LocatorSnapshot, locator: ProjectLocator, actionIndex: number) => (
  insert(locatorsOf(snapshot, actionIndex), locator, actionIndex)
)

// History replay: the stored record goes back unchanged. It is the same insert as an add, kept as its own action so a replay never reads as a user edit.
export const restoreProjectLocator = addProjectLocator

// Replaces one locator with the full record. Returns whether the stored list changed.
export const updateProjectLocator = (snapshot: LocatorSnapshot, locator: ProjectLocator, actionIndex: number) => {
  const locators = locatorsOf(snapshot, actionIndex)
  const index = locators.findIndex((entry) => entry.id === locator.id)

  if (index < 0) planError(actionIndex, 'not-found', `Locator "${locator.id}" was not found.`)
  const changed = !same(locators[index], locator)

  locators[index] = structuredClone(locator)
  locators.sort(compareProjectLocators)

  return changed
}

export const removeProjectLocator = (snapshot: LocatorSnapshot, locatorId: string, actionIndex: number) => {
  const locators = locatorsOf(snapshot, actionIndex)
  const index = locators.findIndex((entry) => entry.id === locatorId)

  if (index < 0) planError(actionIndex, 'not-found', `Locator "${locatorId}" was not found.`)
  locators.splice(index, 1)

  return true
}
