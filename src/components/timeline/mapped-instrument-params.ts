import {
  automationTargetKey,
  GRANULAR_AUTOMATION_PARAMETER_IDS,
  granularAutomationKey,
  instrumentAutomationKey,
  SAMPLER_AUTOMATION_PARAMETER_IDS,
  SYNTH_AUTOMATION_PARAMETER_IDS,
  synthAutomationKey,
  type GranularParams,
  type SamplerParams,
  type TrackInstrumentParams,
} from '@daw-browser/shared'
import type { ExportFx } from '@daw-browser/audio-engine/export-mixdown'
import { overlaySynthAutomationValues } from './synth-automation'

type Setters<Params> = Readonly<Record<string, (params: Params, value: number) => Params>>

const apply = <Params>(setters: Setters<Params>, params: Params, laneId: string, value: number) => setters[laneId]?.(params, value)

// The inverse of the automation controller's read of a lane: where a lane's value lives in the instrument's persisted
// parameters. The Sampler's output gain and pan are not persisted parameters, so they have no entry.
const samplerSetters = {
  'amp.attack': (params, value) => ({ ...params, ampEnvelope: { ...params.ampEnvelope, attackSec: value } }),
  'amp.decay': (params, value) => ({ ...params, ampEnvelope: { ...params.ampEnvelope, decaySec: value } }),
  'amp.sustain': (params, value) => ({ ...params, ampEnvelope: { ...params.ampEnvelope, sustain: value } }),
  'amp.release': (params, value) => ({ ...params, ampEnvelope: { ...params.ampEnvelope, releaseSec: value } }),
  'filter.frequency': (params, value) => ({ ...params, filterFrequencyHz: value }),
  'filter.q': (params, value) => ({ ...params, filterResonance: value }),
  'filter.envAmount': (params, value) => ({ ...params, filterEnvelope: { ...params.filterEnvelope, amount: value } }),
  'lfo.rate': (params, value) => ({ ...params, lfo: { ...params.lfo, frequencyHz: value } }),
  'lfo.pitchDepth': (params, value) => ({ ...params, lfo: { ...params.lfo, pitchCents: value } }),
  'lfo.filterDepth': (params, value) => ({ ...params, lfo: { ...params.lfo, filterHz: value } }),
  'lfo.ampDepth': (params, value) => ({ ...params, lfo: { ...params.lfo, amp: value } }),
  'lfo.panDepth': (params, value) => ({ ...params, lfo: { ...params.lfo, pan: value } }),
} satisfies Setters<SamplerParams>

const granularSetters = {
  grainSize: (params, value) => ({ ...params, grainSizeMs: value }),
  density: (params, value) => ({ ...params, densityHz: value }),
  position: (params, value) => ({ ...params, position: value }),
  spray: (params, value) => ({ ...params, spray: value }),
  pitch: (params, value) => ({ ...params, pitchSemitones: value }),
  reverseProbability: (params, value) => ({ ...params, reverseProbability: value }),
  stereoSpread: (params, value) => ({ ...params, stereoSpread: value }),
  volume: (params, value) => ({ ...params, volumeDb: value }),
  attack: (params, value) => ({ ...params, ampEnvelope: { ...params.ampEnvelope, attackSec: value } }),
  decay: (params, value) => ({ ...params, ampEnvelope: { ...params.ampEnvelope, decaySec: value } }),
  sustain: (params, value) => ({ ...params, ampEnvelope: { ...params.ampEnvelope, sustain: value } }),
  release: (params, value) => ({ ...params, ampEnvelope: { ...params.ampEnvelope, releaseSec: value } }),
  keyFollow: (params, value) => ({ ...params, keyFollow: value }),
  velocityToVolume: (params, value) => ({ ...params, velocityToVolume: value }),
  jitter: (params, value) => ({ ...params, jitter: value }),
  scanSpeed: (params, value) => ({ ...params, scanSpeed: value }),
  scanDistance: (params, value) => ({ ...params, scanDistance: value }),
  'shape': (params, value) => ({ ...params, 'shape': value }),
} satisfies Setters<GranularParams>

// The instrument's parameters with one automation lane set to a value, in the lane's unit; undefined when the instrument has
// no persisted parameter behind the lane.
export const withInstrumentLaneValue = (
  instrument: TrackInstrumentParams,
  trackId: string,
  parameterId: string,
  laneId: string,
  value: number,
): TrackInstrumentParams | undefined => {
  if (instrument.kind === 'synth') {
    return {
      ...instrument,
      params: overlaySynthAutomationValues(
        instrument.params,
        new Map([[laneId, parameterId]]),
        new Map([[automationTargetKey({ kind: 'track', trackId }, parameterId), value]]),
      ),
    }
  }

  if (instrument.kind === 'sampler') {
    const params = apply(samplerSetters, instrument.params, laneId, value)

    return params && { ...instrument, params }
  }

  if (instrument.kind === 'granular') {
    const params = apply(granularSetters, instrument.params, laneId, value)

    return params && { ...instrument, params }
  }

  return undefined
}

// The Sampler or Granular as its panel shows it: every lane that automation or a controller holds a value for, over what the
// instrument saved. The same instrument comes back when nothing is held.
export const overlayInstrumentLaneValues = (
  instrument: TrackInstrumentParams,
  trackId: string,
  held: ReadonlyMap<string, number>,
): TrackInstrumentParams => {
  const target = { kind: 'track', trackId } as const

  if (instrument.kind === 'sampler') {
    let params = instrument.params

    for (const laneId of SAMPLER_AUTOMATION_PARAMETER_IDS) {
      const value = held.get(automationTargetKey(target, instrumentAutomationKey(trackId, instrument.instanceId, laneId)))

      if (value !== undefined) params = apply(samplerSetters, params, laneId, value) ?? params
    }

    return params === instrument.params ? instrument : { ...instrument, params }
  }

  if (instrument.kind === 'granular') {
    let params = instrument.params

    for (const laneId of GRANULAR_AUTOMATION_PARAMETER_IDS) {
      const value = held.get(automationTargetKey(target, granularAutomationKey(trackId, instrument.instanceId, laneId)))

      if (value !== undefined) params = apply(granularSetters, params, laneId, value) ?? params
    }

    return params === instrument.params ? instrument : { ...instrument, params }
  }

  return instrument
}

// The instrument as a session should hold it: the Synth, Sampler or Granular with every lane a controller holds set in it.
// A session that drops an overridden lane puts the lane's parameter back to the instrument's own value, so that value is the
// held one, not the saved one the controller's move has yet to reach.
const overlayHeldInstrument = (instrument: TrackInstrumentParams, trackId: string, held: ReadonlyMap<string, number>): TrackInstrumentParams => {
  if (instrument.kind !== 'synth') return overlayInstrumentLaneValues(instrument, trackId, held)

  const lanes = new Map(SYNTH_AUTOMATION_PARAMETER_IDS.map((laneId) => [laneId, synthAutomationKey(trackId, instrument.instanceId, laneId)]))

  return { ...instrument, params: overlaySynthAutomationValues(instrument.params, lanes, held) }
}

// The same fx object comes back while nothing is held, and the same entry for a track that holds nothing.
export const overlayHeldInstruments = (fx: ExportFx, held: ReadonlyMap<string, number>): ExportFx => {
  if (held.size === 0 || !fx.trackFx) return fx

  const trackFx = Object.fromEntries(Object.entries(fx.trackFx).map(([trackId, entry]) => {
    const instrument = entry.instrument && overlayHeldInstrument(entry.instrument, trackId, held)

    return [trackId, instrument === entry.instrument ? entry : { ...entry, instrument }]
  }))

  return { ...fx, trackFx }
}
