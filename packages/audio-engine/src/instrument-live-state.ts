import {
  granularParameterRegistry,
  samplerParameterRegistry,
  synthParameterRegistry,
  type AudioCoreInstrumentState,
} from '@daw-browser/audio-core-contract'
import type { TrackInstrumentParams } from '@daw-browser/shared'
import { compilePortableSynthState } from './mixer/graph-contract'
import { compilePortableGranularConfiguration, compilePortableSamplerConfiguration } from './portable-session-compiler'

export type AudioCoreLiveInstrumentState = Extract<AudioCoreInstrumentState, { kind: 'synth' | 'sampler' | 'granular' }>

const registries = {
  synth: synthParameterRegistry,
  sampler: samplerParameterRegistry,
  granular: granularParameterRegistry,
}

type SynthParameterId = typeof synthParameterRegistry[number]['id']

type SamplerParameterId = typeof samplerParameterRegistry[number]['id']

type GranularParameterId = typeof granularParameterRegistry[number]['id']

type LiveInstrumentState = Extract<AudioCoreLiveInstrumentState, { kind: 'synth' }>

const synthSetters = {
  'synth.outputGain': (state: LiveInstrumentState, value: number) => { state.outputGain = value },
  'synth.outputPan': (state: LiveInstrumentState, value: number) => { state.outputPan = value },
  'synth.filterCutoffHz': (state: LiveInstrumentState, value: number) => { state.filterCutoffHz = value },
  'synth.filterResonance': (state: LiveInstrumentState, value: number) => { state.filterResonance = value },
  'synth.ampAttackMs': (state: LiveInstrumentState, value: number) => { state.ampAttackMs = value },
  'synth.ampDecayMs': (state: LiveInstrumentState, value: number) => { state.ampDecayMs = value },
  'synth.ampSustain': (state: LiveInstrumentState, value: number) => { state.ampSustain = value },
  'synth.ampReleaseMs': (state: LiveInstrumentState, value: number) => { state.ampReleaseMs = value },
  'synth.reserved': () => {},
  'synth.osc1Level': (state: LiveInstrumentState, value: number) => { if (state.oscillators?.[0]) state.oscillators[0].level = value },
  'synth.osc1DetuneCents': (state: LiveInstrumentState, value: number) => { if (state.oscillators?.[0]) state.oscillators[0].detuneCents = value },
  'synth.osc2Level': (state: LiveInstrumentState, value: number) => { if (state.oscillators?.[1]) state.oscillators[1].level = value },
  'synth.osc2DetuneCents': (state: LiveInstrumentState, value: number) => { if (state.oscillators?.[1]) state.oscillators[1].detuneCents = value },
  'synth.noiseLevel': (state: LiveInstrumentState, value: number) => { state.noiseLevel = value },
  'synth.filterEnvelopeAmountOctaves': (state: LiveInstrumentState, value: number) => { state.filterEnvelopeAmountOctaves = value },
  'synth.filterAttackMs': (state: LiveInstrumentState, value: number) => { state.filterAttackMs = value },
  'synth.filterDecayMs': (state: LiveInstrumentState, value: number) => { state.filterDecayMs = value },
  'synth.filterSustain': (state: LiveInstrumentState, value: number) => { state.filterSustain = value },
  'synth.filterReleaseMs': (state: LiveInstrumentState, value: number) => { state.filterReleaseMs = value },
  'synth.lfoRateHz': (state: LiveInstrumentState, value: number) => { state.lfoRateHz = value },
  'synth.lfoPitchCents': (state: LiveInstrumentState, value: number) => { state.lfoPitchCents = value },
  'synth.lfoFilterOctaves': (state: LiveInstrumentState, value: number) => { state.lfoFilterOctaves = value },
  'synth.lfoAmplitude': (state: LiveInstrumentState, value: number) => { state.lfoAmplitude = value },
  'synth.lfoPan': (state: LiveInstrumentState, value: number) => { state.lfoPan = value },
} satisfies Record<SynthParameterId, (state: LiveInstrumentState, value: number) => void>

const samplerSetters = {
  'sampler.outputGain': () => {},
  'sampler.outputPan': () => {},
  'sampler.ampAttackMs': (state: Extract<AudioCoreLiveInstrumentState, { kind: 'sampler' }>, value: number) => { state.ampAttackMs = value },
  'sampler.ampDecayMs': (state: Extract<AudioCoreLiveInstrumentState, { kind: 'sampler' }>, value: number) => { state.ampDecayMs = value },
  'sampler.ampSustain': (state: Extract<AudioCoreLiveInstrumentState, { kind: 'sampler' }>, value: number) => { state.ampSustain = value },
  'sampler.ampReleaseMs': (state: Extract<AudioCoreLiveInstrumentState, { kind: 'sampler' }>, value: number) => { state.ampReleaseMs = value },
  'sampler.filterCutoffHz': (state: Extract<AudioCoreLiveInstrumentState, { kind: 'sampler' }>, value: number) => { state.filterCutoffHz = value },
  'sampler.filterResonance': (state: Extract<AudioCoreLiveInstrumentState, { kind: 'sampler' }>, value: number) => { state.filterResonance = value },
  'sampler.filterEnvelopeAmount': (state: Extract<AudioCoreLiveInstrumentState, { kind: 'sampler' }>, value: number) => { state.filterEnvelopeAmount = value },
  'sampler.lfoRateHz': (state: Extract<AudioCoreLiveInstrumentState, { kind: 'sampler' }>, value: number) => { state.lfoRateHz = value },
  'sampler.lfoPitchCents': (state: Extract<AudioCoreLiveInstrumentState, { kind: 'sampler' }>, value: number) => { state.lfoPitchCents = value },
  'sampler.lfoFilterHz': (state: Extract<AudioCoreLiveInstrumentState, { kind: 'sampler' }>, value: number) => { state.lfoFilterHz = value },
  'sampler.lfoAmplitude': (state: Extract<AudioCoreLiveInstrumentState, { kind: 'sampler' }>, value: number) => { state.lfoAmplitude = value },
  'sampler.lfoPan': (state: Extract<AudioCoreLiveInstrumentState, { kind: 'sampler' }>, value: number) => { state.lfoPan = value },
} satisfies Record<SamplerParameterId, (state: Extract<AudioCoreLiveInstrumentState, { kind: 'sampler' }>, value: number) => void>

const granularSetters = {
  'granular.grainSizeMs': (state: Extract<AudioCoreLiveInstrumentState, { kind: 'granular' }>, value: number) => { state.grainSizeMs = value },
  'granular.densityHz': (state: Extract<AudioCoreLiveInstrumentState, { kind: 'granular' }>, value: number) => { state.densityHz = value },
  'granular.position': (state: Extract<AudioCoreLiveInstrumentState, { kind: 'granular' }>, value: number) => { state.position = value },
  'granular.spray': (state: Extract<AudioCoreLiveInstrumentState, { kind: 'granular' }>, value: number) => { state.spray = value },
  'granular.pitchSemitones': (state: Extract<AudioCoreLiveInstrumentState, { kind: 'granular' }>, value: number) => { state.pitchSemitones = value },
  'granular.reverseProbability': (state: Extract<AudioCoreLiveInstrumentState, { kind: 'granular' }>, value: number) => { state.reverseProbability = value },
  'granular.stereoSpread': (state: Extract<AudioCoreLiveInstrumentState, { kind: 'granular' }>, value: number) => { state.stereoSpread = value },
  'granular.volumeDb': (state: Extract<AudioCoreLiveInstrumentState, { kind: 'granular' }>, value: number) => { state.volumeDb = value },
  'granular.ampAttackMs': (state: Extract<AudioCoreLiveInstrumentState, { kind: 'granular' }>, value: number) => { state.ampAttackMs = value },
  'granular.ampDecayMs': (state: Extract<AudioCoreLiveInstrumentState, { kind: 'granular' }>, value: number) => { state.ampDecayMs = value },
  'granular.ampSustain': (state: Extract<AudioCoreLiveInstrumentState, { kind: 'granular' }>, value: number) => { state.ampSustain = value },
  'granular.ampReleaseMs': (state: Extract<AudioCoreLiveInstrumentState, { kind: 'granular' }>, value: number) => { state.ampReleaseMs = value },
  'granular.keyFollow': (state: Extract<AudioCoreLiveInstrumentState, { kind: 'granular' }>, value: number) => { state.keyFollow = value },
  'granular.velocityToVolume': (state: Extract<AudioCoreLiveInstrumentState, { kind: 'granular' }>, value: number) => { state.velocityToVolume = value },
  'granular.jitter': (state: Extract<AudioCoreLiveInstrumentState, { kind: 'granular' }>, value: number) => { state.jitter = value },
  'granular.scanSpeed': (state: Extract<AudioCoreLiveInstrumentState, { kind: 'granular' }>, value: number) => { state.scanSpeed = value },
  'granular.scanDistance': (state: Extract<AudioCoreLiveInstrumentState, { kind: 'granular' }>, value: number) => { state.scanDistance = value },
  'granular.shape': (state: Extract<AudioCoreLiveInstrumentState, { kind: 'granular' }>, value: number) => { state.shape = value },
} satisfies Record<GranularParameterId, (state: Extract<AudioCoreLiveInstrumentState, { kind: 'granular' }>, value: number) => void>

const stateField = (id: string) => id.slice(id.indexOf('.') + 1)
const oscillatorField = /^osc([12])(Level|DetuneCents)$/

const liveStateValue = (state: AudioCoreLiveInstrumentState, id: string) => {
  const field = stateField(id)
  const oscillator = oscillatorField.exec(field)

  if (oscillator) {
    const entry = state.kind === 'synth' ? state.oscillators?.[Number(oscillator[1]) - 1] : undefined
    const value = oscillator[2] === 'Level' ? entry?.level : entry?.detuneCents

    return Number.isFinite(value) ? Number(value) : undefined
  }

  const value = Object.entries(state).find(([key]) => key === field)?.[1]

  return Number.isFinite(value) ? Number(value) : undefined
}

/** Every continuous parameter the core has a setter for: its id, its core target and its value in the core's units, read from a compiled state. */
export const instrumentLiveParameters = (state: AudioCoreInstrumentState): { id: string; target: number; value: number }[] => {
  if (state.kind === 'drum-rack') return []

  return registries[state.kind].flatMap(({ id, target, tombstone }) => {
    const value = tombstone ? undefined : liveStateValue(state, id)

    return value === undefined ? [] : [{ id, target, value }]
  })
}

export const instrumentLiveValues = (state: AudioCoreInstrumentState): Record<string, number> => Object.fromEntries(
  instrumentLiveParameters(state).map(({ id, value }) => [id, value]))

/** The ids of the live parameters whose value in the core's units differs between two instruments of one kind. */
export const movedInstrumentParameters = (from: TrackInstrumentParams, to: TrackInstrumentParams): ReadonlySet<string> => {
  const before = instrumentLiveState(from)
  const after = instrumentLiveState(to)
  const held = before ? instrumentLiveValues(before) : {}

  return new Set(Object.entries(after ? instrumentLiveValues(after) : {}).flatMap(([id, value]) => held[id] === value ? [] : [id]))
}

/** The state with every live parameter zeroed and the samples left out: two states with one key differ in more than a knob. */
export const instrumentStructureKey = (state: AudioCoreLiveInstrumentState): string => {
  const live = new Set(registries[state.kind].map(({ id }) => stateField(id)))

  return JSON.stringify(Object.entries(state).flatMap(([key, value]) => {
    if (key === 'zones' || key === 'assetId') return []

    if (live.has(key)) return [[key, 0]]

    return [[key, key === 'oscillators' && Array.isArray(value)
      ? value.map((oscillator) => ({ ...oscillator, level: 0, detuneCents: 0 })) : value]]
  }).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0))
}

/** A Synth, Sampler or Granular compiled without its samples: everything a knob or a mode reads, nothing a buffer decides. */
export const instrumentLiveState = (instrument: TrackInstrumentParams): AudioCoreLiveInstrumentState | undefined => {
  switch (instrument.kind) {
    case 'synth':
      return compilePortableSynthState(instrument.params)
    case 'sampler':
      return compilePortableSamplerConfiguration('', instrument.instanceId, { ...instrument.params, zones: [] }, undefined).state
    case 'granular': {
      const { zone: _zone, ...params } = instrument.params

      return compilePortableGranularConfiguration('', instrument.instanceId, params, undefined).state
    }

    case 'drum-rack':
      return undefined
  }
}

const sampleContent = (instrument: TrackInstrumentParams) => {
  switch (instrument.kind) {
    case 'sampler':
      return JSON.stringify(instrument.params.zones)
    case 'granular':
      return JSON.stringify(instrument.params.zone)
    default:
      return ''
  }
}

/** `state` with the parameters named in `values` set; everything else about it, samples included, is left as it is. */
export const withInstrumentLiveValues = (state: AudioCoreLiveInstrumentState, values: Readonly<Record<string, number>>): AudioCoreLiveInstrumentState => {
  const next = structuredClone(state)

  if (next.kind === 'synth') {
    for (const { id } of synthParameterRegistry) {
      const value = values[id]

      if (value !== undefined) synthSetters[id](next, value)
    }
  } else if (next.kind === 'sampler') {
    for (const { id } of samplerParameterRegistry) {
      const value = values[id]

      if (value !== undefined) samplerSetters[id](next, value)
    }
  } else {
    for (const { id } of granularParameterRegistry) {
      const value = values[id]

      if (value !== undefined) granularSetters[id](next, value)
    }
  }

  return next
}

type InstrumentNodes = { nodes: readonly { id: string; instrument?: AudioCoreInstrumentState }[] }

/**
 * The parameters whose value in `held` differs from what `published` carries. A new transport epoch returns the core to its
 * published configuration, and a live edit that no publication has carried yet is not in it: these set it again.
 */
export const driftedInstrumentParameters = (
  held: InstrumentNodes | undefined,
  published: InstrumentNodes | undefined,
): { nodeId: string; target: number; value: number }[] => {
  const carried = new Map(published?.nodes.flatMap((node) => node.instrument ? [[node.id, instrumentLiveValues(node.instrument)]] : []))

  return (held?.nodes ?? []).flatMap(({ id: nodeId, instrument }) => instrument ? instrumentLiveParameters(instrument)
    .filter(({ id, value }) => carried.get(nodeId)?.[id] !== value)
    .map(({ target, value }) => ({ nodeId, target, value })) : [])
}

/** True when `to` differs from `from` only in values the live parameter events carry: the session plays it as it stands. */
export const isLiveEventOnlyInstrumentChange = (from: TrackInstrumentParams, to: TrackInstrumentParams) => {
  if (from.kind !== to.kind || from.instanceId !== to.instanceId) return false
  const before = instrumentLiveState(from)
  const after = instrumentLiveState(to)

  // A Drum Rack has no live parameters: only the same content is the same instrument.
  if (!before || !after) return JSON.stringify(from) === JSON.stringify(to)

  return instrumentStructureKey(before) === instrumentStructureKey(after) && sampleContent(from) === sampleContent(to)
}
