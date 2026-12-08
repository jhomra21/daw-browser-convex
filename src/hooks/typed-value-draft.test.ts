import { describe, expect, test } from 'bun:test'
import { parseTypedValue, unitFromValueLabel } from './typed-value-draft'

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

describe('typed knob entry', () => {
  const hz = { min: 20, max: 20000, unit: '' }

  test('reads a k suffix as thousands, with or without a decimal', () => {
    expect(parseTypedValue('5k', hz)).toBe(5000)
    expect(parseTypedValue('2.5K', hz)).toBe(2500)
    expect(parseTypedValue('99k', hz)).toBe(20000)
    expect(parseTypedValue('k', hz)).toBeNull()
  })

  test('reads Hz and kHz on a frequency knob', () => {
    expect(parseTypedValue('440 hz', { ...hz, unit: 'Hz' })).toBe(440)
    expect(parseTypedValue('5kHz', { ...hz, unit: 'Hz' })).toBe(5000)
    expect(parseTypedValue('3 ms', { ...hz, unit: 'Hz' })).toBeNull()
  })

  test('converts between s and ms on a time knob', () => {
    expect(parseTypedValue('1.5s', { min: 0, max: 5000, unit: 'ms' })).toBe(1500)
    expect(parseTypedValue('250ms', { min: 0, max: 5, unit: 's' })).toBe(0.25)
  })

  test('keeps minus and decimals on a dB knob', () => {
    expect(parseTypedValue('-6.5dB', { min: -60, max: 6, unit: 'dB' })).toBe(-6.5)
  })

  test('takes the unit of a frequency or dB value label', () => {
    expect(unitFromValueLabel('3.0 kHz')).toBe('Hz')
    expect(unitFromValueLabel('440 Hz')).toBe('Hz')
    expect(unitFromValueLabel('-12.0 dB')).toBe('dB')
    expect(unitFromValueLabel('850 ms')).toBe('')
    expect(unitFromValueLabel(undefined)).toBe('')
  })
})
