import { expect, test } from 'bun:test'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import {
  audioCoreContractVersion,
  audioCoreMaxProcessorParameterTargets,
  decodeAudioCoreProcessorStateEnvelope,
  decodeAudioCoreWireEnvelope,
  encodeAudioCoreProcessorStateEnvelope,
  encodeEqProcessorState,
  encodeChorusProcessorState,
  encodeCompressorProcessorState,
  encodeDelayProcessorState,
  encodeEnsembleProcessorState,
  encodeFlangerProcessorState,
  encodeGateProcessorState,
  encodeLimiterProcessorState,
  encodeLoFiProcessorState,
  encodePhaserProcessorState,
  encodeReverbProcessorState,
  encodeSaturatorProcessorState,
  encodeSpectralProcessorState,
  encodeTremoloProcessorState,
  encodeAudioCoreWireEnvelope,
  encodeAudioCoreInstrumentState,
  type AudioAssetRef,
  type AudioCoreProcessorStateEnvelope,
  type DelayModulationProcessorState,
  isAudioAssetRef,
  isPlanarPcmForAsset,
  isAudioCoreGranularState,
  isAudioCoreSamplerInstrumentState,
  isAudioCoreDrumRackState,
  isAudioCoreSynthState,
  isUtilityProcessorContract,
  synthParameterRegistry,
} from './index'
import {
  portableGraphContractHash,
  portableGraphContractSchemaJson,
  processorContractHash,
  processorContractSchemaJson,
  processorRegistry,
  utilityParameterMetadata,
} from './generated/processor-contract-metadata'

const repositoryRoot = resolve(import.meta.dir, '../../..')

test('every native processor parameter target value is unique', async () => {
  const header = await readFile(resolve(repositoryRoot, 'native/audio-core/include/daw/audio_core.h'), 'utf8')
  const targets = [...header.matchAll(/^\s*(DAW_AUDIO_PROCESSOR_PARAMETER_[A-Z0-9_]+)\s*=\s*(\d+)/gm)].map(([, name, value]) => ({ name, value }))
  const byValue = Map.groupBy(targets, (target) => target.value)

  expect(targets.length).toBeGreaterThan(100)
  expect([...byValue.values()].flatMap((group) => group.length > 1 ? [group.map((target) => target.name)] : [])).toEqual([])
})

test('generated processor contract artifacts are current and hash-identical', async () => {
  const output = Bun.spawnSync({
    cmd: ['bun', 'packages/audio-core-contract/scripts/generate-contract.ts', '--check'],
    cwd: repositoryRoot,
    stderr: 'pipe',
  })

  expect(output.exitCode).toBe(0)
  const header = await readFile(resolve(repositoryRoot, 'native/audio-core/generated/processor_contract_generated.h'), 'utf8')
  expect(header).toContain(processorContractHash)
  expect(new Bun.CryptoHasher('sha256').update(processorContractSchemaJson).digest('hex')).toBe(processorContractHash)
  expect(new Bun.CryptoHasher('sha256').update(portableGraphContractSchemaJson).digest('hex')).toBe(portableGraphContractHash)
})

test('utility processor contract accepts only the versioned canonical shape', () => {
  const contract = {
    version: 1 as const,
    kind: 'utility',
    state: {
      enabled: true,
      gainDb: 0,
      phaseLeft: false,
      phaseRight: false,
      inputMode: 'stereo',
      balance: 0,
      width: 1,
      matrix: 'stereo',
      channelMode: 'both',
      dcBlock: false,
      mute: false,
      widthMode: 'stereo',
      midSide: 0,
      bassMono: false,
      bassMonoHz: 120,
      bassMonoAudition: false,
    },
  }

  expect(isUtilityProcessorContract(contract)).toBe(true)
  expect(isUtilityProcessorContract({ ...contract, kind: 'gate' })).toBe(false)
  expect(isUtilityProcessorContract({ ...contract, unexpected: true })).toBe(false)
})

test('granular instrument contract bounds immutable assets and grain state', () => {
  const state = {
    version: audioCoreContractVersion,
    kind: 'granular',
    voiceCapacity: 4,
    outputLayout: 'stereo',
    parameterTargets: [],
    assetId: 'asset:7',
    seed: 77,
    maxGrains: 64,
    'shape': 0.5,
    freeze: true,
    grainSizeMs: 80,
    densityHz: 12,
    position: 0.5,
    spray: 0.1,
    pitchSemitones: 0,
    reverseProbability: 0,
    stereoSpread: 0.5,
  }

  expect(isAudioCoreGranularState(state)).toBe(true)
  expect(isAudioCoreGranularState({ ...state, maxGrains: 129 })).toBe(false)
  expect(isAudioCoreGranularState({ ...state, seed: 0 })).toBe(false)
  expect(isAudioCoreGranularState({ ...state, densityHz: Number.NaN })).toBe(false)
})

test('sample instrument codecs resolve asset identities only at the ABI boundary', () => {
  const base = {
    version: 1 as const,
    voiceCapacity: 4,
    outputLayout: 'stereo' as const,
    ampAttackMs: 1,
    ampDecayMs: 10,
    ampSustain: 1,
    ampReleaseMs: 20,
    filterEnabled: true,
    filterMode: 'lowpass' as const,
    filterCutoffHz: 20_000,
    filterResonance: 0.707,
    filterEnvelopeAmount: 0,
    filterAttackMs: 1,
    filterDecayMs: 10,
    filterSustain: 0,
    filterReleaseMs: 20,
    lfoEnabled: false,
    lfoRateHz: 5,
    lfoPitchCents: 0,
    lfoFilterHz: 0,
    lfoAmplitude: 0,
    lfoPan: 0,
    retrigger: true,
    interpolation: 'good',
    zones: [{
      assetId: 'asset:1', keyLow: 36, keyHigh: 60, velocityLow: 1, velocityHigh: 127, rootNote: 48,
      tuneCents: 0, gain: 1, pan: 0, roundRobinGroup: 1, roundRobinIndex: 0, playbackMode: 'forward-loop' as const,
      startFrame: 0, endFrame: 128, loopStartFrame: 8, loopEndFrame: 120, crossfadeFrameCount: 0, chokeGroup: 2, envelopeMode: 'gate' as const,
    }],
  }

  const state = { ...base, kind: 'sampler' as const, parameterTargets: [] }

  expect(isAudioCoreSamplerInstrumentState(state)).toBe(true)
  expect(isAudioCoreDrumRackState({ ...base, kind: 'drum-rack', zones: [{ ...base.zones[0], keyHigh: 36, roundRobinGroup: 0 }] })).toBe(true)
  expect(isAudioCoreDrumRackState({ ...base, kind: 'drum-rack' })).toBe(false)
  // A rack holds a pad on each of the 128 notes; a Sampler stays at 32 zones.
  const padZones = (count: number) => Array.from({ length: count }, (_, note) => ({ ...base.zones[0], keyLow: note % 128, keyHigh: note % 128, roundRobinGroup: 0 }))
  expect(isAudioCoreDrumRackState({ ...base, kind: 'drum-rack', zones: padZones(128) })).toBe(true)
  expect(isAudioCoreDrumRackState({ ...base, kind: 'drum-rack', zones: padZones(129) })).toBe(false)
  expect(isAudioCoreSamplerInstrumentState({ ...state, zones: padZones(32) })).toBe(true)
  expect(isAudioCoreSamplerInstrumentState({ ...state, zones: padZones(33) })).toBe(false)
  const binary = encodeAudioCoreInstrumentState(state, (assetId) => assetId === 'asset:1' ? 0x100000001n : 0n)
  expect(binary.state.byteLength).toBe(92)
  expect(new DataView(binary.state.buffer).getUint32(88, true)).toBe(1)
  expect(binary.zones?.byteLength).toBe(104)

  if (!binary.zones) throw new Error('Sampler state did not encode zones.')
  expect(new DataView(binary.zones.buffer).getBigUint64(0, true)).toBe(0x100000001n)
})

test('writes a zone envelope mode at byte 76 and accepts Trigger on one-shot zones only', () => {
  const zone = {
    assetId: 'asset:1', keyLow: 36, keyHigh: 36, velocityLow: 1, velocityHigh: 127, rootNote: 36,
    tuneCents: 0, gain: 1, pan: 0, roundRobinGroup: 0, roundRobinIndex: 0, playbackMode: 'one-shot' as const,
    startFrame: 0, endFrame: 128, loopStartFrame: 0, loopEndFrame: 0, crossfadeFrameCount: 0, chokeGroup: 0,
  }

  const sampler = (zones: readonly (typeof zone & { envelopeMode: 'trigger' | 'gate' } | { playbackMode: 'forward-loop'; loopEndFrame: number; envelopeMode: 'trigger' | 'gate' })[]) => ({
    version: 1 as const, kind: 'sampler' as const, voiceCapacity: 1, outputLayout: 'stereo' as const, parameterTargets: [],
    ampAttackMs: 0, ampDecayMs: 0, ampSustain: 1, ampReleaseMs: 0, filterEnabled: false, filterMode: 'lowpass' as const,
    filterCutoffHz: 20000, filterResonance: 0.7, filterEnvelopeAmount: 0, filterAttackMs: 0, filterDecayMs: 0, filterSustain: 1,
    filterReleaseMs: 0, lfoEnabled: false, lfoRateHz: 1, lfoPitchCents: 0, lfoFilterHz: 0, lfoAmplitude: 0, lfoPan: 0,
    retrigger: true, interpolation: 'good' as const, zones: zones.map((entry) => ({ ...zone, ...entry })),
  })

  const trigger = sampler([{ ...zone, envelopeMode: 'trigger' }])
  const gate = sampler([{ ...zone, envelopeMode: 'gate' }])
  const read = (state: typeof trigger) => new DataView((encodeAudioCoreInstrumentState(state, () => 1n).zones ?? new Uint8Array(0)).buffer).getUint32(76, true)

  expect([read(trigger), read(gate)]).toEqual([1, 0])
  expect(isAudioCoreSamplerInstrumentState(trigger)).toBe(true)
  expect(isAudioCoreSamplerInstrumentState(sampler([{ playbackMode: 'forward-loop', loopEndFrame: 128, envelopeMode: 'trigger' }]))).toBe(false)
  expect(isAudioCoreSamplerInstrumentState(sampler([{ playbackMode: 'forward-loop', loopEndFrame: 128, envelopeMode: 'gate' }]))).toBe(true)
})

test('accepts the shared minimum filter resonance and rejects values below it', () => {
  const state = {
    version: 1 as const,
    kind: 'sampler' as const,
    voiceCapacity: 1,
    outputLayout: 'stereo' as const,
    parameterTargets: [],
    ampAttackMs: 0,
    ampDecayMs: 0,
    ampSustain: 1,
    ampReleaseMs: 0,
    filterEnabled: true,
    filterMode: 'lowpass' as const,
    filterCutoffHz: 20,
    filterResonance: 0.0001,
    filterEnvelopeAmount: 0,
    filterAttackMs: 0,
    filterDecayMs: 0,
    filterSustain: 1,
    filterReleaseMs: 0,
    lfoEnabled: false,
    lfoRateHz: 0.01,
    lfoPitchCents: 0,
    lfoFilterHz: 0,
    lfoAmplitude: 0,
    lfoPan: 0,
    retrigger: true,
    interpolation: 'good',
    zones: [],
  }

  expect(isAudioCoreSamplerInstrumentState(state)).toBe(true)
  expect(isAudioCoreSamplerInstrumentState({ ...state, filterResonance: 0.00009 })).toBe(false)
})

test('empty sampled instrument states use silent portable sentinels', () => {
  const base = {
    version: 1 as const,
    voiceCapacity: 4,
    outputLayout: 'stereo' as const,
    ampAttackMs: 1,
    ampDecayMs: 10,
    ampSustain: 1,
    ampReleaseMs: 20,
    filterEnabled: true,
    filterMode: 'lowpass' as const,
    filterCutoffHz: 20_000,
    filterResonance: 0.707,
    filterEnvelopeAmount: 0,
    filterAttackMs: 1,
    filterDecayMs: 10,
    filterSustain: 0,
    filterReleaseMs: 20,
    lfoEnabled: false,
    lfoRateHz: 5,
    lfoPitchCents: 0,
    lfoFilterHz: 0,
    lfoAmplitude: 0,
    lfoPan: 0,
    retrigger: true,
    interpolation: 'good',
    zones: [],
  }

  const sampler = { ...base, kind: 'sampler' as const, parameterTargets: [] }
  const drums = { ...base, kind: 'drum-rack' as const }
  expect(isAudioCoreSamplerInstrumentState(sampler)).toBe(true)
  expect(isAudioCoreDrumRackState(drums)).toBe(true)
  expect(encodeAudioCoreInstrumentState(sampler, () => {
    throw new Error('empty sampler should not resolve an asset')
  }).zones?.byteLength).toBe(0)
  expect(encodeAudioCoreInstrumentState(drums, () => {
    throw new Error('empty drum rack should not resolve an asset')
  }).zones?.byteLength).toBe(0)

  const granular = {
    version: 1 as const,
    kind: 'granular' as const,
    voiceCapacity: 2,
    outputLayout: 'stereo' as const,
    parameterTargets: [],
    assetId: '',
    seed: 1,
    maxGrains: 2,
    'shape': 0.5,
    freeze: false,
    grainSizeMs: 5,
    densityHz: 1,
    position: 0,
    spray: 0,
    pitchSemitones: 0,
    reverseProbability: 0,
    stereoSpread: 0,
  }

  expect(isAudioCoreGranularState(granular)).toBe(true)

  const binary = encodeAudioCoreInstrumentState(granular, () => {
    throw new Error('empty granular should not resolve an asset')
  })

  expect(new DataView(binary.state.buffer).getBigUint64(4, true)).toBe(0n)
})

test('synth instrument codec emits the fixed native default profile', () => {
  const binary = encodeAudioCoreInstrumentState({
    version: 1,
    kind: 'synth',
    voiceCapacity: 2,
    outputLayout: 'stereo',
    ampReleaseMs: 60_000,
    parameterTargets: [{ id: 'synth.outputGain', target: 1 }],
  }, () => 0n)

  expect(binary.state.byteLength).toBe(272)
  const view = new DataView(binary.state.buffer)
  expect(view.getUint32(0, true)).toBe(1)
  expect(view.getFloat32(72, true)).toBe(20_000)
  expect(view.getFloat32(116, true)).toBe(60_000)
  expect(view.getFloat32(148, true)).toBe(1)
  expect([view.getFloat32(164, true), view.getFloat32(168, true), view.getUint32(172, true)]).toEqual([0, 0, 0])
  // The words of the S7 and S9 fields: an LFO that restarts per note and Vel > Vol at 100% are the zero words.
  expect(Array.from({ length: 13 }, (_, index) => view.getUint32(208 + index * 4, true))).toEqual(Array.from({ length: 13 }, () => 0))
  // And the S8 words: a 2 st PB Range with Note PB on and no transposition, the sound of a note without bend events.
  expect([view.getFloat32(260, true), view.getUint32(264, true), view.getFloat32(268, true)]).toEqual([2, 1, 0])
})

test('synth instrument codec carries PB Range, Note PB and Transpose in its last 12 bytes, and the new matrix sources', () => {
  const binary = encodeAudioCoreInstrumentState({
    version: 1,
    kind: 'synth',
    voiceCapacity: 2,
    outputLayout: 'stereo',
    pitchBendRange: 12, notePitchBend: false, transpose: -7,
    modulation: [{ source: 4, destination: 6, amount: 1 }, { source: 5, destination: 2, amount: -0.5 }, { source: 6, destination: 10, amount: 0.75 }],
    parameterTargets: [],
  }, () => 0n)

  const view = new DataView(binary.state.buffer)
  expect([view.getFloat32(260, true), view.getUint32(264, true), view.getFloat32(268, true)]).toEqual([12, 0, -7])
  expect([224, 228, 232].map(offset => view.getUint32(offset, true))).toEqual([4, 5, 6])
})

test('synth instrument codec carries the LFO sync, retrigger, Vel > Vol and the three matrix slots in its last 52 bytes', () => {
  const binary = encodeAudioCoreInstrumentState({
    version: 1,
    kind: 'synth',
    voiceCapacity: 2,
    outputLayout: 'stereo',
    lfoWaveform: 6, lfoSync: true, lfoDivision: 9, lfoRetrigger: false, velocityToVolume: 0.25,
    modulation: [{ source: 3, destination: 6, amount: 1 }, { source: 1, destination: 9, amount: -0.5 }, { source: 2, destination: 10, amount: 0.75 }],
    parameterTargets: [],
  }, () => 0n)

  const view = new DataView(binary.state.buffer)
  expect(view.getUint32(124, true)).toBe(6)
  expect([208, 212, 216].map(offset => view.getUint32(offset, true))).toEqual([1, 9, 1])
  expect(view.getFloat32(220, true)).toBe(0.75) // the core's word is the part of the level velocity does not move
  expect([224, 228, 232, 236, 240, 244].map(offset => view.getUint32(offset, true))).toEqual([3, 1, 2, 6, 9, 10])
  expect([248, 252, 256].map(offset => view.getFloat32(offset, true))).toEqual([1, -0.5, 0.75])
})

test('synth instrument codec carries each oscillator Shape and Hi-Quality in its last three words', () => {
  const oscillator = { enabled: true, waveform: 1 as const, level: 0.5, octave: 0, semitone: 0, detuneCents: 0 }

  const binary = encodeAudioCoreInstrumentState({
    version: 1,
    kind: 'synth',
    voiceCapacity: 2,
    outputLayout: 'stereo',
    oscillators: [{ ...oscillator, morph: 0.25 }, { ...oscillator, morph: 1 }],
    hiQuality: true,
    voiceMode: 3, legato: true, retrigger: false, glideMs: 120, thickness: 0.25, spread: 0.75, strength: 0.5, drift: 0.5,
    noiseEnabled: false, noiseLevel: 0, filterEnabled: false, filterMode: 0, filterSlope: 0, filterCutoffHz: 4000, filterResonance: 0, filterHighpassHz: 20,
    filterKeyTracking: 0, filterEnvelopeAmountOctaves: 0, filterAttackMs: 0, filterDecayMs: 0, filterSustain: 1, filterReleaseMs: 0,
    ampAttackMs: 0, ampDecayMs: 0, ampSustain: 0.8, ampReleaseMs: 1, lfoEnabled: false, lfoWaveform: 0, lfoRateHz: 1,
    lfoPitchCents: 0, lfoFilterOctaves: 0, lfoAmplitude: 0, lfoPan: 0, outputGain: 0.8, outputPan: 0,
    lfoSync: false, lfoDivision: 5, lfoRetrigger: true, velocityToVolume: 1, pitchBendRange: 2, notePitchBend: true, transpose: 0,
    modulation: [{ source: 0, destination: 0, amount: 0 }, { source: 0, destination: 0, amount: 0 }, { source: 0, destination: 0, amount: 0 }],
    parameterTargets: [],
  }, () => 0n)

  const view = new DataView(binary.state.buffer)
  expect([view.getFloat32(164, true), view.getFloat32(168, true), view.getUint32(172, true)]).toEqual([0.25, 1, 1])
  expect([176, 180, 184].map(offset => view.getUint32(offset, true))).toEqual([3, 1, 1])
  expect([188, 192, 196, 200, 204].map(offset => view.getFloat32(offset, true))).toEqual([120, 0.25, 0.75, 0.5, 0.5])
})

test('utility parameter metadata matches the supported worklet AudioParams', () => {
  expect(utilityParameterMetadata).toEqual([
    { id: 'gainDb', defaultValue: 0, minValue: -70, maxValue: 35 },
    { id: 'balance', defaultValue: 0, minValue: -1, maxValue: 1 },
    { id: 'width', defaultValue: 1, minValue: 0, maxValue: 2 },
    { id: 'midSide', defaultValue: 0, minValue: -1, maxValue: 1 },
    { id: 'bassMonoHz', defaultValue: 120, minValue: 50, maxValue: 500 },
  ])
})

test('processor registry preserves stable portable processor ids', () => {
  expect(processorRegistry).toEqual([
    expect.objectContaining({ name: 'utility', id: 1, schemaVersion: 2, stateBytes: 64, tombstone: false }),
    expect.objectContaining({ name: 'saturator', id: 2, schemaVersion: 2, stateBytes: 60, tombstone: false }),
    expect.objectContaining({ name: 'eq', id: 3, schemaVersion: 2, stateBytes: 408, tombstone: false }),
    expect.objectContaining({ name: 'chorus', id: 4, schemaVersion: 2, stateBytes: 52 }),
    expect.objectContaining({ name: 'flanger', id: 5, schemaVersion: 2, stateBytes: 52 }),
    expect.objectContaining({ name: 'phaser', id: 6, schemaVersion: 2, stateBytes: 56 }),
    expect.objectContaining({ name: 'tremolo', id: 7, schemaVersion: 2, stateBytes: 40 }),
    expect.objectContaining({ name: 'autopan', id: 8, schemaVersion: 2, stateBytes: 40 }),
    expect.objectContaining({ name: 'ensemble', id: 9, schemaVersion: 2, stateBytes: 56 }),
    expect.objectContaining({ name: 'gate', id: 10, schemaVersion: 2, stateBytes: 76 }),
    expect.objectContaining({ name: 'compressor', id: 11, schemaVersion: 2, stateBytes: 76 }),
    expect.objectContaining({ name: 'limiter', id: 12, schemaVersion: 2, stateBytes: 28 }),
    expect.objectContaining({ name: 'delay', id: 13, schemaVersion: 2, stateBytes: 80 }),
    expect.objectContaining({ name: 'reverb', id: 14, schemaVersion: 2, stateBytes: 124 }),
    expect.objectContaining({ name: 'spectral', id: 15, schemaVersion: 2, stateBytes: 64 }),
    expect.objectContaining({ name: 'autofilter', id: 16, schemaVersion: 1, stateBytes: 92, tombstone: false }),
    expect.objectContaining({ name: 'lofi', id: 17, stateBytes: 52, schemaVersion: 3, tombstone: false }),
  ])
})

test('dynamics codecs preserve portable little-endian state layouts', () => {
  const gate = encodeGateProcessorState({
    enabled: true, mode: 'expander', thresholdDb: -40, ratio: 4, attackMs: 1, holdMs: 20, releaseMs: 120,
    hysteresisDb: 6, rangeDb: -80, lookaheadMs: 10, detector: 'rms', link: 1, flip: true,
    sidechain: { enabled: true, filterType: 'bandpass', frequencyHz: 80, q: 0.707, gainDb: -6, mix: 0.5 },
  })

  expect(gate.byteLength).toBe(76)
  expect(new DataView(gate.buffer).getUint32(4, true)).toBe(1)
  expect(new DataView(gate.buffer).getFloat32(36, true)).toBe(10)
  expect(new DataView(gate.buffer).getUint32(60, true)).toBe(1)
  expect(new DataView(gate.buffer).getUint32(64, true)).toBe(2)
  expect(new DataView(gate.buffer).getFloat32(68, true)).toBe(-6)
  expect(new DataView(gate.buffer).getFloat32(72, true)).toBe(0.5)

  const compressor = encodeCompressorProcessorState({
    enabled: true, thresholdDb: -24, ratio: 4, attackMs: 10, releaseMs: 120, autoRelease: true,
    makeupDb: 0, outputDb: 0, dryWet: 1, kneeDb: 6, lookaheadMs: 10, autoMakeup: true, detectorMode: 'rms',
    dynamicsMode: 'compress', envelopeCurve: 'log',
    sidechain: { enabled: true, filterType: 'bandpass', frequencyHz: 120, q: 0.707 },
  })

  expect(compressor.byteLength).toBe(76)
  expect(new DataView(compressor.buffer).getUint32(60, true)).toBe(2)
  expect(new DataView(compressor.buffer).getFloat32(40, true)).toBe(10)
  expect(new DataView(compressor.buffer).getUint32(72, true)).toBe(1)
  expect(encodeLimiterProcessorState({ enabled: true, gainDb: 0, ceilingDbtp: -1, releaseMs: 100, autoRelease: false, lookaheadMs: 6, link: 1 }).byteLength).toBe(28)
})

test('modulation codecs preserve the native little-endian state layouts', () => {
  const delayModulation = {
    enabled: true, mode: 'vintage', waveform: 'wander', safeBass: true, delayMs: 12, depthMs: 4, rateHz: 0.8, feedback: 0.1, stereoPhase: 0.25,
    mix: 0.35, safeBassHz: 150, width: 1.5, outputDb: -3,
  } satisfies DelayModulationProcessorState

  const chorus = new DataView(encodeChorusProcessorState(delayModulation).buffer)

  expect(chorus.byteLength).toBe(52)
  expect(chorus.getFloat32(4, true)).toBeCloseTo(12)
  expect(chorus.getFloat32(24, true)).toBeCloseTo(0.35)
  expect([chorus.getUint32(28, true), chorus.getUint32(32, true), chorus.getUint32(36, true)]).toEqual([2, 6, 1])
  expect([chorus.getFloat32(40, true), chorus.getFloat32(44, true), chorus.getFloat32(48, true)]).toEqual([150, 1.5, -3])
  // Flanger modes number from 0 (the kernel offsets them past the Chorus modes).
  expect(new DataView(encodeFlangerProcessorState({ ...delayModulation, mode: 'throughZero' }).buffer).getUint32(28, true)).toBe(1)
  expect(new DataView(encodeFlangerProcessorState({ ...delayModulation, mode: 'flanger' }).buffer).getUint32(28, true)).toBe(0)

  const phaser = new DataView(encodePhaserProcessorState({
    enabled: true, stages: 6, waveform: 'square', safeBass: true, centerHz: 1000, depthOctaves: 3, rateHz: 0.3, feedback: 0.3, stereoPhase: 0.5,
    mix: 0.5, spreadOctaves: 2, blend: 0.4, safeBassHz: 120, outputDb: 2,
  }).buffer)

  expect(phaser.byteLength).toBe(56)
  expect(phaser.getUint32(4, true)).toBe(6)
  expect([phaser.getUint32(32, true), phaser.getUint32(36, true)]).toEqual([4, 1])
  expect([phaser.getFloat32(40, true), phaser.getFloat32(44, true), phaser.getFloat32(48, true), phaser.getFloat32(52, true)])
    .toEqual([2, expect.closeTo(0.4, 5), 120, 2])

  const tremolo = new DataView(encodeTremoloProcessorState({
    enabled: true, waveform: 'sawUp', sync: true, division: 7, invert: true, rateHz: 4, depth: 0.5, ['morph']: 0.5, phase: 0.25, stereoPhase: -0.25,
  }).buffer)

  expect(tremolo.byteLength).toBe(40)
  expect([tremolo.getUint32(4, true), tremolo.getUint32(24, true), tremolo.getUint32(28, true), tremolo.getUint32(32, true)]).toEqual([3, 1, 7, 1])
  expect([tremolo.getFloat32(20, true), tremolo.getFloat32(36, true)]).toEqual([0.25, -0.25])

  const ensemble = new DataView(encodeEnsembleProcessorState({
    enabled: true, voices: 3, waveform: 'triangle', safeBass: false, delayMs: 18, depthMs: 6, rateHz: 0.6, spread: 1, mix: 0.5,
    fastDepthMs: 1, fastRateHz: 7, safeBassHz: 100, width: 1, outputDb: 0,
  }).buffer)

  expect(ensemble.byteLength).toBe(56)
  expect([ensemble.getUint32(28, true), ensemble.getUint32(32, true)]).toEqual([1, 0])
  expect([ensemble.getFloat32(36, true), ensemble.getFloat32(40, true), ensemble.getFloat32(44, true), ensemble.getFloat32(48, true), ensemble.getFloat32(52, true)])
    .toEqual([1, 7, 100, 1, 0])
})

test('delay and reverb codecs preserve portable state without claiming browser convolution parity', () => {
  const delay = encodeDelayProcessorState({
    enabled: true, link: true, pingPong: false, freeze: false, filterEnabled: false, smoothing: 'fade', syncLeft: false, syncRight: false,
    divisionLeft: '1/8', divisionRight: '1/8', feelLeft: 'straight', feelRight: 'straight', timeLeftMs: 250, timeRightMs: 250,
    offsetLeftPercent: 0, offsetRightPercent: 0, feedback: 0.25, dryWet: 0.2, filterHz: 1000, filterWidth: 5,
  })

  expect(delay.byteLength).toBe(80)
  expect(new DataView(delay.buffer).getUint32(20, true)).toBe(1)
  expect(new DataView(delay.buffer).getFloat32(48, true)).toBe(250)

  const reverb = encodeReverbProcessorState({
    enabled: true, wet: 0.25, decaySec: 2.2, preDelayMs: 20, reflections: 0,
    reflectionSpin: true, reflectionModAmountMs: 17.5, reflectionModRateHz: 0.3,
    'reflectionShape': 0.5, diffuse: 1, size: 0.65, diffusion: 0.75, density: 'high',
    lowCutHz: 20, highCutHz: 20_000, lowShelfHz: 200, highShelfHz: 5_000, stereoWidth: 100,
    smooth: 'fast', freeze: false, flat: false, cut: false, chorus: true, chorusAmountMs: 0.3, chorusRateHz: 0.4,
    lowShelfOn: true, highShelfOn: true, lowShelfDb: 0, highShelfDb: -6, lowCutOn: false, highCutOn: true,
  })

  expect(reverb.byteLength).toBe(124)
  expect(new DataView(reverb.buffer).getUint32(48, true)).toBe(3)
  expect(new DataView(reverb.buffer).getUint32(72, true)).toBe(2)
  expect(new DataView(reverb.buffer).getFloat32(112, true)).toBe(-6)
  expect(new DataView(reverb.buffer).getUint32(116, true)).toBe(0)
  expect(new DataView(reverb.buffer).getUint32(120, true)).toBe(1)
  expect(new DataView(reverb.buffer).getFloat32(8, true)).toBeCloseTo(2.2)
})

test('LoFi codec preserves deterministic state and portable controls', () => {
  const lofi = encodeLoFiProcessorState({
    enabled: true, bitDepth: 12, sampleRateHz: 24000, jitter: 0.25, noiseDb: -80,
    quantization: 'truncate', dither: 'triangular', mix: 0.75, seed: 123,
    preFilter: true, postFilter: false, dcCorrection: true, subSampleClock: true,
  })

  expect(lofi.byteLength).toBe(52)
  const view = new DataView(lofi.buffer)
  expect(view.getFloat32(8, true)).toBe(24000)
  expect(view.getUint32(36, true)).toBe(1)
  expect(view.getUint32(40, true)).toBe(0)
  expect(view.getUint32(44, true)).toBe(1)
  expect(view.getUint32(48, true)).toBe(1)
  expect(view.getUint32(4, true)).toBe(12)
  expect(view.getUint32(20, true)).toBe(2)
  expect(view.getUint32(24, true)).toBe(2)
  expect(view.getUint32(32, true)).toBe(123)
})

test('spectral codec preserves bounded STFT state and generic automation metadata', () => {
  const spectral = encodeSpectralProcessorState({
    enabled: true, fftSize: 2048, overlap: 4, mode: 'noise-reduce', freeze: 0,
    gateThresholdDb: -60, gateAttackMs: 10, gateReleaseMs: 100, morph: 0,
    binShift: 0, blur: 0, harmonicPercussiveBalance: 0, noiseReduction: 0.5,
    profileLearn: 1, mix: 1, noiseFloorDb: -40,
  })

  expect(spectral.byteLength).toBe(64)
  const view = new DataView(spectral.buffer)
  expect(view.getUint32(4, true)).toBe(2048)
  expect(view.getUint32(12, true)).toBe(5)
  expect(view.getFloat32(60, true)).toBe(-40)
  expect(processorRegistry.find((entry) => entry.name === 'spectral')?.parameters).toHaveLength(12)
})

test('processor state envelopes are little-endian, bounded, and kind-neutral', () => {
  const state = encodeSaturatorProcessorState({
    enabled: true, hiQuality: true, driveDb: 6, curve: 'soft', color: false,
    colorFrequencyHz: 1200, colorWidth: 0.57, colorLowDb: 0, colorHighDb: 0, bassThresholdDb: -12, warpDepth: 0.5, warpPeriod: 0.5, postClip: 'off', outputDb: 0, dryWet: 1,
  })

  const wire = encodeAudioCoreProcessorStateEnvelope({
    kindId: 2,
    schemaVersion: 1,
    state,
    instanceId: 9,
    bypassed: false,
    inputLayout: 'stereo',
    outputLayout: 'stereo',
    latencyFrames: 3,
    tailFrames: 4,
    parameterTargets: [],
  })

  expect(decodeAudioCoreProcessorStateEnvelope(wire)).toMatchObject({
    kindId: 2, schemaVersion: 1, state, instanceId: 9, latencyFrames: 3, tailFrames: 4,
  })
  wire[8] = 1
  wire[9] = 1
  expect(() => decodeAudioCoreProcessorStateEnvelope(wire)).toThrow('invalid bounds')
})

test('processor state envelopes allow the explicit generic automation capacity', () => {
  const parameterTargets = Array.from(
    { length: audioCoreMaxProcessorParameterTargets },
    (_, target) => ({ id: `reserved.${target}`, target: target + 1 }),
  )

  const envelope: AudioCoreProcessorStateEnvelope = {
    kindId: 2,
    schemaVersion: 1,
    state: encodeSaturatorProcessorState({
      enabled: true, hiQuality: true, driveDb: 6, curve: 'soft', color: false,
      colorFrequencyHz: 1200, colorWidth: 0.57, colorLowDb: 0, colorHighDb: 0, bassThresholdDb: -12, warpDepth: 0.5, warpPeriod: 0.5, postClip: 'off', outputDb: 0, dryWet: 1,
    }),
    instanceId: 9,
    bypassed: false,
    inputLayout: 'stereo',
    outputLayout: 'stereo',
    latencyFrames: 0,
    tailFrames: 0,
    parameterTargets,
  }

  expect(decodeAudioCoreProcessorStateEnvelope(encodeAudioCoreProcessorStateEnvelope(envelope)).parameterTargets).toHaveLength(
    audioCoreMaxProcessorParameterTargets,
  )
  expect(() => encodeAudioCoreProcessorStateEnvelope({
    ...envelope,
    parameterTargets: [...parameterTargets, { id: 'reserved.overflow', target: 17 }],
  })).toThrow('Invalid audio-core processor state envelope.')
})

test('Saturator and eight-band EQ codecs preserve their portable state profiles', () => {
  const saturator = encodeSaturatorProcessorState({
    enabled: true, hiQuality: true, driveDb: 18, curve: 'hard', color: true,
    colorFrequencyHz: 2500, colorWidth: 0.57, colorLowDb: 0, colorHighDb: 6, bassThresholdDb: -12, warpDepth: 0.5, warpPeriod: 0.5, postClip: 'off', outputDb: -3, dryWet: 0.75,
  })

  expect(saturator.byteLength).toBe(60)
  expect(new DataView(saturator.buffer).getFloat32(20, true)).toBe(18)

  const eq = encodeEqProcessorState({
    enabled: true,
    channelMode: 'midSide',
    adaptiveQ: true,
    highQuality: true,
    scale: 1.5,
    outputDb: -3,
    bands: Array.from({ length: 16 }, (_, index) => ({
      enabled: index === 0,
      type: index === 0 ? 'lowshelf' : index === 15 ? 'lowpass48' : 'peaking',
      frequency: 100 * (index + 1),
      gainDb: index,
      q: 1,
    })),
  })

  const eqView = new DataView(eq.buffer)

  expect(eq.byteLength).toBe(408)
  expect(eqView.getUint32(4, true)).toBe(3)
  expect(eqView.getUint32(8, true)).toBe(1)
  expect(eqView.getUint32(12, true)).toBe(1)
  expect(eqView.getFloat32(16, true)).toBe(1.5)
  expect(eqView.getFloat32(20, true)).toBe(-3)
  expect(eqView.getFloat32(24 + 8, true)).toBe(100)
  expect(eqView.getUint32(24 + 15 * 24 + 4, true)).toBe(8)
  expect(() => encodeEqProcessorState({ enabled: true, channelMode: 'mono', adaptiveQ: false, highQuality: false, scale: 1, outputDb: 0, bands: [] })).toThrow('exactly sixteen')
})

test('wire envelopes are explicit, versioned, and length-checked', () => {
  const wire = encodeAudioCoreWireEnvelope('contract payload')
  expect(decodeAudioCoreWireEnvelope(wire)).toEqual({
    version: audioCoreContractVersion,
    payload: 'contract payload',
  })
  wire[1] = 0
  expect(() => decodeAudioCoreWireEnvelope(wire)).toThrow('invalid payload length')
})

test('audio asset references are portable identities with exact planar PCM metadata', () => {
  const asset: AudioAssetRef = {
    version: audioCoreContractVersion,
    assetId: 'asset:source-1',
    frameCount: 2,
    sampleRateHz: 48_000,
    channelCount: 2,
  }

  expect(isAudioAssetRef(asset)).toBe(true)
  expect(isAudioAssetRef({ ...asset, url: 'https://example.test/audio.wav' })).toBe(false)
  expect(isPlanarPcmForAsset(asset, {
    frameCount: 2,
    planes: [new Float32Array(2), new Float32Array(2)],
  })).toBe(true)
  expect(isPlanarPcmForAsset(asset, {
    frameCount: 1,
    planes: [new Float32Array(1), new Float32Array(1)],
  })).toBe(false)
})

test('portable synth states use a stable bounded parameter registry', () => {
  const state = {
    version: audioCoreContractVersion,
    kind: 'synth',
    voiceCapacity: 32,
    outputLayout: 'stereo',
    parameterTargets: [
      { id: 'synth.outputGain', target: 1 },
      { id: 'synth.ampReleaseMs', target: 8 },
    ],
  }

  expect(isAudioCoreSynthState(state)).toBe(true)
  expect(isAudioCoreSynthState({ ...state, parameterTargets: [...state.parameterTargets, state.parameterTargets[0]] })).toBe(false)
  expect(isAudioCoreSynthState({ ...state, parameterTargets: [{ id: 'synth.reserved', target: 9 }] })).toBe(false)
  expect(synthParameterRegistry.some((entry) => entry.tombstone)).toBe(true)
})
