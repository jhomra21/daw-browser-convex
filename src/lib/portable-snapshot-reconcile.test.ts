import { expect, test } from 'bun:test'
import { resolveLiveMixerGraph } from '@daw-browser/audio-engine/live-mixer-runtime'
import { createDefaultSynthParams, type SynthParams } from '@daw-browser/shared'
import type { LivePlaybackSnapshot } from '~/lib/live-playback-snapshot'
import { withAcceptedLiveInstrumentValues } from '~/lib/portable-snapshot-reconcile'

const synthSnapshot = (params: SynthParams): LivePlaybackSnapshot => ({
  revision: 1,
  bpm: 120,
  transport: { state: 'playing', playheadSec: 0, loopEnabled: false, loopStartSec: 0, loopEndSec: 0 },
  tracks: [],
  assets: [],
  mixer: {
    graph: resolveLiveMixerGraph([], {}),
    fx: { masterFxInstances: [], trackFx: { synth: { instances: [], instrument: { kind: 'synth', instanceId: 'synth:1', params } } } },
    automationEnvelopes: [],
    sidechainRoutes: [],
  },
})

const withOscillator = (params: SynthParams, index: number, change: Partial<SynthParams['oscillators'][number]>): SynthParams => ({
  ...params,
  oscillators: params.oscillators.map((oscillator, at) => at === index ? { ...oscillator, ...change } : oscillator),
})

const oscillatorsOf = (snapshot: LivePlaybackSnapshot) => {
  const instrument = snapshot.mixer.fx.trackFx?.synth?.instrument

  return instrument?.kind === 'synth' ? instrument.params.oscillators : expect.unreachable('the track plays a Synth')
}

test('an accepted oscillator level edit folded into a compile keeps the waveform the compile changed', () => {
  const defaults = createDefaultSynthParams()
  const since = synthSnapshot(defaults)
  const accepted = synthSnapshot(withOscillator(defaults, 1, { level: 0.9 }))
  const compiled = synthSnapshot(withOscillator(defaults, 1, { wave: 'square' }))

  const [first, second] = oscillatorsOf(withAcceptedLiveInstrumentValues(compiled, since, accepted))

  expect(second).toMatchObject({ wave: 'square', level: 0.9 })
  expect(first).toEqual(defaults.oscillators[0])
})

test('an accepted edit to one oscillator leaves the other oscillator as the compile has it', () => {
  const defaults = createDefaultSynthParams()
  const since = synthSnapshot(defaults)
  const accepted = synthSnapshot(withOscillator(defaults, 0, { detuneCents: 12 }))
  const compiled = synthSnapshot(withOscillator(withOscillator(defaults, 0, { wave: 'triangle' }), 1, { level: 0.2 }))

  const [first, second] = oscillatorsOf(withAcceptedLiveInstrumentValues(compiled, since, accepted))

  expect(first).toMatchObject({ wave: 'triangle', detuneCents: 12 })
  expect(second).toMatchObject({ level: 0.2 })
})
