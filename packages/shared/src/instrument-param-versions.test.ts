import { describe, expect, it, spyOn } from 'bun:test'
import { automationValuesVersionStamp, migrateAutomationPointValues } from './audio-effect-param-versions'
import { effectRowParamsVersionStamp, migrateEffectRowParams } from './effect-row-param-versions'
import { createDefaultArpeggiatorParams, normalizeArpeggiatorParams } from './effects-params'
import { arpeggiatorSequence } from './midi-arpeggiator'
import { createDefaultDrumRackParams } from './drum-rack-params'
import { createDefaultGranularParams } from './granular-params'
import {
  INSTRUMENT_PARAMS_VERSION,
  INSTRUMENT_PARAMS_VERSIONING,
  migrateInstrumentParams,
  type InstrumentParamsVersioning,
  type VersionedInstrumentKind,
} from './instrument-param-versions'
import { granularAutomationKey } from './granular-automation'
import { isJsonNumber, isJsonObject, type JsonValue } from './json-value'
import { instrumentAutomationKey } from './sampler-automation'
import { createDefaultSamplerParams, samplerFilterQFromResonance } from './sampler-params'
import { persistedProcessorSnapshotSchema } from './processor-params-schema'
import { synthResonanceForOldQ } from './synth-filter'
import { createDefaultSynthParams, normalizeSynthParams } from './synth-params'
import { synthAutomationKey } from './synth-automation'

const kinds = ['synth', 'sampler', 'drum-rack', 'granular', 'arpeggiator'] as const

const defaults: Readonly<Record<VersionedInstrumentKind, JsonValue>> = {
  synth: createDefaultSynthParams(),
  sampler: createDefaultSamplerParams(),
  'drum-rack': createDefaultDrumRackParams(),
  granular: createDefaultGranularParams(),
  arpeggiator: createDefaultArpeggiatorParams(),
}

const legacySynth = { wave1: 'square', wave2: 'sine', gain: 0.5, attackMs: 40, releaseMs: 300 }

describe('instrument parameter versions', () => {
  it('preserves Random in current params while migrating legacy v1 Random to Random Once', () => {
    expect(normalizeArpeggiatorParams({ pattern: 'random' }).pattern).toBe('random')
    expect(migrateInstrumentParams('arpeggiator', { ...createDefaultArpeggiatorParams(), pattern: 'random' }, 1))
      .toMatchObject({ pattern: 'random-once' })
    expect(migrateInstrumentParams('arpeggiator', { ...createDefaultArpeggiatorParams(), pattern: 'random' }, 2))
      .toMatchObject({ pattern: 'random' })
  })

  it('loads an unversioned saved params object of every kind as the same value', () => {
    // (An unversioned rack holds the 16-pad v1 shape, which the v4 step moves; its own tests are below.)
    for (const kind of kinds.filter((kind) => kind !== 'drum-rack')) {
      expect(migrateInstrumentParams(kind, defaults[kind], undefined)).toEqual(defaults[kind])
    }
  })

  it('stamps the current version on every instrument row type and leaves other rows alone', () => {
    const envelope = (kind: VersionedInstrumentKind) => ({ kind, instanceId: 'i', params: defaults[kind] })

    for (const kind of ['synth', 'sampler', 'drum-rack', 'granular'] as const) {
      expect(effectRowParamsVersionStamp('instrument', envelope(kind))).toEqual({ paramsVersion: INSTRUMENT_PARAMS_VERSION[kind] })
    }

    expect(effectRowParamsVersionStamp('synth', defaults.synth)).toEqual({ paramsVersion: 7 })
    expect(effectRowParamsVersionStamp('arpeggiator', defaults.arpeggiator)).toEqual({ paramsVersion: 2 })
    expect(effectRowParamsVersionStamp('reverb', {})).toEqual({ paramsVersion: 2 })
    expect(effectRowParamsVersionStamp('external', {})).toEqual({})
    expect(effectRowParamsVersionStamp('instrument', { nothing: true })).toEqual({})
  })

  it('migrates a v1 synth (wave1/attackMs morph) to the current morph, bare or inside an instrument row', () => {
    const migrated = migrateInstrumentParams('synth', legacySynth, 1)

    expect(migrated).toEqual(normalizeSynthParams(legacySynth))
    expect(isJsonObject(migrated) && migrated.version).toBe(7)
    expect(migrateInstrumentParams('synth', legacySynth, undefined)).toEqual(migrated)
    expect(migrateEffectRowParams('synth', legacySynth, undefined)).toEqual(migrated)
    expect(migrateEffectRowParams('instrument', { kind: 'synth', instanceId: 'i', params: legacySynth }, undefined)).toEqual({ kind: 'synth', instanceId: 'i', params: migrated })
  })

  it('keeps a v2 synth that was saved before versions were stamped', () => {
    const params = createDefaultSynthParams()

    expect(migrateEffectRowParams('instrument', { kind: 'synth', instanceId: 'i', params }, undefined)).toEqual({ kind: 'synth', instanceId: 'i', params })
    expect(migrateEffectRowParams('synth', params, 2)).toEqual(params)
  })

  it('migrates by the envelope kind and leaves unrelated rows untouched', () => {
    const sampler = { kind: 'sampler', instanceId: 'i', params: defaults.sampler }
    const arp = defaults.arpeggiator

    expect(migrateEffectRowParams('instrument', sampler, undefined)).toEqual(sampler)
    expect(migrateEffectRowParams('arpeggiator', arp, undefined)).toEqual(arp)
    expect(migrateEffectRowParams('external', { x: 1 }, 7)).toEqual({ x: 1 })
  })

  it('applies a test-only chain step by step and fails on a gap', () => {
    const chain: InstrumentParamsVersioning = {
      parameterValues: {},
      current: { ...INSTRUMENT_PARAMS_VERSION, sampler: 3 },
      migrations: {
        sampler: {
          1: (params) => isJsonObject(params) ? { renamed: params.oldName } : params,
          2: (params) => isJsonObject(params) ? { ...params, current: true } : params,
        },
      },
    }

    expect(migrateInstrumentParams('sampler', { oldName: 1 }, undefined, chain)).toEqual({ renamed: 1, current: true })
    expect(migrateInstrumentParams('sampler', { renamed: 1 }, 2, chain)).toEqual({ renamed: 1, current: true })
    expect(() => migrateInstrumentParams('granular', {}, 1, { ...chain, current: { ...chain.current, granular: 2 } })).toThrow('Missing granular params migration from version 1 to 2.')
  })

  it('returns params from a newer build unchanged and warns once', () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => undefined)
    const params = { fromTheFuture: true }

    expect(migrateInstrumentParams('granular', params, 99)).toBe(params)
    expect(migrateInstrumentParams('granular', params, 99)).toBe(params)
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })

  it('has a step for every version below current for every kind', () => {
    for (const kind of kinds) {
      for (let version = 1; version < INSTRUMENT_PARAMS_VERSIONING.current[kind]; version += 1) {
        expect(INSTRUMENT_PARAMS_VERSIONING.migrations[kind]?.[version]).toBeFunction()
      }
    }
  })

  it('migrates old octave counts and Random to equivalent current params', () => {
    for (let octaves = 1; octaves <= 4; octaves += 1) {
      const migrated = migrateInstrumentParams('arpeggiator', {
        enabled: true, pattern: 'random', rate: '1/16', octaves, gate: 0.8, hold: false,
      }, 1)

      expect(migrated).toMatchObject({ pattern: 'random-once', distance: 12, steps: octaves - 1, gate: 0.8, hold: false })

      if (!isJsonObject(migrated) || !isJsonNumber(migrated.distance) || !isJsonNumber(migrated.steps)) {
        throw new Error('Arpeggiator migration did not produce Distance and Steps.')
      }

      const notes = [{ pitch: 60, velocity: 1 }, { pitch: 64, velocity: 0.5 }, { pitch: 67, velocity: 0.25 }]

      const pitches = arpeggiatorSequence(notes, {
        pattern: 'up', distance: migrated.distance, steps: migrated.steps, patternOffset: 0,
      }).map((note) => note.pitch)

      expect(pitches).toEqual(Array.from({ length: octaves }, (_, octave) => [60, 64, 67].map((pitch) => pitch + octave * 12)).flat())
    }
  })
})

describe('synth v2 to v3 (Resonance, Type and HP replace the linear Q)', () => {
  const v2 = (q: number) => {
    const { resonance: _resonance, slope: _slope, highpassHz: _highpassHz, ...filter } = createDefaultSynthParams().filter

    return { ...createDefaultSynthParams(), version: 2, filter: { ...filter, q } }
  }

  it('turns a stored Q into the Resonance with the same peak and adds the 12 dB type and an off high-pass', () => {
    const migrated = migrateInstrumentParams('synth', v2(10), 2)

    expect(isJsonObject(migrated) && migrated.version).toBe(7)
    expect(isJsonObject(migrated) && isJsonObject(migrated.filter) && migrated.filter).toMatchObject({ slope: 12, highpassHz: 20 })
    expect(isJsonObject(migrated) && isJsonObject(migrated.filter) && 'q' in migrated.filter).toBe(false)
    expect(isJsonObject(migrated) && isJsonObject(migrated.filter) && migrated.filter.resonance).toBe(synthResonanceForOldQ(10))
  })

  it('reaches v3 from a legacy v1 row and from an unstamped v2 row', () => {
    expect(migrateInstrumentParams('synth', legacySynth, 1)).toEqual(normalizeSynthParams(legacySynth))
    expect(migrateInstrumentParams('synth', v2(0.7), undefined)).toEqual(createDefaultSynthParams())
  })

  it('leaves v6 params alone', () => {
    expect(migrateInstrumentParams('synth', createDefaultSynthParams(), 6)).toEqual(createDefaultSynthParams())
  })

  it('moves a Q automation lane to the same Resonance, whatever the track and instance ids', () => {
    const key = synthAutomationKey('track:1', 'inst', 'filter.q')

    expect(migrateAutomationPointValues(key, [{ value: 10 }, { value: 0.7 }], 2)).toEqual([{ value: synthResonanceForOldQ(10) }, { value: 0 }])
    expect(migrateAutomationPointValues(key, [{ value: 0.4 }], 3)).toEqual([{ value: 0.4 }])
    expect(migrateAutomationPointValues(synthAutomationKey('t', 'i', 'filter.frequency'), [{ value: 900 }], 2)).toEqual([{ value: 900 }])
  })
})

describe('synth v3 to v4 (oscillator Shape and Hi-Quality)', () => {
  const v3 = () => {
    const { hiQuality: _hiQuality, ...params } = createDefaultSynthParams()

    return { ...params, version: 3, oscillators: params.oscillators.map(({ morph: _morph, ...oscillator }) => ({ ...oscillator, wave: 'square' })) }
  }

  it('keeps every oscillator on its classic wave and turns Hi-Quality on', () => {
    const migrated = migrateInstrumentParams('synth', v3(), 3)

    expect(isJsonObject(migrated) && migrated.version).toBe(7)
    expect(isJsonObject(migrated) && migrated.hiQuality).toBe(true)
    expect(isJsonObject(migrated) && Array.isArray(migrated.oscillators) && migrated.oscillators).toMatchObject([{ wave: 'square', morph: 0 }, { wave: 'square', morph: 0 }])
  })

  it('reaches v4 from a v2 row with a stored Q', () => {
    const { resonance: _resonance, slope: _slope, highpassHz: _highpassHz, ...filter } = createDefaultSynthParams().filter
    const migrated = migrateInstrumentParams('synth', { ...v3(), version: 2, filter: { ...filter, q: 5 } }, 2)

    expect(isJsonObject(migrated) && migrated.version).toBe(7)
    expect(isJsonObject(migrated) && isJsonObject(migrated.filter) && migrated.filter.resonance).toBe(synthResonanceForOldQ(5))
  })

  it('does not touch a lane of any other parameter', () => {
    expect(migrateAutomationPointValues(synthAutomationKey('t', 'i', 'filter.frequency'), [{ value: 900 }], 3)).toEqual([{ value: 900 }])
  })
})

describe('synth v4 to v5 (voice modes)', () => {
  const v4 = () => {
    const { voiceMode: _mode, legato: _legato, glideMs: _glide, thickness: _thickness, spread: _spread, strength: _strength, drift: _drift, ...params } = createDefaultSynthParams()

    return { ...params, version: 4, polyphony: 6, retrigger: false }
  }

  it('plays a stored project as it was: Poly, no glide, no drift, the Voices and Retrig it had', () => {
    const migrated = migrateInstrumentParams('synth', v4(), 4)

    expect(migrated).toMatchObject({ version: 7, voiceMode: 'poly', legato: false, glideMs: 0, drift: 0, polyphony: 6, retrigger: false })
    expect(migrated).toEqual({ ...createDefaultSynthParams(), polyphony: 6, retrigger: false })
  })

  it('reaches v5 from a v3 row without Shape or Hi-Quality', () => {
    const { hiQuality: _hiQuality, ...params } = v4()
    const migrated = migrateInstrumentParams('synth', { ...params, version: 3, oscillators: params.oscillators.map(({ morph: _morph, ...oscillator }) => oscillator) }, 3)

    expect(migrated).toMatchObject({ version: 7, hiQuality: true, voiceMode: 'poly', drift: 0 })
  })
})

describe('synth v5 to v6 (LFO waveforms, sync, matrix and Vel > Vol)', () => {
  const v5 = () => {
    const { modulation: _modulation, velocityToVolume: _velocity, ...params } = createDefaultSynthParams()
    const { sync: _sync, division: _division, retrigger: _retrigger, ...lfo } = params.lfo

    return { ...params, version: 5, lfo: { ...lfo, enabled: true, wave: 'sawtooth', amp: 0.5, frequencyHz: 7 } }
  }

  it('keeps every old sound but the amp LFO: a rising saw is Saw Up, the LFO restarts per note at its Rate, the matrix is empty, velocity stays linear', () => {
    const migrated = migrateInstrumentParams('synth', v5(), 5)

    expect(migrated).toEqual({
      ...createDefaultSynthParams(),
      lfo: { ...createDefaultSynthParams().lfo, enabled: true, wave: 'sawUp', amp: 0.5, frequencyHz: 7, sync: false, division: 5, retrigger: true },
    })
    expect(migrated).toMatchObject({ velocityToVolume: 1, modulation: [{ destination: 'none', amount: 0 }, { destination: 'none', amount: 0 }, { destination: 'none', amount: 0 }] })
  })

  it('maps the other old LFO waves by name', () => {
    for (const wave of ['sine', 'square', 'triangle']) {
      expect(migrateInstrumentParams('synth', { ...v5(), lfo: { ...v5().lfo, wave } }, 5)).toMatchObject({ lfo: { wave } })
    }
  })

  it('reaches v6 from a v4 row', () => {
    const { voiceMode: _mode, ...params } = v5()

    expect(migrateInstrumentParams('synth', { ...params, version: 4 }, 4)).toMatchObject({ version: 7, voiceMode: 'poly', velocityToVolume: 1, lfo: { wave: 'sawUp' } })
  })
})

describe('synth v6 to v7 (Transpose, Note PB, PB Range)', () => {
  const v6 = () => {
    const { transpose: _transpose, notePitchBend: _notePitchBend, pitchBendRange: _range, ...params } = createDefaultSynthParams()

    return { ...params, version: 6, drift: 0.4, polyphony: 9 }
  }

  it('keeps every stored value and starts with no transposition, Note PB on and a 2 st range: a note without bend events sounds as before', () => {
    expect(migrateInstrumentParams('synth', v6(), 6)).toEqual({ ...createDefaultSynthParams(), drift: 0.4, polyphony: 9 })
  })

  it('keeps values a row already holds', () => {
    expect(migrateInstrumentParams('synth', { ...v6(), transpose: -5, pitchBendRange: 12, notePitchBend: false }, 6)).toMatchObject({ version: 7, transpose: -5, pitchBendRange: 12, notePitchBend: false })
  })

  it('reaches v7 from a v5 row', () => {
    const { modulation: _modulation, velocityToVolume: _velocity, ...v5 } = v6()

    expect(migrateInstrumentParams('synth', { ...v5, version: 5 }, 5)).toMatchObject({ version: 7, transpose: 0, notePitchBend: true, pitchBendRange: 2, velocityToVolume: 1 })
  })
})

describe('sampler and drum rack params v2', () => {
  const zone = (playbackMode: string) => ({ id: playbackMode, playbackMode, chokeGroup: 0 })

  it('plays one-shot zones out (Trigger) and keeps loop zones releasing at note-off (Gate)', () => {
    const migrated = migrateInstrumentParams('sampler', { version: 1, zones: [zone('one-shot'), zone('forward-loop'), zone('crossfade-loop')] }, 1)

    expect(migrated).toMatchObject({
      version: 4,
      interpolation: 'good',
      zones: [{ envelopeMode: 'trigger' }, { envelopeMode: 'gate' }, { envelopeMode: 'gate' }],
    })
  })

  it('keeps an envelope mode a row already holds', () => {
    expect(migrateInstrumentParams('sampler', { version: 1, zones: [{ ...zone('one-shot'), envelopeMode: 'gate' }] }, 1)).toMatchObject({ zones: [{ envelopeMode: 'gate' }] })
    expect(migrateInstrumentParams('drum-rack', { pads: [{ id: 'a', envelopeMode: 'gate' }] }, 1)).toMatchObject({ pads: expect.arrayContaining([{ id: 'a', envelopeMode: 'gate' }]) })
  })

  it('makes every drum pad Trigger', () => {
    const migrated = migrateInstrumentParams('drum-rack', { pads: [{ id: 'a' }, { id: 'b' }], selectedPadId: 'a' }, 1)

    expect(migrated).toMatchObject({ interpolation: 'good', selectedPadId: 'a' })
    expect(isJsonObject(migrated) && Array.isArray(migrated.pads) && migrated.pads.slice(36)).toEqual([{ envelopeMode: 'trigger', id: 'a' }, { envelopeMode: 'trigger', id: 'b' }])
  })

  it('passes params it cannot read through', () => {
    expect(migrateInstrumentParams('sampler', 'nothing', 1)).toBe('nothing')
    expect(migrateInstrumentParams('drum-rack', { pads: 3 }, 1)).toEqual({ interpolation: 'good', pads: 3 })
  })
})

describe('sampler and drum rack params v3 (Interpolation)', () => {
  it('reads a v2 sampler or rack with Good, the new default', () => {
    expect(migrateInstrumentParams('sampler', { version: 2, zones: [] }, 2)).toEqual({
      version: 4,
      interpolation: 'good',
      playback: 'classic',
      filterResonance: Math.log(0.7071 / 0.5) / Math.log(60),
      filterEnabled: true,
      zones: [],
    })
    expect(migrateInstrumentParams('drum-rack', { pads: [] }, 2)).toMatchObject({ interpolation: 'good' })
  })

  it('keeps a choice a row already holds', () => {
    expect(migrateInstrumentParams('sampler', { version: 2, interpolation: 'best', zones: [] }, 2)).toMatchObject({ interpolation: 'best' })
    expect(migrateInstrumentParams('drum-rack', { interpolation: 'normal', pads: [] }, 2)).toMatchObject({ interpolation: 'normal' })
  })
})

describe('sampler params v4 (playback, filter resonance, and filter enable)', () => {
  it('migrates v3 Q and removes cachePolicy without changing the filter sound', () => {
    const migrated = migrateInstrumentParams('sampler', {
      version: 3,
      zones: [],
      filterQ: 0.7,
      cachePolicy: 'lazy',
      polyphony: 24,
    }, 3)

    const resonance = Math.log(0.7 / 0.5) / Math.log(60)

    expect(INSTRUMENT_PARAMS_VERSION.sampler).toBe(4)
    expect(migrated).toMatchObject({
      version: 4,
      playback: 'classic',
      filterResonance: resonance,
      filterEnabled: true,
      polyphony: 24,
    })
    expect(migrated).not.toHaveProperty('filterQ')
    expect(migrated).not.toHaveProperty('cachePolicy')
    expect(isJsonObject(migrated) && isJsonNumber(migrated.filterResonance) ? samplerFilterQFromResonance(migrated.filterResonance) : undefined).toBeCloseTo(0.7, 12)
    expect(migrateAutomationPointValues(
      instrumentAutomationKey('track', 'sampler', 'filter.q'),
      [{ value: 0.7 }],
      3,
    )).toEqual([{ value: resonance }])
  })

  it('migrates a stored v3 sampler before the strict persisted-row schema sees it', () => {
    const v3Row = {
      kind: 'sampler',
      instanceId: 'sampler:old',
      params: { ...createDefaultSamplerParams(), version: 3, filterQ: 0.7, cachePolicy: 'lazy' },
    }

    expect(persistedProcessorSnapshotSchema.safeParse({ kind: 'instrument', params: v3Row }).success).toBe(false)

    const migrated = migrateEffectRowParams('instrument', v3Row, 3)

    expect(migrated).not.toBeNull()
    expect(persistedProcessorSnapshotSchema.safeParse({
      kind: 'instrument',
      params: migrated,
    }).success).toBe(true)
  })

  it('always starts a migrated sampler in Classic with its filter enabled', () => {
    expect(migrateInstrumentParams('sampler', {
      version: 3,
      zones: [],
      playback: 'one-shot',
      filterResonance: 0.4,
      filterEnabled: false,
    }, 3)).toMatchObject({
      version: 4,
      playback: 'classic',
      filterEnabled: true,
    })
  })
})

describe('drum rack params v4 (128 pads)', () => {
  it('moves the 16 stored pads onto their notes', () => {
    const pads = Array.from({ length: 16 }, (_, index) => ({ id: `pad-${36 + index}`, note: 36 + index, gain: 0.5 }))
    const migrated = migrateInstrumentParams('drum-rack', { interpolation: 'good', selectedPadId: 'pad-40', pads }, 3)

    expect(migrated).toMatchObject({ selectedPadId: 'pad-40', interpolation: 'good' })
    expect(isJsonObject(migrated) && Array.isArray(migrated.pads) && migrated.pads.length).toBe(52)
    expect(isJsonObject(migrated) && Array.isArray(migrated.pads) && migrated.pads.slice(36)).toEqual(pads.map(({ gain, ...pad }) => ({ ...pad, gainDb: 20 * Math.log10(gain) })))
  })
})

describe('drum rack params v5 (dB gain)', () => {
  it('is the current version and replaces a pad\'s linear gain with dB', () => {
    expect(INSTRUMENT_PARAMS_VERSION['drum-rack']).toBe(5)
    expect(migrateInstrumentParams('drum-rack', { pads: [{ id: 'a', gain: 1 }] }, 4)).toEqual({ pads: [{ id: 'a', gainDb: 0 }] })
  })
})

describe('instrument automation value versions', () => {
  const lanes = [
    ['synth', synthAutomationKey('t', 'i', 'output.gain'), 7],
    ['sampler', instrumentAutomationKey('t', 'i', 'output.gain'), 4],
    ['granular', granularAutomationKey('t', 'i', 'position'), 3],
  ] as const

  it('stamps instrument lanes with the version of their instrument', () => {
    for (const [, parameterId, version] of lanes) expect(automationValuesVersionStamp(parameterId)).toEqual({ valuesVersion: version })
    expect(automationValuesVersionStamp('volume')).toEqual({})
  })

  it('passes instrument lane values through today, stamped or not', () => {
    const points = [{ value: 0.25 }, { value: 0.75 }]

    for (const [, parameterId] of lanes) {
      expect(migrateAutomationPointValues(parameterId, points, undefined)).toEqual(points)
      expect(migrateAutomationPointValues(parameterId, points, 1)).toEqual(points)
    }
  })
})
