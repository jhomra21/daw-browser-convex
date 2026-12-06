import { z } from 'zod'

export const MAX_PROJECT_LOCATORS = 1_000

/** A named point in project time. Locators only move the playhead; they do not launch or quantize. */
export const projectLocatorSchema = z.object({
  id: z.string().min(1).max(256),
  timeSec: z.number().finite().nonnegative(),
  name: z.string().min(1).max(128).optional(),
}).strict()

export const projectLocatorsSchema = z.array(projectLocatorSchema)
  .max(MAX_PROJECT_LOCATORS)
  .refine(
    (locators) => new Set(locators.map((locator) => locator.id)).size === locators.length,
    'Project locator IDs must be unique.',
  )

export type ProjectLocator = z.infer<typeof projectLocatorSchema>

export const retempoLocators = (
  locators: readonly ProjectLocator[],
  oldBpm: number,
  newBpm: number,
): ProjectLocator[] => locators.map((locator) => ({
  ...locator,
  timeSec: oldBpm === newBpm
    ? locator.timeSec
    : Math.round(locator.timeSec * oldBpm / 60 * 1e9) / 1e9 * 60 / newBpm,
}))

/** Locators in playhead order: by time, then ID so equal times stay stable across clients. */
export const compareProjectLocators = (left: ProjectLocator, right: ProjectLocator) => (
  left.timeSec - right.timeSec || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
)

export const sortProjectLocators = (locators: readonly ProjectLocator[]): ProjectLocator[] => [...locators].sort(compareProjectLocators)
