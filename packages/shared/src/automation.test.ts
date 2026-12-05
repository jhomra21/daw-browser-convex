import { describe, expect, test } from 'bun:test'
import { automationEnvelopeFromRow, automationEnvelopeValueRange, automationTargetKey, automationTargetKeysAfterReEnable, automationTargetKeysForManualOverride, automationTargetMatchesEffectInstance, createAutomationTarget, filterAutomationEnvelopesForScheduling, type AutomationEnvelope, type AutomationEnvelopeRow } from './automation'
import { instrumentAutomationKey } from './sampler-automation'
import { synthAutomationKey } from './synth-automation'
import { automationRatioToValue, automationValueToRatio, builtInOverriddenAutomationTargetKeys, createEqBandParameterId, evaluatedAutomationValuesByTargetKey, externalAutomationParameterId, getAutomationParameterDescriptor, getAutomationParameterOptions, getAutomationParameterOptionsForTarget, normalizeAutomationPoints, parseExternalAutomationParameterId, trackIdsWithHeldExternalLanes, valueAtAutomationTime, type AutomationEffectInstance } from './automation-parameters'

describe('automation helpers', () => {
  test('keeps EQ Q automation within the shared processor contract bounds', () => {
    expect(getAutomationParameterDescriptor('eq.band-1.q')?.min).toBe(0.2)
  })

  test('builds stable target keys', () => {
    expect(automationTargetKey({ kind: 'master' }, 'volume')).toBe('automation:v2:["master",null,null,"volume"]')
    expect(automationTargetKey({ kind: 'track', trackId: 'track-1' }, 'volume')).toBe('automation:v2:["track","track-1",null,"volume"]')
    expect(automationTargetKey(
      { kind: 'track', trackId: 'track:1', effectInstanceId: 'compressor:a:b' },
      'compressor.thresholdDb',
    )).toBe('automation:v2:["track","track:1","compressor:a:b","compressor.thresholdDb"]')
  })

  test('creates JSON-safe targets with optional effect identities', () => {
    const mixerTarget = createAutomationTarget({ kind: 'track', trackId: 'track-1' })
    const effectTarget = createAutomationTarget({ kind: 'track', trackId: 'track-1' }, 'delay-1')

    expect(mixerTarget).toEqual({ kind: 'track', trackId: 'track-1' })
    expect(Object.hasOwn(mixerTarget, 'effectInstanceId')).toBe(false)
    expect(effectTarget).toEqual({
      kind: 'track',
      trackId: 'track-1',
      effectInstanceId: 'delay-1',
    })
    expect(Object.hasOwn(effectTarget, 'effectInstanceId')).toBe(true)
  })

  test('derives canonical cloud rows without losing processor identity', () => {
    const first = automationEnvelopeFromRow({
      _id: 'first',
      projectId: 'project',
      targetKind: 'track',
      trackId: 'track',
      effectInstanceId: 'delay-one',
      targetKey: 'stale',
      parameterId: 'delay.feedback',
      enabled: true,
      points: [],
      updatedAt: 1,
    })

    const second = automationEnvelopeFromRow({
      _id: 'second',
      projectId: 'project',
      targetKind: 'track',
      trackId: 'track',
      effectInstanceId: 'delay-two',
      parameterId: 'delay.feedback',
      enabled: true,
      points: [],
      updatedAt: 1,
    })

    expect(first?.targetKey).not.toBe(second?.targetKey)
    expect(first?.target.effectInstanceId).toBe('delay-one')
  })

  test('drops a cloud lane saved for the retired Gate Lookahead parameter', () => {
    const row: AutomationEnvelopeRow = {
      _id: 'lane',
      projectId: 'project',
      targetKind: 'track',
      trackId: 'track',
      effectInstanceId: 'gate-one',
      parameterId: 'gate.lookaheadMs',
      enabled: true,
      points: [],
      updatedAt: 1,
    }

    expect(automationEnvelopeFromRow(row)).toBeNull()
    expect(automationEnvelopeFromRow({ ...row, parameterId: 'gate.releaseMs' })?.parameterId).toBe('gate.releaseMs')
  })

  test('matches effect cleanup from structured identity without parsing target keys', () => {
    expect(automationTargetMatchesEffectInstance(
      { kind: 'track', trackId: 'track:one', effectInstanceId: 'delay:one:colon' },
      'delay:one:colon',
    )).toBe(true)
    expect(automationTargetMatchesEffectInstance(
      { kind: 'track', trackId: 'track:one', effectInstanceId: 'delay:two' },
      'delay:one:colon',
    )).toBe(false)
    expect(automationTargetMatchesEffectInstance('track:track:one:delay:one:colon', 'delay:one:colon')).toBe(false)
  })

  test('normalizes point ordering, duplicate times, and values', () => {
    const descriptor = getAutomationParameterDescriptor('volume')
    expect(descriptor).toBeDefined()

    if (!descriptor) return

    expect(normalizeAutomationPoints([
      { id: 'late', timeSec: 2, value: 2, interpolation: 'linear' },
      { id: 'early', timeSec: -1, value: -1, interpolation: 'linear' },
      { id: 'replace', timeSec: 2, value: 0.5, interpolation: 'hold' },
    ], descriptor)).toEqual([
      { id: 'early', timeSec: 0, value: 0, interpolation: 'linear' },
      { id: 'replace', timeSec: 2, value: 0.5, interpolation: 'hold' },
    ])
  })

  test('keeps LoFi bit depth automation integral and hold-only', () => {
    const descriptor = getAutomationParameterDescriptor('lofi.bitDepth')
    expect(descriptor?.interpolation).toBe('hold')
    expect(descriptor?.valueKind).toBe('integer')
    expect(descriptor).toBeDefined()

    if (!descriptor) return

    expect(normalizeAutomationPoints([
      { id: 'a', timeSec: 0, value: 7.4, interpolation: 'linear' },
      { id: 'b', timeSec: 1, value: 13.6, interpolation: 'linear' },
    ], descriptor)).toEqual([
      { id: 'a', timeSec: 0, value: 7, interpolation: 'hold' },
      { id: 'b', timeSec: 1, value: 14, interpolation: 'hold' },
    ])
  })

  test('interpolates linear and hold values', () => {
    expect(valueAtAutomationTime([
      { id: 'a', timeSec: 0, value: 0, interpolation: 'linear' },
      { id: 'b', timeSec: 10, value: 10, interpolation: 'hold' },
      { id: 'c', timeSec: 20, value: 20, interpolation: 'linear' },
    ], 5, 1)).toBe(5)
    expect(valueAtAutomationTime([
      { id: 'a', timeSec: 0, value: 0, interpolation: 'hold' },
      { id: 'b', timeSec: 10, value: 10, interpolation: 'linear' },
    ], 5, 1)).toBe(0)
    expect(valueAtAutomationTime([
      { id: 'a', timeSec: 0, value: 0, interpolation: 'hold' },
      { id: 'b', timeSec: 10, value: 10, interpolation: 'linear' },
    ], 10, 1)).toBe(10)
  })

  test('evaluates enabled envelopes without mutating or sorting points', () => {
    const envelopes: AutomationEnvelope[] = [{
      id: 'env-1',
      projectId: 'project-1',
      target: { kind: 'track', trackId: 'track-1' },
      targetKey: automationTargetKey({ kind: 'track', trackId: 'track-1' }, 'volume'),
      parameterId: 'volume',
      enabled: true,
      points: [
        { id: 'a', timeSec: 0, value: 0, interpolation: 'linear' },
        { id: 'b', timeSec: 10, value: 1, interpolation: 'hold' },
      ],
      updatedAt: 1,
    }, {
      id: 'env-2',
      projectId: 'project-1',
      target: { kind: 'track', trackId: 'track-2' },
      targetKey: automationTargetKey({ kind: 'track', trackId: 'track-2' }, 'volume'),
      parameterId: 'volume',
      enabled: true,
      points: [{ id: 'a', timeSec: 0, value: 0.5, interpolation: 'linear' }],
      updatedAt: 1,
    }]

    const values = evaluatedAutomationValuesByTargetKey(envelopes, 5)
    expect(values.get(envelopes[0].targetKey)).toBe(0.5)
    expect(values.get(envelopes[1].targetKey)).toBe(0.5)
    expect(evaluatedAutomationValuesByTargetKey(envelopes, 2).get(envelopes[0].targetKey)).toBe(0.2)
    expect(evaluatedAutomationValuesByTargetKey(envelopes, 8).get(envelopes[0].targetKey)).toBe(0.8)
    expect(envelopes[0].points.map((point) => point.id)).toEqual(['a', 'b'])
    const overridden = evaluatedAutomationValuesByTargetKey(envelopes, 5, new Set([envelopes[0].targetKey]))
    expect(overridden.size).toBe(1)
    expect(overridden.has(envelopes[0].targetKey)).toBe(false)
  })

  test('normalizes legacy hold-only values before evaluation', () => {
    const target = { kind: 'track' as const, trackId: 'track-lofi', effectInstanceId: 'lofi:one' }
    const targetKey = automationTargetKey(target, 'lofi.bitDepth')

    const values = evaluatedAutomationValuesByTargetKey([{
      id: 'lofi-envelope',
      projectId: 'project-1',
      target,
      targetKey,
      parameterId: 'lofi.bitDepth',
      enabled: true,
      points: [
        { id: 'a', timeSec: 0, value: 7.4, interpolation: 'linear' },
        { id: 'b', timeSec: 10, value: 13.6, interpolation: 'linear' },
      ],
      updatedAt: 1,
    }], 5)

    expect(values.get(targetKey)).toBe(7)
  })

  test('isolates effect instances by stable target key', () => {
    const firstTarget = { kind: 'track' as const, trackId: 'track-1', effectInstanceId: 'delay:first' }
    const secondTarget = { kind: 'track' as const, trackId: 'track-1', effectInstanceId: 'delay:second' }
    const firstKey = automationTargetKey(firstTarget, 'delay.feedback')
    const secondKey = automationTargetKey(secondTarget, 'delay.feedback')

    const values = evaluatedAutomationValuesByTargetKey([
      {
        id: 'env-1',
        projectId: 'project-1',
        target: firstTarget,
        targetKey: firstKey,
        parameterId: 'delay.feedback',
        enabled: true,
        points: [{ id: 'a', timeSec: 0, value: 0.1, interpolation: 'linear' }],
        updatedAt: 1,
      },
      {
        id: 'env-2',
        projectId: 'project-1',
        target: secondTarget,
        targetKey: secondKey,
        parameterId: 'delay.feedback',
        enabled: true,
        points: [{ id: 'a', timeSec: 0, value: 0.8, interpolation: 'linear' }],
        updatedAt: 1,
      },
    ], 0)

    expect(values.get(firstKey)).toBe(0.1)
    expect(values.get(secondKey)).toBe(0.8)
  })

  test('maps linear automation values to ratios and back', () => {
    const descriptor = getAutomationParameterDescriptor('volume')
    expect(descriptor).toBeDefined()

    if (!descriptor) return

    expect(automationValueToRatio(descriptor, descriptor.min)).toBe(0)
    expect(automationValueToRatio(descriptor, descriptor.max)).toBe(1)
    expect(automationRatioToValue(descriptor, 0.5)).toBe(1)
  })

  test('maps log automation values to ratios and back', () => {
    const descriptor = getAutomationParameterDescriptor('delay.filterHz')
    expect(descriptor).toBeDefined()

    if (!descriptor) return

    const value = Math.sqrt(descriptor.min * descriptor.max)
    expect(automationValueToRatio(descriptor, value)).toBeCloseTo(0.5, 6)
    expect(automationRatioToValue(descriptor, 0.5)).toBeCloseTo(value, 6)
  })

  test('maps a log parameter that starts at zero on the knob\'s zero-aware scale', () => {
    const descriptor = getAutomationParameterDescriptor(synthAutomationKey('t', 'i', 'amp.attack'))
    expect(descriptor).toMatchObject({ scale: 'log', min: 0, max: 60 })

    if (!descriptor) return

    expect(automationValueToRatio(descriptor, 0)).toBe(0)
    expect(automationValueToRatio(descriptor, 60)).toBe(1)
    expect(automationValueToRatio(descriptor, 0.001)).toBeCloseTo(0.08, 6)
    expect(automationRatioToValue(descriptor, 0)).toBe(0)
    expect(automationRatioToValue(descriptor, 1)).toBeCloseTo(60, 6)
    expect(automationRatioToValue(descriptor, 0.08)).toBeCloseTo(0.001, 9)

    for (const ratio of [0.02, 0.2, 0.5, 0.9]) {
      expect(automationValueToRatio(descriptor, automationRatioToValue(descriptor, ratio))).toBeCloseTo(ratio, 9)
    }
  })

  test('lists EQ automation options with real default band ids', () => {
    const options = getAutomationParameterOptions()
    expect(options.some((option) => option.id === createEqBandParameterId('b1', 'frequencyHz'))).toBe(true)
    expect(options.some((option) => option.id === createEqBandParameterId('low', 'frequencyHz'))).toBe(false)
  })

  test('builds instance-specific picker options that survive effect reorder', () => {
    const effects: AutomationEffectInstance[] = [
      { id: 'delay:first:colon', kind: 'delay' },
      { id: 'delay-second', kind: 'delay' },
      { id: 'compressor-only', kind: 'compressor' },
    ]

    const options = getAutomationParameterOptionsForTarget(effects)

    const firstDelay = options.find((option) => (
      option.effectInstanceId === 'delay:first:colon' && option.parameterId === 'delay.feedback'
    ))

    const secondDelay = options.find((option) => (
      option.effectInstanceId === 'delay-second' && option.parameterId === 'delay.feedback'
    ))

    expect(options.filter((option) => option.parameterId === 'volume')).toHaveLength(1)
    expect(firstDelay?.device).toBe('Delay 1')
    expect(secondDelay?.device).toBe('Delay 2')
    expect(options.filter((option) => option.effectInstanceId === 'compressor-only').map((option) => option.parameterId)).toEqual([
      'compressor.thresholdDb', 'compressor.ratio', 'compressor.attackMs', 'compressor.releaseMs', 'compressor.kneeDb',
      'compressor.makeupDb', 'compressor.outputDb', 'compressor.dryWet', 'compressor.sidechain.frequencyHz', 'compressor.sidechain.q',
    ])

    const reordered = getAutomationParameterOptionsForTarget([...effects].reverse())
    expect(reordered.some((option) => (
      option.effectInstanceId === firstDelay?.effectInstanceId
      && option.parameterId === firstDelay?.parameterId
    ))).toBe(true)
    expect(automationTargetKey(
      { kind: 'track', trackId: 'track:colon', effectInstanceId: firstDelay?.effectInstanceId },
      firstDelay?.parameterId ?? '',
    )).toBe('automation:v2:["track","track:colon","delay:first:colon","delay.feedback"]')
  })

  test('offers Pan beside Volume for a track lane and not for the master', () => {
    expect(getAutomationParameterOptionsForTarget([], 'track-1').slice(0, 2).map((option) => option.label)).toEqual(['Volume', 'Pan'])
    expect(getAutomationParameterOptionsForTarget([]).map((option) => option.parameterId)).toEqual(['volume'])
  })

  test('publishes instance-specific sampler and granular picker options for track targets', () => {
    const options = getAutomationParameterOptionsForTarget([
      { id: 'sampler:one', kind: 'sampler' },
      { id: 'granular:one', kind: 'granular' },
    ], 'track-1')

    expect(options.some((option) => option.parameterId === 'instrument:track-1:sampler:one:filter.frequency')).toBe(true)
    expect(options.some((option) => option.parameterId === 'instrument:track-1:granular:one:grainSize')).toBe(true)
    expect(options.find((option) => option.parameterId === 'instrument:track-1:granular:one:grainSize')?.effectInstanceId).toBeUndefined()
  })

  test('publishes normalized VST3 parameters with stable instance identities', () => {
    const parameterId = externalAutomationParameterId('vst-instance', 42)

    const options = getAutomationParameterOptionsForTarget([{
      id: 'vst-instance',
      kind: 'external',
      name: 'Example VST',
      parameters: [{ id: 42, title: 'Mix', unit: '%', readOnly: false, hidden: false }],
    }], 'track-1')

    expect(options).toContainEqual({
      id: parameterId,
      parameterId,
      label: 'Mix',
      group: 'VST3',
      device: 'Example VST',
      effectInstanceId: 'vst-instance',
    })
    expect(getAutomationParameterDescriptor(parameterId)).toMatchObject({
      owner: 'external',
      min: 0,
      max: 1,
      targetKinds: ['track', 'master'],
    })
  })

  test('round trips unsigned VST3 automation IDs and rejects overflow', () => {
    for (const parameterId of [0, 0x7fff_ffff, 0x8000_0000, 0xffff_ffff]) {
      const encoded = externalAutomationParameterId('vst-instance', parameterId)
      expect(parseExternalAutomationParameterId(encoded)).toEqual({ instanceId: 'vst-instance', parameterId })
    }

    expect(parseExternalAutomationParameterId('vst3:vst-instance:4294967296')).toBeNull()
  })

  test('exposes only effect parameters with supported automation bindings and UI controls', () => {
    const options = getAutomationParameterOptions()

    for (const parameterId of [
      'saturator.driveDb',
      'saturator.outputDb',
      'saturator.dryWet',
      'saturator.colorFrequencyHz',
      'delay.timeMs',
      'delay.feedback',
      'delay.dryWet',
      'delay.timeRightMs',
      'delay.offsetLeftPercent',
      'delay.offsetRightPercent',
      'delay.filterHz',
      'delay.filterWidth',
      'reverb.wet',
      'reverb.preDelayMs',
      'reverb.stereoWidth',
      'reverb.decaySec',
      'reverb.size',
      'reverb.diffusion',
      'reverb.reflections',
      'reverb.diffuse',
      'reverb.reflectionShape',
      'reverb.reflectionModAmountMs',
      'reverb.reflectionModRateHz',
      'reverb.lowCutHz',
      'reverb.highCutHz',
      'reverb.lowShelfHz',
      'reverb.lowShelfDb',
      'reverb.highShelfHz',
      'reverb.highShelfDb',
      'reverb.chorusAmountMs',
      'reverb.chorusRateHz',
      'gate.thresholdDb',
      'gate.hysteresisDb',
      'gate.rangeDb',
      'gate.sidechain.frequencyHz',
      'gate.sidechain.q',
      'gate.sidechain.gainDb',
      'gate.sidechain.mix',
    ]) {
      expect(options.some((option) => option.id === parameterId)).toBe(true)
      expect(getAutomationParameterDescriptor(parameterId)?.targetKinds).toEqual(['track', 'master'])
    }

    expect(getAutomationParameterDescriptor('compressor.lookaheadMs')).toBeUndefined()
    expect(getAutomationParameterDescriptor('gate.lookaheadMs')).toBeUndefined()
    expect(getAutomationParameterDescriptor('reverb.freeze')).toBeUndefined()
  })

  test('resolves strict sampler automation descriptors without changing legacy keys', () => {
    const parameterId = instrumentAutomationKey('track-1', 'instrument:sampler:one', 'amp.attack')
    expect(getAutomationParameterDescriptor(parameterId)).toMatchObject({
      owner: 'sampler',
      min: 0,
      max: 60,
      unit: 'seconds',
      targetKinds: ['track'],
    })
    expect(getAutomationParameterDescriptor('instrument:track-1:instrument:sampler:one:amp.unknown')).toBeUndefined()
    expect(getAutomationParameterDescriptor('volume')?.owner).toBe('mixer')
  })

  test('preserves granular automation units in generic descriptors', () => {
    expect(getAutomationParameterDescriptor('instrument:track-1:instrument:granular:one:grainSize')).toMatchObject({ owner: 'granular', unit: 'milliseconds' })
    expect(getAutomationParameterDescriptor('instrument:track-1:instrument:granular:one:pitch')).toMatchObject({ owner: 'granular', unit: 'semitones' })
    expect(getAutomationParameterDescriptor('instrument:track-1:instrument:granular:one:position')).toMatchObject({ owner: 'granular', unit: 'percent' })
  })

  test('discovers synth instances through collision-free parameter identities', () => {
    const parameterId = synthAutomationKey('track-1', 'instrument:synth:one', 'filter.frequency')
    expect(getAutomationParameterDescriptor(parameterId)).toMatchObject({
      owner: 'synth',
      min: 20,
      max: 20_000,
      unit: 'hz',
      targetKinds: ['track'],
    })

    const options = getAutomationParameterOptionsForTarget(
      [{ id: 'instrument:synth:one', kind: 'synth' }],
      'track-1',
    )

    expect(options.some((option) => option.parameterId === parameterId)).toBe(true)
  })

  test('computes envelope value ranges with optional bounds', () => {
    const envelope: AutomationEnvelope = {
      id: 'automation-1',
      projectId: 'project-1',
      target: { kind: 'master' },
      targetKey: 'master:volume',
      parameterId: 'volume',
      enabled: true,
      points: [
        { id: 'a', timeSec: 0, value: -1, interpolation: 'linear' },
        { id: 'b', timeSec: 1, value: 2, interpolation: 'linear' },
      ],
      updatedAt: 1,
    }

    expect(automationEnvelopeValueRange(envelope, { min: 0, max: 1 })).toEqual({ min: 0, max: 1 })
  })
})

describe('manual automation override helpers', () => {
  const volumeEnvelope: AutomationEnvelope = {
    id: 'env-1',
    projectId: 'project-1',
    target: { kind: 'track', trackId: 'track-1' },
    targetKey: 'track:track-1:volume',
    parameterId: 'volume',
    enabled: true,
    points: [],
    updatedAt: 1,
  }

  const eqEnvelope: AutomationEnvelope = {
    ...volumeEnvelope,
    id: 'env-2',
    targetKey: 'track:track-1:eq.b1.gainDb',
    parameterId: 'eq.b1.gainDb',
  }

  test('adds and removes overridden target keys without mutating the source set', () => {
    const current = new Set(['track:track-1:volume'])
    const withOverride = automationTargetKeysForManualOverride(current, 'track:track-1:eq.b1.gainDb')

    expect([...current]).toEqual(['track:track-1:volume'])
    expect(withOverride.has('track:track-1:volume')).toBe(true)
    expect(withOverride.has('track:track-1:eq.b1.gainDb')).toBe(true)

    const reEnabled = automationTargetKeysAfterReEnable(withOverride, ['track:track-1:volume'])
    expect(reEnabled.has('track:track-1:volume')).toBe(false)
    expect(reEnabled.has('track:track-1:eq.b1.gainDb')).toBe(true)
  })

  test('filters overridden envelopes from scheduling without mutating envelopes', () => {
    const envelopes = [volumeEnvelope, eqEnvelope]
    const filtered = filterAutomationEnvelopesForScheduling(envelopes, new Set(['track:track-1:volume']))

    expect(filtered).toEqual([eqEnvelope])
    expect(envelopes).toEqual([volumeEnvelope, eqEnvelope])
    expect(filterAutomationEnvelopesForScheduling(envelopes, new Set())).toBe(envelopes)
  })

  test('native playback holds an overridden built-in lane but leaves a VST lane to the host', () => {
    const vstEnvelope: AutomationEnvelope = {
      ...volumeEnvelope,
      id: 'env-3',
      targetKey: 'track:track-1:vst3:plugin:7',
      parameterId: externalAutomationParameterId('plugin', 7),
    }

    const overridden = new Set([volumeEnvelope.targetKey, vstEnvelope.targetKey])

    expect(builtInOverriddenAutomationTargetKeys([volumeEnvelope, eqEnvelope, vstEnvelope], overridden))
      .toEqual(new Set([volumeEnvelope.targetKey]))
    expect(builtInOverriddenAutomationTargetKeys([volumeEnvelope], new Set())).toEqual(new Set())
    // A track is held by a VST lane only while that lane is overridden.
    expect(trackIdsWithHeldExternalLanes([volumeEnvelope, eqEnvelope, vstEnvelope], overridden)).toEqual(new Set([vstEnvelope.target.kind === 'track' ? vstEnvelope.target.trackId : '']))
    expect(trackIdsWithHeldExternalLanes([vstEnvelope], new Set())).toEqual(new Set())
    expect(trackIdsWithHeldExternalLanes([volumeEnvelope, eqEnvelope], new Set([volumeEnvelope.targetKey, eqEnvelope.targetKey]))).toEqual(new Set())
  })
})
