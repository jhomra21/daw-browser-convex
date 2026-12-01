import { expect, test } from 'bun:test'
import { instrumentLiveState, instrumentLiveValues } from '@daw-browser/audio-engine/instrument-live-state'
import { createDefaultSynthParams, mergeSynthParams, type TrackInstrumentParams } from '@daw-browser/shared'
import { SYNTH_KIND_ID } from '~/lib/processor-edit-semantics'
import { createNativeProcessorStateOwner } from './native-processor-state-owner'

const synth = (update: Parameters<typeof mergeSynthParams>[1] = {}): TrackInstrumentParams => ({
  kind: 'synth', instanceId: 'synth:1', params: mergeSynthParams(createDefaultSynthParams(), update),
})

const stateOf = (instrument: TrackInstrumentParams) => instrumentLiveState(instrument) ?? expect.unreachable('a Synth compiles')

// A Synth knob gesture reaches native as the knobs it moved: a knob it left alone keeps whatever an automation lane holds for it.
test('a live Synth knob delivery dispatches only the parameters the gesture moved', () => {
  const owner = createNativeProcessorStateOwner()
  const installed = stateOf(synth())
  const edited = stateOf(synth({ filter: { frequencyHz: 1500 } }))

  owner.configured(0, new Map([['synth:1', { kindId: SYNTH_KIND_ID, instrument: installed, values: instrumentLiveValues(installed), incarnation: 1 }]]))

  const { plan } = owner.deliver({
    key: 'synth:1', editId: 'edit', order: 1, kindId: SYNTH_KIND_ID, incarnation: 1, epoch: 1,
    values: instrumentLiveValues(edited), instrument: edited, preparedInstrument: true,
  })

  expect(plan.carrier).toBe('urgent')
  expect(plan.carrier === 'urgent' ? [...plan.values.keys()] : []).toEqual(['synth.filterCutoffHz'])
})
