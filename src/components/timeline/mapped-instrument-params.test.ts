import { expect, test } from 'bun:test'
import {
  createDefaultGranularParams,
  createDefaultSamplerParams,
  automationTargetKey,
  createDefaultSynthParams,
  GRANULAR_AUTOMATION_PARAMETER_IDS,
  granularAutomationKey,
  instrumentAutomationKey,
  SAMPLER_AUTOMATION_PARAMETER_IDS,
  SYNTH_AUTOMATION_PARAMETER_IDS,
  synthAutomationKey,
  type TrackInstrumentParams,
} from '@daw-browser/shared'
import { compilePortableSynthState } from '@daw-browser/audio-engine/mixer/graph-contract'
import { readInstrumentParameterValue } from '~/hooks/useTimelineAutomationController'
import { overlayHeldInstruments, overlayInstrumentLaneValues, withInstrumentLaneValue } from './mapped-instrument-params'

const instanceId = 'instrument:1'
const value = 0.37

// A lane writes exactly where the automation controller reads it: setting a lane and reading it back through its key agree.
const roundTrip = (instrument: TrackInstrumentParams, laneId: string, key: string) => {
  const next = withInstrumentLaneValue(instrument, 'track-1', key, laneId, value)

  return next && readInstrumentParameterValue(next, key)
}

test('every Synth lane reads back the value it was set to', () => {
  const instrument: TrackInstrumentParams = { kind: 'synth', instanceId, params: createDefaultSynthParams() }

  for (const lane of SYNTH_AUTOMATION_PARAMETER_IDS) {
    expect([lane, roundTrip(instrument, lane, synthAutomationKey('track-1', instanceId, lane))]).toEqual([lane, value])
  }
})

test('every Sampler lane with a persisted parameter reads back the value it was set to', () => {
  const instrument: TrackInstrumentParams = { kind: 'sampler', instanceId, params: createDefaultSamplerParams() }

  for (const lane of SAMPLER_AUTOMATION_PARAMETER_IDS) {
    const persisted = lane !== 'output.gain' && lane !== 'output.pan'

    expect([lane, roundTrip(instrument, lane, instrumentAutomationKey('track-1', instanceId, lane))])
      .toEqual([lane, persisted ? value : undefined])
  }
})

test('every Granular lane reads back the value it was set to', () => {
  const instrument: TrackInstrumentParams = { kind: 'granular', instanceId, params: createDefaultGranularParams() }

  for (const lane of GRANULAR_AUTOMATION_PARAMETER_IDS) {
    expect([lane, roundTrip(instrument, lane, granularAutomationKey('track-1', instanceId, lane))]).toEqual([lane, value])
  }
})

test('an open Sampler and an open Granular show the values automation or a controller holds for them', () => {
  const sampler: TrackInstrumentParams = { kind: 'sampler', instanceId, params: createDefaultSamplerParams() }
  const granular: TrackInstrumentParams = { kind: 'granular', instanceId, params: createDefaultGranularParams() }

  const held = new Map([
    [automationTargetKey({ kind: 'track', trackId: 'track-1' }, instrumentAutomationKey('track-1', instanceId, 'filter.frequency')), 900],
    [automationTargetKey({ kind: 'track', trackId: 'track-1' }, granularAutomationKey('track-1', instanceId, 'grainSize')), 40],
    [automationTargetKey({ kind: 'track', trackId: 'track-2' }, granularAutomationKey('track-2', instanceId, 'density')), 99],
  ])

  const shownSampler = overlayInstrumentLaneValues(sampler, 'track-1', held)
  const shownGranular = overlayInstrumentLaneValues(granular, 'track-1', held)

  expect(shownSampler.kind === 'sampler' && shownSampler.params.filterFrequencyHz).toBe(900)
  // Another track's lane is not this instrument's.
  expect(shownGranular.kind === 'granular' && [shownGranular.params.grainSizeMs, shownGranular.params.densityHz]).toEqual([40, createDefaultGranularParams().densityHz])
  expect(overlayInstrumentLaneValues(sampler, 'track-1', new Map())).toBe(sampler)
})

test('a session compiles the values a controller holds into the instruments of the tracks they belong to', () => {
  const synth: TrackInstrumentParams = { kind: 'synth', instanceId, params: createDefaultSynthParams() }
  const sampler: TrackInstrumentParams = { kind: 'sampler', instanceId: 'sampler:1', params: createDefaultSamplerParams() }
  const fx = { masterFxInstances: [], trackFx: { keys: { instances: [], instrument: synth }, drums: { instances: [], instrument: sampler }, bass: { instances: [] } } }

  const held = new Map([
    [automationTargetKey({ kind: 'track', trackId: 'keys' }, synthAutomationKey('keys', instanceId, 'filter.frequency')), 880],
    [automationTargetKey({ kind: 'track', trackId: 'drums' }, instrumentAutomationKey('drums', 'sampler:1', 'filter.frequency')), 440],
  ])

  const compiled = overlayHeldInstruments(fx, held)
  const keys = compiled.trackFx?.keys?.instrument
  const drums = compiled.trackFx?.drums?.instrument

  expect(keys && readInstrumentParameterValue(keys, synthAutomationKey('keys', instanceId, 'filter.frequency'))).toBe(880)
  expect(drums && readInstrumentParameterValue(drums, instrumentAutomationKey('drums', 'sampler:1', 'filter.frequency'))).toBe(440)
  // The native session is configured from the same compiled instrument, so it restores the held value too.
  expect(keys?.kind === 'synth' && compilePortableSynthState(keys.params).filterCutoffHz).toBe(880)
  // What nothing holds is the same object, and so is every fx while nothing is held at all.
  expect(compiled.trackFx?.bass).toBe(fx.trackFx.bass)
  expect(overlayHeldInstruments(fx, new Map())).toBe(fx)
})
