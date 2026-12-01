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

// A registry id names its state field after the kind prefix; only the Synth's oscillator levels and detunes sit one level deeper.
const stateField = (id: string) => id.slice(id.indexOf('.') + 1)
const oscillatorField = /^osc([12])(Level|DetuneCents)$/

const readField = (state: AudioCoreLiveInstrumentState, id: string): number | undefined => {
  const field = stateField(id)
  const oscillator = oscillatorField.exec(field)

  if (oscillator) {
    const entry = state.kind === 'synth' ? state.oscillators?.[Number(oscillator[1]) - 1] : undefined

    return oscillator[2] === 'Level' ? entry?.level : entry?.detuneCents
  }

  const value = Object.entries(state).find(([key]) => key === field)?.[1]

  return Number.isFinite(value) ? Number(value) : undefined
}

/** Every continuous parameter the core has a setter for: its id, its core target and its value in the core's units, read from a compiled state. */
export const instrumentLiveParameters = (state: AudioCoreInstrumentState): { id: string; target: number; value: number }[] => {
  if (state.kind === 'drum-rack') return []

  return registries[state.kind].flatMap(({ id, target, tombstone }) => {
    const value = tombstone ? undefined : readField(state, id)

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

  for (const { id } of registries[state.kind]) {
    const value = values[id]
    const field = stateField(id)
    const oscillator = oscillatorField.exec(field)

    if (value === undefined) continue

    if (oscillator && next.kind === 'synth') Reflect.set(next.oscillators?.[Number(oscillator[1]) - 1] ?? {}, oscillator[2] === 'Level' ? 'level' : 'detuneCents', value)
    else if (!oscillator) Reflect.set(next, field, value)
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
