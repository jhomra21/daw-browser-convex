import { expect, test } from 'bun:test'
import { synthAutomationKey, type ProjectMidiMapping } from '@daw-browser/shared'
import { resolveMappedParameter, sweptValue } from './project-midi-mapping-target'

const attack = (outputMin: number, outputMax: number): ProjectMidiMapping => ({
  id: 'attack',
  source: { kind: 'cc', controller: 20 },
  target: { trackId: 'synth', parameterId: synthAutomationKey('synth', 'synth:1', 'amp.attack') },
  outputMin,
  outputMax,
})

const sweep = (mapping: ProjectMidiMapping) => {
  const parameter = resolveMappedParameter(mapping.target)

  if (!parameter) throw new Error('Synth attack must resolve.')

  return [0, 0.25, 0.5, 0.75, 1].map((ratio) => sweptValue(mapping, parameter, ratio))
}

test('a zero-minimum log range sweeps finite values from end to end', () => {
  const values = sweep(attack(0, 60))

  expect(values.every(Number.isFinite)).toBe(true)
  expect(values[0]).toBe(0)
  expect(values[4]).toBeCloseTo(60, 6)
  expect(values).toEqual([...values].sort((a, b) => a - b))
})

test('a narrowed zero-minimum range keeps its endpoints', () => {
  const fromZero = sweep(attack(0, 2))
  const fromFloor = sweep(attack(0.5, 2))

  expect(fromZero.every(Number.isFinite)).toBe(true)
  expect(fromZero[0]).toBe(0)
  expect(fromZero[4]).toBeCloseTo(2, 6)
  expect(fromFloor[0]).toBeCloseTo(0.5, 6)
  expect(fromFloor[4]).toBeCloseTo(2, 6)
})

test('an inverted zero-minimum range sweeps from its maximum down to zero', () => {
  const values = sweep(attack(60, 0))

  expect(values.every(Number.isFinite)).toBe(true)
  expect(values[0]).toBeCloseTo(60, 6)
  expect(values[4]).toBe(0)
  expect(values).toEqual([...values].sort((a, b) => b - a))
})

test('a mapped track pan resolves to the mixer pan parameter and sweeps its bipolar range', () => {
  const parameter = resolveMappedParameter({ trackId: 'track', parameterId: 'pan' })

  expect(parameter).toMatchObject({ parameterId: 'mixer.pan' })

  if (!parameter) throw new Error('Pan must resolve.')

  const mapping = { outputMin: -1, outputMax: 1 }

  expect([0, 0.5, 1].map((ratio) => sweptValue(mapping, parameter, ratio))).toEqual([-1, 0, 1])
})

test('pan is not mappable on the master, which has no pan', () => {
  expect(resolveMappedParameter({ master: true, parameterId: 'pan' })).toBeUndefined()
})
