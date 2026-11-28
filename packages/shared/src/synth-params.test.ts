import { describe, expect, test } from 'bun:test'
import {
  SYNTH_PARAMETER_LIMITS,
  SYNTH_STATE_VERSION,
  type SynthModulationSlot,
  createDefaultSynthParams,
  mergeSynthParams,
  normalizeSynthParams,
  parseStrictSynthParams,
  serializeSynthParams,
} from './synth-params'

const emptySlot: SynthModulationSlot = { source: 'env2', destination: 'none', amount: 0 }

describe('synth parameter contract', () => {
  test('creates independent nested defaults', () => {
    const first = createDefaultSynthParams()
    const second = createDefaultSynthParams()
    first.oscillators[0].level = 0
    first.filter.envelope.attackSec = 1
    expect(second.oscillators[0].level).toBe(0.7)
    expect(second.filter.envelope.attackSec).toBe(0.005)
    expect(second.polyphony).toBe(16)
  })

  test('normalizes unknown values and clamps every numeric domain', () => {
    expect(normalizeSynthParams({
      version: 999,
      oscillators: [{ wave: 'invalid', octave: 9.5, semitone: -15.5, detuneCents: Infinity, level: -1, morph: 3 }],
      ampEnvelope: { attackSec: NaN, decaySec: 100, sustain: -1, releaseSec: Infinity },
      filter: { frequencyHz: 99999, slope: 36, resonance: -4, highpassHz: 5, keyTracking: 2, envelopeAmountOctaves: -9, envelope: { attackSec: -1 } },
      lfo: { wave: 'invalid', frequencyHz: 0, pitchCents: 1300, filterOctaves: -7, amp: 2, pan: -1 },
      gain: 2,
      pan: -2,
      polyphony: 9.5,
      retrigger: 'yes',
    })).toEqual({
      version: SYNTH_STATE_VERSION,
      oscillators: [
        { enabled: true, wave: 'sawtooth', octave: 3, semitone: -12, detuneCents: -7, level: 0, morph: 1 },
        { enabled: true, wave: 'sawtooth', octave: 0, semitone: 0, detuneCents: 7, level: 0.45, morph: 0 },
      ],
      ampEnvelope: { attackSec: 0.005, decaySec: 60, sustain: 0, releaseSec: 0.12 },
      filter: {
        enabled: true, mode: 'lowpass', slope: 12, frequencyHz: 20000, resonance: 0, highpassHz: 20, keyTracking: 1, envelopeAmountOctaves: -6,
        envelope: { attackSec: 0, decaySec: 0.15, sustain: 0, releaseSec: 0.15 },
      },
      lfo: { enabled: false, wave: 'sine', frequencyHz: 0.01, pitchCents: 1200, filterOctaves: -6, amp: 1, pan: 0, sync: false, division: 5, retrigger: true },
      noise: { enabled: false, level: 0.25 },
      gain: 1.5, pan: -1, polyphony: 10, retrigger: true, hiQuality: true,
      voiceMode: 'poly', legato: false, glideMs: 0, thickness: 0.5, spread: 0.5, strength: 0.5, drift: 0,
      modulation: [emptySlot, emptySlot, emptySlot], velocityToVolume: 1, transpose: 0, notePitchBend: true, pitchBendRange: 2,
    })
  })

  test('Shape starts at the classic wave and Hi-Quality starts on', () => {
    const defaults = createDefaultSynthParams()

    expect(defaults.oscillators.map((oscillator) => oscillator.morph)).toEqual([0, 0])
    expect(defaults.hiQuality).toBe(true)
    expect(SYNTH_PARAMETER_LIMITS.oscillatorMorph).toEqual({ min: 0, max: 1 })
    expect(mergeSynthParams(defaults, { oscillators: [{ morph: 0.4 }], hiQuality: false })).toMatchObject({ oscillators: [{ morph: 0.4 }, { morph: 0 }], hiQuality: false })
    expect(normalizeSynthParams({ hiQuality: 'no' }).hiQuality).toBe(true)
  })

  test('voice modes start as Poly with no glide or drift, clamp their domains and merge', () => {
    const defaults = createDefaultSynthParams()

    expect(defaults).toMatchObject({ voiceMode: 'poly', legato: false, glideMs: 0, drift: 0 })
    expect(normalizeSynthParams({ voiceMode: 'chord', glideMs: 99999, thickness: -1, spread: 3, strength: NaN, drift: 2 })).toMatchObject({
      voiceMode: 'poly', glideMs: 5000, thickness: 0, spread: 1, strength: 0.5, drift: 1,
    })
    expect(mergeSynthParams(defaults, { voiceMode: 'unison', strength: 0.8, legato: true })).toMatchObject({ voiceMode: 'unison', strength: 0.8, legato: true })
  })

  test('the LFO takes seven waves, sync and retrigger; the matrix takes three slots; Vel > Vol defaults to the linear response', () => {
    const defaults = createDefaultSynthParams()

    expect(defaults.lfo).toMatchObject({ wave: 'sine', sync: false, division: 5, retrigger: true })
    expect(defaults).toMatchObject({ modulation: [emptySlot, emptySlot, emptySlot], velocityToVolume: 1 })

    for (const wave of ['sine', 'triangle', 'sawUp', 'sawDown', 'square', 'sampleHold', 'wander']) {
      expect(normalizeSynthParams({ lfo: { wave } }).lfo.wave === wave).toBe(true)
    }

    expect(normalizeSynthParams({ lfo: { wave: 'sawtooth', division: 99, sync: 1 } }).lfo).toMatchObject({ wave: 'sine', division: 15, sync: false })
    expect(normalizeSynthParams({
      velocityToVolume: 4,
      modulation: [{ source: 'velocity', destination: 'lpFrequency', amount: -3 }, { source: 'pressure', destination: 'nowhere', amount: 0.5 }, 7],
    })).toMatchObject({
      velocityToVolume: 1,
      modulation: [{ source: 'velocity', destination: 'lpFrequency', amount: -1 }, { source: 'pressure', destination: 'none', amount: 0.5 }, emptySlot],
    })
    expect(mergeSynthParams(defaults, { velocityToVolume: 0.25, modulation: [undefined, { destination: 'osc2Detune', amount: 0.5 }], lfo: { sync: true, division: 2 } })).toMatchObject({
      velocityToVolume: 0.25, modulation: [emptySlot, { source: 'env2', destination: 'osc2Detune', amount: 0.5 }, emptySlot], lfo: { sync: true, division: 2, wave: 'sine' },
    })
  })

  test('Transpose, Note PB and PB Range start neutral, clamp their domains, merge, and the matrix takes the expression sources', () => {
    const defaults = createDefaultSynthParams()

    expect(defaults).toMatchObject({ transpose: 0, notePitchBend: true, pitchBendRange: 2 })
    expect(normalizeSynthParams({ transpose: 99, pitchBendRange: -3, notePitchBend: 'no' })).toMatchObject({ transpose: 48, pitchBendRange: 0, notePitchBend: true })
    expect(normalizeSynthParams({ transpose: -7.6, pitchBendRange: 12.4 })).toMatchObject({ transpose: -8, pitchBendRange: 12 })
    expect(mergeSynthParams(defaults, { transpose: -12, notePitchBend: false, pitchBendRange: 24 })).toMatchObject({ transpose: -12, notePitchBend: false, pitchBendRange: 24 })

    for (const source of ['modwheel', 'pressure', 'slide']) {
      expect(normalizeSynthParams({ modulation: [{ source, destination: 'osc1Gain', amount: 0.5 }] }).modulation[0]).toMatchObject({ source, destination: 'osc1Gain', amount: 0.5 })
    }
  })

  test('caps polyphony at the 32 voices the audio core holds, on load and on update', () => {
    expect(SYNTH_PARAMETER_LIMITS.polyphony.max).toBe(32)
    expect(normalizeSynthParams({ polyphony: 128 }).polyphony).toBe(32)
    expect(normalizeSynthParams({ polyphony: 32 }).polyphony).toBe(32)
    expect(mergeSynthParams(createDefaultSynthParams(), { polyphony: 100 }).polyphony).toBe(32)
  })

  test('migrates legacy state with equal oscillator levels and serializes v2', () => {
    const params = normalizeSynthParams({
      wave1: 'sine',
      wave2: 'square',
      gain: 0.7,
      attackMs: 20,
      releaseMs: 80,
    })

    expect(params).toMatchObject({
      version: SYNTH_STATE_VERSION,
      oscillators: [{ wave: 'sine', detuneCents: 0, level: 0.5 }, { wave: 'square', detuneCents: 0, level: 0.5 }],
      ampEnvelope: { attackSec: 0.02, decaySec: 0, sustain: 1, releaseSec: 0.08 },
      gain: 0.7,
    })
    expect(normalizeSynthParams(JSON.parse(serializeSynthParams(params)))).toEqual(params)
  })

  test('merges deep updates without dropping sibling state', () => {
    const current = createDefaultSynthParams()

    const next = mergeSynthParams(current, {
      oscillators: [{ level: 0.2 }],
      filter: { envelope: { releaseSec: 2 } },
      lfo: { frequencyHz: 7 },
      noise: { enabled: true, level: 2 },
    })

    expect(next.oscillators[0].level).toBe(0.2)
    expect(next.oscillators[1]).toEqual(current.oscillators[1])
    expect(next.filter.envelope).toEqual({ ...current.filter.envelope, releaseSec: 2 })
    expect(next.lfo).toEqual({ ...current.lfo, frequencyHz: 7 })
    expect(next.noise).toEqual({ enabled: true, level: 1 })
  })

  test('defaults missing v2 oscillator enabled state and persists disabled oscillators', () => {
    const defaults = createDefaultSynthParams()

    const oldV2State = {
      ...defaults,
      oscillators: [
        {
          wave: defaults.oscillators[0].wave,
          octave: defaults.oscillators[0].octave,
          semitone: defaults.oscillators[0].semitone,
          detuneCents: defaults.oscillators[0].detuneCents,
          level: defaults.oscillators[0].level,
        },
        {
          wave: defaults.oscillators[1].wave,
          octave: defaults.oscillators[1].octave,
          semitone: defaults.oscillators[1].semitone,
          detuneCents: defaults.oscillators[1].detuneCents,
          level: defaults.oscillators[1].level,
        },
      ],
    }

    const normalized = parseStrictSynthParams(oldV2State)
    const next = mergeSynthParams(defaults, { oscillators: [{ enabled: false }] })

    expect(normalized?.oscillators.map((oscillator) => oscillator.enabled)).toEqual([true, true])
    expect(next.oscillators[0].enabled).toBe(false)
    expect(next.oscillators[0].level).toBe(defaults.oscillators[0].level)
    expect(JSON.parse(serializeSynthParams(next)).oscillators[0].enabled).toBe(false)
  })

  test('strictly parses old v2 noise omissions and persists complete noise state', () => {
    const defaults = createDefaultSynthParams()
    const { noise: _noise, ...oldV2 } = defaults
    const parsed = parseStrictSynthParams(oldV2)
    const enabled = mergeSynthParams(defaults, { noise: { enabled: true, level: 0.6 } })

    expect(parsed?.noise).toEqual(defaults.noise)
    expect(parseStrictSynthParams({ ...defaults, noise: { enabled: true } })).toBeUndefined()
    expect(JSON.parse(serializeSynthParams(enabled)).noise).toEqual({ enabled: true, level: 0.6 })
  })
})
