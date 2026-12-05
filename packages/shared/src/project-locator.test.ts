import { expect, test } from 'bun:test'
import { MAX_PROJECT_LOCATORS, projectLocatorSchema, projectLocatorsSchema } from './project-locator'

test('a locator is an ID, a non-negative finite time and an optional non-empty name', () => {
  expect(projectLocatorSchema.parse({ id: 'locator-1', timeSec: 0 })).toEqual({ id: 'locator-1', timeSec: 0 })
  expect(projectLocatorSchema.parse({ id: 'locator-1', timeSec: 12.5, name: 'Chorus' }).name).toBe('Chorus')

  for (const bad of [
    { id: '', timeSec: 1 },
    { id: 'a', timeSec: -0.001 },
    { id: 'a', timeSec: Number.NaN },
    { id: 'a', timeSec: Number.POSITIVE_INFINITY },
    { id: 'a', timeSec: 1, name: '' },
    { id: 'a', timeSec: 1, name: 'x'.repeat(129) },
    { id: 'a', timeSec: 1, extra: true },
  ]) expect(projectLocatorSchema.safeParse(bad).success).toBe(false)
})

test('a project list has unique IDs and a size limit', () => {
  const locator = (index: number) => ({ id: `locator-${index}`, timeSec: index })

  expect(projectLocatorsSchema.safeParse([locator(1), locator(1)]).success).toBe(false)
  expect(projectLocatorsSchema.safeParse(Array.from({ length: MAX_PROJECT_LOCATORS }, (_, index) => locator(index))).success).toBe(true)
  expect(projectLocatorsSchema.safeParse(Array.from({ length: MAX_PROJECT_LOCATORS + 1 }, (_, index) => locator(index))).success).toBe(false)
})
