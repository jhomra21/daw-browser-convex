import {
  parseGranularAutomationKey,
  parseInstrumentAutomationKey,
  parseSynthAutomationKey,
  samplerFilterQFromResonance,
  type TrackInstrumentParams,
} from '@daw-browser/shared'
import { granularParameterRegistry, samplerParameterRegistry, synthParameterRegistry } from '@daw-browser/audio-core-contract'

export type InstrumentIdentity = Pick<TrackInstrumentParams, 'kind' | 'instanceId'>

type RegistryEntry = { id: string; target: number; minValue: number; maxValue: number }

/** Where a lane value lands in the core: the registry parameter and target, its bounds and the unit conversion from the lane's unit. */
export type InstrumentLane = { id: string; target: number; min: number; max: number; convert: (value: number) => number }

const identity = (value: number) => value
const secondsToMs = (value: number) => value * 1000

const lanes = (
  registry: readonly RegistryEntry[],
  entries: readonly (readonly [laneId: string, registryId: string, convert?: (value: number) => number])[],
): ReadonlyMap<string, InstrumentLane> => new Map(entries.map(([laneId, registryId, convert = identity]) => {
  const entry = registry.find((candidate) => candidate.id === registryId)

  if (!entry) throw new Error(`Instrument registry has no parameter "${registryId}".`)

  return [laneId, { id: entry.id, target: entry.target, min: entry.minValue, max: entry.maxValue, convert }]
}))

// The lane's Resonance (0..1) is the Synth core's own unit and the Sampler core's filter Q after a log map.
const synthLanes = lanes(synthParameterRegistry, [
  ['output.gain', 'synth.outputGain'],
  ['output.pan', 'synth.outputPan'],
  ['osc1.level', 'synth.osc1Level'],
  ['osc1.detune', 'synth.osc1DetuneCents'],
  ['osc2.level', 'synth.osc2Level'],
  ['osc2.detune', 'synth.osc2DetuneCents'],
  ['noise.level', 'synth.noiseLevel'],
  ['amp.attack', 'synth.ampAttackMs', secondsToMs],
  ['amp.decay', 'synth.ampDecayMs', secondsToMs],
  ['amp.sustain', 'synth.ampSustain'],
  ['amp.release', 'synth.ampReleaseMs', secondsToMs],
  ['filter.frequency', 'synth.filterCutoffHz'],
  ['filter.q', 'synth.filterResonance'],
  ['filter.envAmount', 'synth.filterEnvelopeAmountOctaves'],
  ['filter.attack', 'synth.filterAttackMs', secondsToMs],
  ['filter.decay', 'synth.filterDecayMs', secondsToMs],
  ['filter.sustain', 'synth.filterSustain'],
  ['filter.release', 'synth.filterReleaseMs', secondsToMs],
  ['lfo.rate', 'synth.lfoRateHz'],
  ['lfo.pitchDepth', 'synth.lfoPitchCents'],
  ['lfo.filterDepth', 'synth.lfoFilterOctaves'],
  ['lfo.ampDepth', 'synth.lfoAmplitude'],
  ['lfo.panDepth', 'synth.lfoPan'],
])

const samplerLanes = lanes(samplerParameterRegistry, [
  ['output.gain', 'sampler.outputGain'],
  ['output.pan', 'sampler.outputPan'],
  ['amp.attack', 'sampler.ampAttackMs', secondsToMs],
  ['amp.decay', 'sampler.ampDecayMs', secondsToMs],
  ['amp.sustain', 'sampler.ampSustain'],
  ['amp.release', 'sampler.ampReleaseMs', secondsToMs],
  ['filter.frequency', 'sampler.filterCutoffHz'],
  ['filter.q', 'sampler.filterResonance', samplerFilterQFromResonance],
  ['filter.envAmount', 'sampler.filterEnvelopeAmount'],
  ['lfo.rate', 'sampler.lfoRateHz'],
  ['lfo.pitchDepth', 'sampler.lfoPitchCents'],
  ['lfo.filterDepth', 'sampler.lfoFilterHz'],
  ['lfo.ampDepth', 'sampler.lfoAmplitude'],
  ['lfo.panDepth', 'sampler.lfoPan'],
])

const granularLanes = lanes(granularParameterRegistry, [
  ['grainSize', 'granular.grainSizeMs'],
  ['density', 'granular.densityHz'],
  ['position', 'granular.position'],
  ['spray', 'granular.spray'],
  ['pitch', 'granular.pitchSemitones'],
  ['reverseProbability', 'granular.reverseProbability'],
  ['stereoSpread', 'granular.stereoSpread'],
  ['volume', 'granular.volumeDb'],
  ['attack', 'granular.ampAttackMs', secondsToMs],
  ['decay', 'granular.ampDecayMs', secondsToMs],
  ['sustain', 'granular.ampSustain'],
  ['release', 'granular.ampReleaseMs', secondsToMs],
  ['keyFollow', 'granular.keyFollow'],
  ['velocityToVolume', 'granular.velocityToVolume'],
  ['jitter', 'granular.jitter'],
  ['scanSpeed', 'granular.scanSpeed'],
  ['scanDistance', 'granular.scanDistance'],
  ['shape', 'granular.shape'],
])

type InstrumentLaneKind = 'synth' | 'sampler' | 'granular'

const lanesByKind: Readonly<Record<InstrumentLaneKind, ReadonlyMap<string, InstrumentLane>>> = {
  synth: synthLanes,
  sampler: samplerLanes,
  granular: granularLanes,
}

export type InstrumentLaneOwner = {
  kind: InstrumentLaneKind
  trackId: string
  instanceId: string
  laneId: string
}

/** The instrument a lane key names, whatever the track plays now; undefined for every other automation key. */
export const instrumentLaneOwner = (parameterId: string): InstrumentLaneOwner | undefined => {
  const synth = parseSynthAutomationKey(parameterId)

  if (synth) return { kind: 'synth', trackId: synth.trackId, instanceId: synth.instanceId, laneId: synth.parameterId }
  const sampler = parseInstrumentAutomationKey(parameterId)

  if (sampler) return { kind: 'sampler', trackId: sampler.trackId, instanceId: sampler.instanceId, laneId: sampler.parameterId }
  const granular = parseGranularAutomationKey(parameterId)

  return granular && { kind: 'granular', trackId: granular.trackId, instanceId: granular.instanceId, laneId: granular.parameterId }
}

/**
 * A lane reaches the core only while its track still plays the instrument it was drawn for: the same kind and the same
 * instance. A replaced instrument (another kind or a new instance) leaves its lanes silent rather than moving a stranger.
 */
export const resolveInstrumentLane = (
  owner: InstrumentLaneOwner,
  instruments: ReadonlyMap<string, InstrumentIdentity>,
): InstrumentLane | undefined => {
  const current = instruments.get(owner.trackId)

  return current?.kind === owner.kind && current.instanceId === owner.instanceId ? instrumentLane(owner) : undefined
}

/** The lane an owner names, before it is checked against the instrument its track plays. */
export const instrumentLane = (owner: InstrumentLaneOwner): InstrumentLane | undefined => lanesByKind[owner.kind].get(owner.laneId)

/** The instrument each track plays, from its fx entry; a track with only the legacy synth plays that synth's fallback instance. */
export const instrumentIdentities = (
  trackFx: Readonly<Record<string, { instrument?: InstrumentIdentity; synth?: unknown }>> | undefined,
): ReadonlyMap<string, InstrumentIdentity> => new Map(Object.entries(trackFx ?? {}).flatMap(([trackId, fx]) => {
  const instrument: InstrumentIdentity | undefined = fx.instrument
    ?? (fx.synth === undefined ? undefined : { kind: 'synth', instanceId: `legacy-synth:${trackId}` })

  return instrument ? [[trackId, instrument]] : []
}))

// One pole of the core's instrument slew has a 5 ms time constant. A ramp is sampled at half of it, so a staircase of sets
// stays inside the slew's smoothing and costs at most two events per lane per 128-frame block.
const instrumentRampStepSec = 0.0025

export const instrumentRampStepFrames = (sampleRateHz: number) => Math.max(1, Math.round(sampleRateHz * instrumentRampStepSec))
