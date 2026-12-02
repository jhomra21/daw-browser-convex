import { expect, test } from 'bun:test'
import { heldAfterRowUpdate, mappedValuesShown } from './mapped-lane-hold'

const lane = (targetKey: string, enabled = true) => ({ targetKey, enabled })

test('an update of other lanes keeps a controller holding its lane, and a removed or disabled lane lets go', () => {
  const held = new Set(['a', 'b', 'c'])

  expect([...heldAfterRowUpdate(held, [lane('a'), lane('b', false), lane('d')])]).toEqual(['a'])
  expect(heldAfterRowUpdate(held, [lane('a'), lane('b'), lane('c')])).toBe(held)
})

test('a mapped value shows over a lane only while the controller holds the lane, and always over a parameter with no lane', () => {
  const mapped = new Map([['held', 0.1], ['released', 0.2], ['bare', 0.3]])
  const lanes = [lane('held'), lane('released')]

  expect([...mappedValuesShown(mapped, lanes, new Set(['held']))]).toEqual([['held', 0.1], ['bare', 0.3]])
})
