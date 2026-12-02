import { expect, test } from 'bun:test'
import {
  createDefaultGranularParams,
  createDefaultSamplerParams,
  createDefaultSynthParams,
  GRANULAR_AUTOMATION_PARAMETER_IDS,
  granularAutomationKey,
  instrumentAutomationKey,
  SAMPLER_AUTOMATION_PARAMETER_IDS,
  SYNTH_AUTOMATION_PARAMETER_IDS,
  synthAutomationKey,
  type TrackInstrumentParams,
} from '@daw-browser/shared'
import { readInstrumentParameterValue } from '~/hooks/useTimelineAutomationController'
import { withInstrumentLaneValue } from './mapped-instrument-params'

const instanceId = 'instrument:1'
const value = 0.37

// A lane writes exactly where the automation controller reads it: setting a lane and reading it back through its key agree.
const roundTrip = (instrument: TrackInstrumentParams, laneId: string, key: string) => {
  const params = withInstrumentLaneValue(instrument, 'track-1', key, laneId, value)

  return params && readInstrumentParameterValue({ ...instrument, params }, key)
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
