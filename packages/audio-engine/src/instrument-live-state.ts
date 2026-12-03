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

type SynthState = Extract<AudioCoreLiveInstrumentState, { kind: 'synth' }>

type SamplerState = Extract<AudioCoreLiveInstrumentState, { kind: 'sampler' }>

type GranularState = Extract<AudioCoreLiveInstrumentState, { kind: 'granular' }>

type Accessor<State> = {
  get: (state: State) => number | undefined
  set: (state: State, value: number) => void
}

type NumberField<Key extends string> = { [Name in Key]?: number }

const field = <Key extends string>(key: Key) => ({
  get: (state: NumberField<Key>) => state[key],
  set: (state: NumberField<Key>, value: number) => { state[key] = value },
})

const oscillator = (index: number, key: 'level' | 'detuneCents'): Accessor<SynthState> => ({
  get: (state) => state.oscillators?.[index]?.[key],
  set: (state, value) => {
    const entry = state.oscillators?.[index]

    if (entry) entry[key] = value
  },
})

// A parameter the registry lists but the state has no field for.
const absent = { get: () => undefined, set: () => {} }

// A parameter the compiled state does not declare, but a live value is still kept on it and read back.
const undeclared = (key: string): Accessor<object> => ({
  get: (state) => {
    const value = Object.entries(state).find(([name]) => name === key)?.[1]

    return Number.isFinite(value) ? Number(value) : undefined
  },
  set: (state, value) => { Reflect.set(state, key, value) },
})

const synthAccessors = {
  'synth.outputGain': field('outputGain'),
  'synth.outputPan': field('outputPan'),
  'synth.filterCutoffHz': field('filterCutoffHz'),
  'synth.filterResonance': field('filterResonance'),
  'synth.ampAttackMs': field('ampAttackMs'),
  'synth.ampDecayMs': field('ampDecayMs'),
  'synth.ampSustain': field('ampSustain'),
  'synth.ampReleaseMs': field('ampReleaseMs'),
  'synth.reserved': absent,
  'synth.osc1Level': oscillator(0, 'level'),
  'synth.osc1DetuneCents': oscillator(0, 'detuneCents'),
  'synth.osc2Level': oscillator(1, 'level'),
  'synth.osc2DetuneCents': oscillator(1, 'detuneCents'),
  'synth.noiseLevel': field('noiseLevel'),
  'synth.filterEnvelopeAmountOctaves': field('filterEnvelopeAmountOctaves'),
  'synth.filterAttackMs': field('filterAttackMs'),
  'synth.filterDecayMs': field('filterDecayMs'),
  'synth.filterSustain': field('filterSustain'),
  'synth.filterReleaseMs': field('filterReleaseMs'),
  'synth.lfoRateHz': field('lfoRateHz'),
  'synth.lfoPitchCents': field('lfoPitchCents'),
  'synth.lfoFilterOctaves': field('lfoFilterOctaves'),
  'synth.lfoAmplitude': field('lfoAmplitude'),
  'synth.lfoPan': field('lfoPan'),
} satisfies Record<SynthParameterId, Accessor<SynthState>>

const samplerAccessors = {
  'sampler.outputGain': undeclared('outputGain'),
  'sampler.outputPan': undeclared('outputPan'),
  'sampler.ampAttackMs': field('ampAttackMs'),
  'sampler.ampDecayMs': field('ampDecayMs'),
  'sampler.ampSustain': field('ampSustain'),
  'sampler.ampReleaseMs': field('ampReleaseMs'),
  'sampler.filterCutoffHz': field('filterCutoffHz'),
  'sampler.filterResonance': field('filterResonance'),
  'sampler.filterEnvelopeAmount': field('filterEnvelopeAmount'),
  'sampler.lfoRateHz': field('lfoRateHz'),
  'sampler.lfoPitchCents': field('lfoPitchCents'),
  'sampler.lfoFilterHz': field('lfoFilterHz'),
  'sampler.lfoAmplitude': field('lfoAmplitude'),
  'sampler.lfoPan': field('lfoPan'),
} satisfies Record<SamplerParameterId, Accessor<SamplerState>>

const granularAccessors = {
  'granular.grainSizeMs': field('grainSizeMs'),
  'granular.densityHz': field('densityHz'),
  'granular.position': field('position'),
  'granular.spray': field('spray'),
  'granular.pitchSemitones': field('pitchSemitones'),
  'granular.reverseProbability': field('reverseProbability'),
  'granular.stereoSpread': field('stereoSpread'),
  'granular.volumeDb': field('volumeDb'),
  'granular.ampAttackMs': field('ampAttackMs'),
  'granular.ampDecayMs': field('ampDecayMs'),
  'granular.ampSustain': field('ampSustain'),
  'granular.ampReleaseMs': field('ampReleaseMs'),
  'granular.keyFollow': field('keyFollow'),
  'granular.velocityToVolume': field('velocityToVolume'),
  'granular.jitter': field('jitter'),
  'granular.scanSpeed': field('scanSpeed'),
  'granular.scanDistance': field('scanDistance'),
  'granular.shape': field('shape'),
} satisfies Record<GranularParameterId, Accessor<GranularState>>

type BoundParameter = {
  id: string
  target: number
  tombstone: boolean
  get: () => number | undefined
  set: (value: number) => void
}

const bind = <Id extends string, State>(
  registry: readonly { id: Id; target: number; tombstone: boolean }[],
  accessors: Record<Id, Accessor<State>>,
  state: State,
): BoundParameter[] => registry.map(({ id, target, tombstone }) => ({
  id,
  target,
  tombstone,
  get: () => accessors[id].get(state),
  set: (value) => accessors[id].set(state, value),
}))

const boundParameters = (state: AudioCoreLiveInstrumentState) => {
  switch (state.kind) {
    case 'synth':
      return bind(synthParameterRegistry, synthAccessors, state)
    case 'sampler':
      return bind(samplerParameterRegistry, samplerAccessors, state)
    case 'granular':
      return bind(granularParameterRegistry, granularAccessors, state)
  }
}

const stateField = (id: string) => id.slice(id.indexOf('.') + 1)

/** Every continuous parameter the core has a setter for: its id, its core target and its value in the core's units, read from a compiled state. */
export const instrumentLiveParameters = (state: AudioCoreInstrumentState): { id: string; target: number; value: number }[] => {
  if (state.kind === 'drum-rack') return []

  return boundParameters(state).flatMap(({ id, target, tombstone, get }) => {
    const value = tombstone ? undefined : get()

    return value !== undefined && Number.isFinite(value) ? [{ id, target, value }] : []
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

  for (const { id, set } of boundParameters(next)) {
    const value = values[id]

    if (value !== undefined) set(value)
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
