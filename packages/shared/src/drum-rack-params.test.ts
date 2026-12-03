import { describe, expect, test } from 'bun:test'
import {
  assignSampleToDrumRackPad,
  createDefaultDrumRackParams,
  DRUM_RACK_FIRST_NOTE,
  DRUM_RACK_PAD_COUNT,
  findDrumRackPadByNote,
  getDrumRackPadNoteLabel,
  getMidiNoteLabel,
  INSTRUMENT_CONTRACTS,
  INSTRUMENT_PARAMS_VERSION,
  isInstrumentKind,
  migrateDrumRackParamsV3,
  migrateDrumRackParamsV4,
  normalizeDrumRackParams,
  serializeDrumRackParams,
  type DrumRackSampleAssignment,
} from './index'

describe('Drum Rack params', () => {
  test('creates 128 pads, pad i on note i, with C1 (note 36) selected', () => {
    const params = createDefaultDrumRackParams()

    expect(params.pads).toHaveLength(DRUM_RACK_PAD_COUNT)
    expect(DRUM_RACK_PAD_COUNT).toBe(128)
    expect(params.pads.every((pad, index) => pad.note === index && pad.id === `pad-${index}`)).toBe(true)
    expect(params.pads[DRUM_RACK_FIRST_NOTE]?.id).toBe('pad-36')
    expect(params.pads[127]?.note).toBe(127)
    expect(params.selectedPadId).toBe('pad-36')
  })

  test('the 16 pads before the 128-pad rack keep their notes, samples and settings through the v3 to v4 step', () => {
    const sample = { assetKey: 'kick', url: 'u', sourceKind: 'upload', source: { durationSec: 1, sampleRate: 48000, channelCount: 1 } }

    const pads = Array.from({ length: 16 }, (_, index) => {
      const pad = { id: `pad-${36 + index}`, note: 36 + index, gain: 1.5, chokeGroup: index === 6 ? 3 : 0 }

      return index === 2 ? { ...pad, sample } : pad
    })

    const stored = { interpolation: 'best', selectedPadId: 'pad-38', pads }
    const normalized = normalizeDrumRackParams(migrateDrumRackParamsV4(migrateDrumRackParamsV3(stored)))

    expect(normalized.pads).toHaveLength(128)
    expect(normalized.selectedPadId).toBe('pad-38')
    expect(normalized.interpolation).toBe('best')
    expect(normalized.pads.filter((pad) => pad.sample).map((pad) => pad.note)).toEqual([38])
    expect(normalized.pads[38]?.sample?.assetKey).toBe('kick')
    expect(normalized.pads.filter((pad) => pad.gainDb === 20 * Math.log10(1.5)).map((pad) => pad.note)).toEqual(Array.from({ length: 16 }, (_, index) => 36 + index))
    expect(normalized.pads[42]?.chokeGroup).toBe(3)
    expect(normalized.pads[35]?.gainDb).toBe(0)
    expect(migrateDrumRackParamsV3('nothing')).toBe('nothing')
  })

  test('normalizes pad values and drops invalid sample payloads', () => {
    const normalized = normalizeDrumRackParams({
      selectedPadId: 'missing',
      pads: [...Array(36).fill({}), {
        id: '',
        note: 999,
        name: '',
        gainDb: 99,
        pan: -99,
        transpose: 99,
        detuneCents: -99,
        attackMs: -5,
        decayMs: 0,
        velocityToVolume: 9,
        solo: true,
        reverse: true,
        startSec: -1,
        endSec: -2,
        mute: true,
        chokeGroup: 99, envelopeMode: 'gate',
        sample: {
          assetKey: '',
          url: 'https://example.com/kick.wav',
          sourceKind: 'upload',
          source: { durationSec: 1, sampleRate: 48000, channelCount: 2 },
        },
      }],
    })

    expect(normalized.selectedPadId).toBe('pad-36')
    expect(normalized.pads[36]).toEqual({
      id: 'pad-36',
      note: 36,
      name: undefined,
      sample: undefined,
      gainDb: 24,
      pan: -1,
      transpose: 48,
      detuneCents: -50,
      startSec: 0,
      endSec: undefined,
      mute: true,
      solo: true,
      chokeGroup: 16, envelopeMode: 'gate',
      attackMs: 0,
      holdMs: undefined,
      decayMs: 1,
      reverse: true,
      velocityToVolume: 1,
    })
  })

  test('the v4 to v5 step moves linear gain to the same level in dB', () => {
    const migrated = migrateDrumRackParamsV4({ pads: [{ gain: 1 }, { gain: 0.5 }, { gain: 2 }, { gain: 0 }, { id: 'x' }] })
    const gains = normalizeDrumRackParams(migrated).pads.slice(0, 5).map((pad) => pad.gainDb)

    expect(gains[0]).toBe(0)
    expect(gains[1]).toBeCloseTo(20 * Math.log10(0.5), 12)
    expect(gains[2]).toBeCloseTo(20 * Math.log10(2), 12)
    expect(gains[3]).toBe(-70)
    expect(gains[4]).toBe(0)
    expect(migrateDrumRackParamsV4('nothing')).toBe('nothing')
    expect(INSTRUMENT_PARAMS_VERSION['drum-rack']).toBe(5)
  })

  test('a pad plays its sample out (Trigger) unless it is set to Gate', () => {
    const normalized = normalizeDrumRackParams({ pads: [{}, { envelopeMode: 'gate' }, { envelopeMode: 'nonsense' }] })

    expect(createDefaultDrumRackParams().pads.every((pad) => pad.envelopeMode === 'trigger')).toBe(true)
    expect(normalized.pads.slice(0, 3).map((pad) => pad.envelopeMode)).toEqual(['trigger', 'gate', 'trigger'])
  })

  test('keeps canonical pad ids and notes during normalization', () => {
    const normalized = normalizeDrumRackParams({
      selectedPadId: 'duplicate',
      pads: [
        { id: 'duplicate', note: 50 },
        { id: 'duplicate', note: 50 },
      ],
    })

    expect(normalized.selectedPadId).toBe('pad-36')
    expect(normalized.pads[0]?.id).toBe('pad-0')
    expect(normalized.pads[1]?.id).toBe('pad-1')
    expect(normalized.pads[0]?.note).toBe(0)
    expect(normalized.pads[1]?.note).toBe(1)
  })

  test('preserves valid sample identity fields without audio buffers', () => {
    const normalized = normalizeDrumRackParams({
      selectedPadId: 'pad-36',
      pads: [...Array(36).fill({}), {
        id: 'kick',
        note: 36,
        name: 'Kick',
        sample: {
          assetKey: 'samples/kick.wav',
          url: 'blob:sample',
          name: 'kick.wav',
          sourceKind: 'upload',
          source: { durationSec: 0.5, sampleRate: 44100, channelCount: 1 },
        },
      }],
    })

    expect(normalized.selectedPadId).toBe('pad-36')
    expect(normalized.pads[36]?.sample).toEqual({
      assetKey: 'samples/kick.wav',
      url: 'blob:sample',
      name: 'kick.wav',
      sourceKind: 'upload',
      source: { durationSec: 0.5, sampleRate: 44100, channelCount: 1 },
    })
  })

  test('assigns sample data to a pad and selects it', () => {
    const params = createDefaultDrumRackParams()

    const updated = assignSampleToDrumRackPad(params, 'pad-37', {
      assetKey: 'samples/snare.wav',
      url: 'blob:snare',
      name: 'snare.wav',
      sourceKind: 'upload',
      source: { durationSec: 0.4, sampleRate: 44100, channelCount: 2 },
    })

    expect(updated.selectedPadId).toBe('pad-37')
    expect(updated.pads[37]?.name).toBe('snare.wav')
    expect(updated.pads[37]?.sample?.assetKey).toBe('samples/snare.wav')
  })

  test('sample assignment preserves existing sample drag identity fields', () => {
    const sample: DrumRackSampleAssignment = {
      assetKey: 'samples/kick.wav',
      url: 'blob:kick',
      name: 'kick.wav',
      sourceKind: 'upload',
      source: { durationSec: 0.5, sampleRate: 48000, channelCount: 2 },
    }

    const updated = assignSampleToDrumRackPad(createDefaultDrumRackParams(), 'pad-36', sample)

    expect(updated.pads[36]?.sample).toEqual(sample)
  })

  test('ignores sample assignment for missing pads', () => {
    const params = createDefaultDrumRackParams()

    const updated = assignSampleToDrumRackPad(params, 'missing', {
      assetKey: 'samples/snare.wav',
      url: 'blob:snare',
      name: 'snare.wav',
      sourceKind: 'upload',
      source: { durationSec: 0.4, sampleRate: 44100, channelCount: 2 },
    })

    expect(updated).toBe(params)
  })

  test('provides note helpers', () => {
    const params = createDefaultDrumRackParams()

    expect(getDrumRackPadNoteLabel(36)).toBe('C2')
    expect(getDrumRackPadNoteLabel(60)).toBe('C4')
    expect(getDrumRackPadNoteLabel(36)).toBe(getMidiNoteLabel(36))
    expect(findDrumRackPadByNote(params, 38)?.id).toBe('pad-38')
    expect(findDrumRackPadByNote(params, 99)?.id).toBe('pad-99')
    expect(findDrumRackPadByNote(params, 128)).toBeUndefined()
  })

  test('serializes through the instrument contract', () => {
    const normalized = INSTRUMENT_CONTRACTS['drum-rack'].normalizeParams({ pads: [{ gain: 99 }] })

    expect(isInstrumentKind('drum-rack')).toBe(true)
    expect(isInstrumentKind('sampler')).toBe(true)
    expect(INSTRUMENT_CONTRACTS.synth.kind).toBe('synth')
    expect(INSTRUMENT_CONTRACTS['drum-rack'].serializeParams(normalized)).toBe(serializeDrumRackParams(normalized))
  })
})
