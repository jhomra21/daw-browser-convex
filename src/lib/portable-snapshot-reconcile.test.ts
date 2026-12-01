import { expect, test } from 'bun:test'
import { resolveLiveMixerGraph } from '@daw-browser/audio-engine/live-mixer-runtime'
import { createDefaultSynthParams, type SynthParams } from '@daw-browser/shared'
import type { LivePlaybackSnapshot } from '~/lib/live-playback-snapshot'
import type { PortableFrameSchedule } from '@daw-browser/audio-engine/portable-frame-scheduling'
import { reconcileAtSeam, withAcceptedLiveInstrumentValues } from '~/lib/portable-snapshot-reconcile'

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

const withOscillator = (params: SynthParams, index: number, change: Partial<SynthParams['oscillators'][number]>): SynthParams => {
  const [first, second] = params.oscillators

  return { ...params, oscillators: index === 0 ? [{ ...first, ...change }, second] : [first, { ...second, ...change }] }
}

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

const lane = (target: number, value: number, frame: number, sequence: number): PortableFrameSchedule['events'][number] => ({
  type: 'instrument-parameter', target: { kind: 'instrument', trackId: 'synth' }, parameterTarget: target, value, frame, sequence,
})

const scheduleOf = (events: PortableFrameSchedule['events'], frame: number): PortableFrameSchedule => ({
  revision: 1, transportEpoch: 1, sampleRateHz: 48_000, bpm: 120, timeOrigin: { timelineSec: frame / 48_000, frame }, events,
})

test('a seam sets a parameter its dropped lane held back to the knob value and leaves the lanes it keeps alone', () => {
  const previous = scheduleOf([lane(1, 0.1, 0, 1), lane(3, 400, 0, 2)], 0)
  const next = scheduleOf([lane(3, 500, 1_000, 1)], 1_000)

  const adopted = reconcileAtSeam({
    previous, next, seamFrame: 1_000, keepsVoices: () => true, hasTrack: () => true,
    knobs: () => [{ target: 1, value: 1 }, { target: 3, value: 8_000 }],
  })

  expect(adopted.events.map((event) => event.type === 'instrument-parameter' ? [event.parameterTarget, event.value, event.frame] : [])).toEqual([[1, 1, 1_000], [3, 500, 1_000]])
})
