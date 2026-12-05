import 'fake-indexeddb/auto'
import { createRoot, createSignal, flush } from 'solid-js'
import { afterEach, expect, test } from 'bun:test'
import type { TimeSignature } from '@daw-browser/timeline-core/types'

import { createLocalProject, loadLocalProjectTimeSignature } from '~/lib/local-project-db'
import { barSeconds } from '~/lib/musical-time-format'
import { selectTimelineGridIntervals } from '~/lib/timeline-view'
import { resetHermeticBrowserEnvironment } from '~/lib/test/hermetic-browser-environment'
import { useTimelinePreferences } from './useTimelinePreferences'
import { useTransportTimeSignatureController } from './useTransportTimeSignatureController'

afterEach(resetHermeticBrowserEnvironment)

const mount = (current: TimeSignature, editable = true) => {
  const changes: TimeSignature[] = []
  const [signature, setSignature] = createSignal(current)

  const controller = createRoot(() => useTransportTimeSignatureController({
    timeSignature: signature,
    editable: () => editable,
    onChange: (next) => changes.push(next),
  }))

  flush()

  return { controller, changes, setSignature }
}

const commit = (fixture: ReturnType<typeof mount>, numerator: string, denominator = String(fixture.controller.denominatorDraft())) => {
  fixture.controller.setNumeratorDraft(numerator)
  fixture.controller.setDenominatorDraft(denominator)
  flush()
  fixture.controller.commit()
  flush()
}

test('starts with the signature as drafts', () => {
  const { controller } = mount({ numerator: 3, denominator: 4 })
  expect([controller.numeratorDraft(), controller.denominatorDraft()]).toEqual(['3', '4'])
})

test('commits the two fields', () => {
  const fixture = mount({ numerator: 4, denominator: 4 })
  commit(fixture, '7', '8')
  expect(fixture.changes).toEqual([{ numerator: 7, denominator: 8 }])
})

test.each(['7/8', '7 8', ' 7 / 8 '])('reads %p typed into the numerator field as both parts', (text) => {
  const fixture = mount({ numerator: 4, denominator: 4 })
  commit(fixture, text)
  expect(fixture.changes).toEqual([{ numerator: 7, denominator: 8 }])
  expect([fixture.controller.numeratorDraft(), fixture.controller.denominatorDraft()]).toEqual(['7', '8'])
})

test.each([
  ['0', '4'], ['33', '4'], ['-1', '4'], ['2.5', '4'], ['abc', '4'], ['', '4'],
  ['5', '3'], ['5', '32'], ['5', '0'], ['5', 'x'], ['5', ''], ['7/3', '4'],
])('reverts the drafts for numerator %p and denominator %p', (numerator, denominator) => {
  const fixture = mount({ numerator: 3, denominator: 4 })
  commit(fixture, numerator, denominator)
  expect(fixture.changes).toEqual([])
  expect([fixture.controller.numeratorDraft(), fixture.controller.denominatorDraft()]).toEqual(['3', '4'])
})

test('accepts the numerator bounds and every supported denominator', () => {
  const fixture = mount({ numerator: 4, denominator: 4 })
  commit(fixture, '1', '1')
  commit(fixture, '32', '16')
  expect(fixture.changes).toEqual([{ numerator: 1, denominator: 1 }, { numerator: 32, denominator: 16 }])
})

test('does not write an unchanged signature', () => {
  const fixture = mount({ numerator: 4, denominator: 4 })
  commit(fixture, '4/4')
  expect(fixture.changes).toEqual([])
})

test('revert restores the drafts and follows the signature when not editing', () => {
  const fixture = mount({ numerator: 4, denominator: 4 })
  fixture.controller.setNumeratorDraft('9')
  fixture.controller.revert()
  flush()
  expect(fixture.controller.numeratorDraft()).toBe('4')
  fixture.setSignature({ numerator: 5, denominator: 8 })
  flush()
  expect([fixture.controller.numeratorDraft(), fixture.controller.denominatorDraft()]).toEqual(['5', '8'])
})

test('a field that is not editable never commits', () => {
  const fixture = mount({ numerator: 4, denominator: 4 }, false)
  expect(fixture.controller.editable()).toBe(false)
  commit(fixture, '7/8')
  expect(fixture.changes).toEqual([])
  expect(fixture.controller.numeratorDraft()).toBe('4')
})

test('a local commit persists and the grid uses the new signature', async () => {
  const project = await createLocalProject(`Signature field ${crypto.randomUUID()}`)
  const preferences = createRoot(() => useTimelinePreferences({ projectId: () => project.id }))
  flush()

  const controller = createRoot(() => useTransportTimeSignatureController({
    timeSignature: preferences.timeSignature,
    editable: () => true,
    onChange: preferences.setTimeSignature,
  }))

  flush()
  const majorSec = () => selectTimelineGridIntervals(100, 120, 4, true, preferences.timeSignature()).majorSec
  expect(majorSec()).toBe(2)
  controller.setNumeratorDraft('7/8')
  flush()
  controller.commit()
  flush()
  expect(preferences.timeSignature()).toEqual({ numerator: 7, denominator: 8 })
  expect(majorSec()).toBe(barSeconds(120, { numerator: 7, denominator: 8 }))
  expect(majorSec()).toBe(1.75)

  for (let attempt = 0; attempt < 200; attempt += 1) {
    if ((await loadLocalProjectTimeSignature(project.id))?.numerator === 7) break
    await Bun.sleep(5)
  }

  expect(await loadLocalProjectTimeSignature(project.id)).toEqual({ numerator: 7, denominator: 8 })
})
