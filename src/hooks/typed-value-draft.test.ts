import { describe, expect, test } from 'bun:test'
import { parseTypedValue } from './typed-value-draft'

describe('parseTypedValue', () => {
  test('parses signed decimals and an optional trailing unit, then clamps without quantizing', () => {
    expect(parseTypedValue('-0.37 dB', { min: -60, max: 6, unit: 'dB' })).toBe(-0.37)
    expect(parseTypedValue('+2.5%', { min: 0, max: 1, unit: '%' })).toBe(1)
    expect(parseTypedValue('0.37', { min: -1, max: 1, unit: 'dB' })).toBe(0.37)
  })

  test('rejects incomplete or mismatched drafts', () => {
    expect(parseTypedValue('-', { min: -1, max: 1, unit: '' })).toBeNull()
    expect(parseTypedValue('1.2ms', { min: 0, max: 2, unit: 'dB' })).toBeNull()
  })
})
