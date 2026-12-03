import { describe, expect, test } from 'bun:test'
import {
  GRANULAR_AUTOMATION_DESCRIPTORS,
  GRANULAR_AUTOMATION_PARAMETER_IDS,
  granularAutomationKey,
  parseGranularAutomationKey,
} from './granular-automation'
import { getAutomationParameterDescriptor } from './automation-parameters'
import { createDefaultGranularParams } from './granular-params'

describe('granular automation', () => {
  test('uses strict track and instrument instance identity keys', () => {
    const key = granularAutomationKey('track-1', 'instrument:instance:1', 'grainSize')
    expect(parseGranularAutomationKey(key)).toEqual({
      kind: 'instrument',
      trackId: 'track-1',
      instanceId: 'instrument:instance:1',
      parameterId: 'grainSize',
    })
    expect(parseGranularAutomationKey('instrument:track-1:instrument:instance:2:unknown')).toBeUndefined()
  })

  test('round-trips a local track ID that contains the key separator', () => {
    const key = granularAutomationKey('track:7f3c', 'instrument:instance:1', 'position')

    expect(parseGranularAutomationKey(key)).toEqual({
      kind: 'instrument',
      trackId: 'track:7f3c',
      instanceId: 'instrument:instance:1',
      parameterId: 'position',
    })
    expect(granularAutomationKey('track-1', 'instrument:instance:1', 'position')).toBe('instrument:track-1:instrument:instance:1:position')
  })

  test('publishes descriptors for every continuous granular parameter', () => {
    expect(Object.keys(GRANULAR_AUTOMATION_DESCRIPTORS)).toEqual([...GRANULAR_AUTOMATION_PARAMETER_IDS])
    expect(GRANULAR_AUTOMATION_DESCRIPTORS.position).toMatchObject({ min: 0, max: 1 })
    expect(GRANULAR_AUTOMATION_DESCRIPTORS.pitch).toMatchObject({ min: -48, max: 48 })
  })

  test('every panel knob has a target whose key round-trips and whose default is the param default', () => {
    const panelTargets = ['volume', 'attack', 'decay', 'sustain', 'release', 'keyFollow', 'velocityToVolume', 'jitter', 'scanSpeed', 'scanDistance', 'shape'] as const
    const defaults = createDefaultGranularParams()

    for (const parameterId of panelTargets) {
      expect(GRANULAR_AUTOMATION_PARAMETER_IDS).toContain(parameterId)
      expect(parseGranularAutomationKey(granularAutomationKey('t', 'instrument:i', parameterId))?.parameterId).toBe(parameterId)
      const { min, max, defaultValue } = GRANULAR_AUTOMATION_DESCRIPTORS[parameterId]
      expect(defaultValue).toBeGreaterThanOrEqual(min)
      expect(defaultValue).toBeLessThanOrEqual(max)
    }

    expect(GRANULAR_AUTOMATION_DESCRIPTORS['shape'].defaultValue).toBe(defaults['shape'])
    expect(GRANULAR_AUTOMATION_DESCRIPTORS.volume.defaultValue).toBe(defaults.volumeDb)
  })

  test('scan-speed automation uses the knob range and seconds-per-second unit', () => {
    const descriptor = getAutomationParameterDescriptor(granularAutomationKey('track', 'instrument', 'scanSpeed'))

    expect(descriptor).toMatchObject({ min: 0, max: 4, unit: 'seconds-per-second' })
  })
})
