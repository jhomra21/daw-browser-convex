// Instrument automation lanes (Synth, Sampler, Granular) reach the audio core through the product's own compiles: a lane on an
// instrument becomes core parameter sets in the same schedule playback and export render, and the production wasm core plays them.
import { expect, test } from 'bun:test'
import type { ExportFx } from '@daw-browser/audio-engine/export-mixdown'
import { instrumentIdentities } from '@daw-browser/audio-engine/instrument-automation'
import { compilePortableExportAutomation } from '@daw-browser/audio-engine/portable-automation-schedule'
import type { PortableFrameScheduleEvent } from '@daw-browser/audio-engine/portable-frame-scheduling'
import { compilePortableExportSnapshot } from '@daw-browser/audio-engine/portable-export-snapshot'
import { targetReasons } from '@daw-browser/audio-engine/portable-session-compiler'
import {
  automationTargetKey,
  createDefaultGranularParams,
  createDefaultSamplerParams,
  createDefaultSynthParams,
  samplerFilterQFromResonance,
  type AutomationEnvelope,
  type TrackInstrumentParams,
} from '@daw-browser/shared'
import type { AudioCoreGraphSnapshot } from '@daw-browser/audio-core-contract'
import { processorContractHash } from '../../../packages/audio-core-contract/src/generated/processor-contract-metadata'
import { mixerParameterRegistry } from '@daw-browser/audio-core-contract'
import { rms } from '../../../tools/effects-harness/dsp'
import { instruments, sampleAsset, zone } from '../../../tools/effects-harness/instruments'
import { renderInstrument, type Instrument } from '../../../tools/effects-harness/render-instrument'
import { sine } from '../../../tools/effects-harness/signals'
import { compileExportSchedule } from '~/lib/export/export-note-events'
import { compilePortableFrameSchedule } from '~/lib/portable-frame-schedule'
import type { RuntimeTrack } from '~/lib/timeline-runtime-types'

const sampleRateHz = 48_000
const bpm = 120 // a beat is half a second
const instanceId = 'harness'
const seconds = 2

type Kind = 'synth' | 'sampler' | 'granular'

const kinds: Kind[] = ['synth', 'sampler', 'granular']

const trackInstrument = (kind: Kind, id = instanceId): TrackInstrumentParams => (
  kind === 'synth' ? { kind, instanceId: id, params: createDefaultSynthParams() }
    : kind === 'sampler' ? { kind, instanceId: id, params: createDefaultSamplerParams() }
      : { kind, instanceId: id, params: createDefaultGranularParams() }
)

const fxOf = (entries: Record<string, TrackInstrumentParams>): ExportFx => ({
  masterFxInstances: [],
  masterVolume: 1,
  trackFx: Object.fromEntries(Object.entries(entries).map(([trackId, instrument]) => [trackId, { instances: [], instrument }])),
})

const trackOf = (id = 'track', lengthBeats = 4): RuntimeTrack => ({
  id, name: id, kind: 'instrument', volume: 1,
  clips: [{ id: `clip-${id}`, name: id, color: '#fff', startSec: 0, duration: seconds, midiOffsetBeats: 0, midi: { wave: 'sine', notes: [{ id: 'n', beat: 0, length: lengthBeats, pitch: 60, velocity: 1 }] } }],
})

// The lane keys the timeline writes: Synth lanes encode their track and instance, Sampler and Granular lanes do not.
const laneKey = (kind: Kind, parameter: string, track = 'track', id = instanceId) => (
  kind === 'synth' ? `synth-instrument:${encodeURIComponent(track)}:${encodeURIComponent(id)}:${parameter}` : `instrument:${track}:${id}:${parameter}`
)

const lane = (parameterId: string, points: readonly (readonly [timeSec: number, value: number, interpolation?: 'linear' | 'hold'])[], enabled = true, trackId = 'track'): AutomationEnvelope => ({
  id: `lane:${parameterId}`, projectId: 'project', target: { kind: 'track', trackId }, targetKey: automationTargetKey({ kind: 'track', trackId }, parameterId),
  parameterId, enabled, updatedAt: 0,
  points: points.map(([timeSec, value, interpolation = 'hold'], index) => ({ id: `p${index}`, timeSec, value, interpolation })),
})

const playback = (tracks: RuntimeTrack[], fx: ExportFx, automationEnvelopes: AutomationEnvelope[]) => compilePortableFrameSchedule({
  revision: 1, transportEpoch: 1, sampleRateHz, bpm, timeOrigin: { timelineSec: 0, frame: 0 }, rangeEndSec: seconds, tracks,
  automationEnvelopes, instruments: instrumentIdentities(fx.trackFx),
  noteTrackIds: new Set(instrumentIdentities(fx.trackFx).keys()), arpeggiators: new Map(), stableNoteIds: true,
}).events

const exported = (tracks: RuntimeTrack[], fx: ExportFx, automationEnvelopes: AutomationEnvelope[]) => compileExportSchedule({
  tracks, fx, automationEnvelopes, bpm, sampleRateHz, startSec: 0, endSec: seconds,
}).events

const parameterEvents = (events: readonly PortableFrameScheduleEvent[]) => events.flatMap((event) => event.type === 'instrument-parameter' ? [event] : [])

// A sampler or granular source: 2 kHz sine, quiet enough that no stage clips.
const tone = sampleAsset('tone', sampleRateHz, sine(4 * sampleRateHz, 2_000, sampleRateHz, 0.5))

// A source that sounds only in its first half, so a granular position decides what is heard.
const firstHalf = sampleAsset('half', sampleRateHz, Float32Array.from({ length: 4 * sampleRateHz }, (_, frame) => frame < 2 * sampleRateHz ? 0.5 * Math.sin(2 * Math.PI * 2_000 * frame / sampleRateHz) : 0))

const renders = {
  synth: (): Instrument => instruments.synth({ filter: { enabled: true, frequencyHz: 8_000, resonance: 0 }, oscillators: [{ wave: 'sawtooth', level: 1, detuneCents: 0 }, { enabled: false }], ampEnvelope: { attackSec: 0, decaySec: 0, sustain: 1, releaseSec: 0.05 } }),
  sampler: (): Instrument => instruments.sampler(tone, [zone(tone, { playbackMode: 'forward-loop', endSec: 4, envelopeMode: 'gate' })], { filterEnabled: true, filterFrequencyHz: 20_000 }),
  granular: (): Instrument => instruments.granular(firstHalf, { position: 0.25, grainSizeMs: 20, densityHz: 100, spray: 0, reverseProbability: 0, stereoSpread: 0 }),
}

const render = (kind: Kind, events: readonly PortableFrameScheduleEvent[]) => renderInstrument(renders[kind](), sampleRateHz, { frames: seconds * sampleRateHz, notes: [], schedule: events })

// The first frame at which the automated render leaves the one with no lane.
const firstDifference = (automated: Float32Array, reference: Float32Array) => automated.findIndex((sample, frame) => sample !== reference[frame])

const level = (signal: Float32Array, fromSec: number, toSec: number) => rms(signal, Math.round(fromSec * sampleRateHz), Math.round(toSec * sampleRateHz))

const step = (kind: Kind, parameter: string, before: number, after: number) => lane(laneKey(kind, parameter), [[0, before], [1, after]])

const scenario = async (kind: Kind, envelope: AutomationEnvelope) => {
  const fx = fxOf({ track: trackInstrument(kind) })
  const withLane = playback([trackOf()], fx, [envelope])
  const plain = playback([trackOf()], fx, [])

  return { events: parameterEvents(withLane), automated: (await render(kind, withLane))[0], reference: (await render(kind, plain))[0] }
}

test('a Synth filter cutoff lane darkens the held note at its frame, through the core', async () => {
  const { events, automated, reference } = await scenario('synth', step('synth', 'filter.frequency', 8_000, 300))

  expect(events.map((event) => [event.frame, event.parameterTarget, event.value])).toEqual([[0, 3, 8_000], [48_000, 3, 300]])
  expect(firstDifference(automated, reference)).toBe(48_000)
  expect(level(automated, 1.2, 1.9)).toBeLessThan(0.7 * level(reference, 1.2, 1.9))
  expect(level(automated, 0.2, 0.9)).toBe(level(reference, 0.2, 0.9))
})

test('a Sampler volume lane halves the held sample at its frame and its cutoff lane darkens it, through the core', async () => {
  const gain = await scenario('sampler', step('sampler', 'output.gain', 1, 0.5))

  expect(gain.events.map((event) => [event.frame, event.parameterTarget, event.value])).toEqual([[0, 1, 1], [48_000, 1, 0.5]])
  expect(firstDifference(gain.automated, gain.reference)).toBe(48_000)
  expect(level(gain.automated, 1.2, 1.9) / level(gain.reference, 1.2, 1.9)).toBeCloseTo(0.5, 2)

  const cutoff = await scenario('sampler', step('sampler', 'filter.frequency', 20_000, 300))

  expect(firstDifference(cutoff.automated, cutoff.reference)).toBeGreaterThanOrEqual(48_000)
  expect(firstDifference(cutoff.automated, cutoff.reference)).toBeLessThan(48_000 + 128)
  expect(level(cutoff.automated, 1.2, 1.9)).toBeLessThan(0.2 * level(cutoff.reference, 1.2, 1.9))
})

test('a Granular position lane moves the cloud off the sound and its volume lane lowers it 12 dB, through the core', async () => {
  const position = await scenario('granular', step('granular', 'position', 0.25, 0.75))

  expect(position.events.map((event) => [event.frame, event.parameterTarget])).toEqual([[0, 3], [48_000, 3]])
  expect(level(position.reference, 1.2, 1.9)).toBeGreaterThan(0.05)
  expect(level(position.automated, 1.4, 1.9)).toBeLessThan(0.01 * level(position.reference, 1.4, 1.9))
  expect(firstDifference(position.automated, position.reference)).toBeGreaterThanOrEqual(48_000)

  const volume = await scenario('granular', step('granular', 'volume', 0, -12))

  expect(firstDifference(volume.automated, volume.reference)).toBe(48_000)
  expect(level(volume.automated, 1.2, 1.9) / level(volume.reference, 1.2, 1.9)).toBeCloseTo(10 ** (-12 / 20), 1)
})

test('lane values reach the core in its own unit: seconds as milliseconds, a Sampler resonance as the filter Q, volume in dB', () => {
  const synthFx = fxOf({ track: trackInstrument('synth') })
  const samplerFx = fxOf({ track: trackInstrument('sampler') })
  const granularFx = fxOf({ track: trackInstrument('granular') })

  const values = (kind: Kind, fx: ExportFx, parameter: string, value: number) =>
    parameterEvents(playback([trackOf()], fx, [lane(laneKey(kind, parameter), [[0, value]])])).map((event) => [event.parameterTarget, event.value])

  expect(values('synth', synthFx, 'amp.attack', 0.25)).toEqual([[5, 250]])
  expect(values('synth', synthFx, 'filter.release', 1.5)).toEqual([[19, 1_500]])
  expect(values('synth', synthFx, 'filter.q', 0.4)).toEqual([[4, 0.4]])
  expect(values('sampler', samplerFx, 'amp.release', 0.5)).toEqual([[6, 500]])
  expect(values('sampler', samplerFx, 'filter.q', 0.5)).toEqual([[8, samplerFilterQFromResonance(0.5)]])
  expect(values('granular', granularFx, 'attack', 2)).toEqual([[9, 2_000]])
  expect(values('granular', granularFx, 'volume', -12)).toEqual([[8, -12]])
})

test('a ramp is sets at a fixed 120-frame interval ending exactly on its point, never more than two per render block', () => {
  const fx = fxOf({ track: trackInstrument('sampler') })
  const events = parameterEvents(playback([trackOf()], fx, [lane(laneKey('sampler', 'output.gain'), [[0, 0, 'linear'], [1, 4, 'linear']])]))
  const frames = events.map((event) => event.frame)
  const perBlock = new Map<number, number>()

  for (const frame of frames) perBlock.set(Math.floor(frame / 128), (perBlock.get(Math.floor(frame / 128)) ?? 0) + 1)
  expect(frames.slice(0, 4)).toEqual([0, 120, 240, 360])
  expect(frames.at(-1)).toBe(48_000)
  expect(events.at(-1)?.value).toBe(4)
  expect(Math.max(...perBlock.values())).toBeLessThanOrEqual(2)
  events.forEach((event) => expect(event.value).toBeCloseTo(4 * event.frame / 48_000, 5))
})

test('a lane follows the instrument its track plays now: a replaced kind, a new instance or a disabled lane sets nothing', () => {
  const envelope = lane(laneKey('synth', 'filter.frequency'), [[0, 800]])
  const events = (fx: ExportFx, envelopes: AutomationEnvelope[]) => playback([trackOf()], fx, envelopes).filter((event) => event.type !== 'note-on' && event.type !== 'note-off')

  expect(events(fxOf({ track: trackInstrument('synth') }), [envelope])).toHaveLength(1)
  expect(events(fxOf({ track: trackInstrument('sampler') }), [envelope])).toEqual([])
  expect(events(fxOf({ track: trackInstrument('granular') }), [envelope])).toEqual([])
  expect(events(fxOf({ track: trackInstrument('synth', 'replacement') }), [envelope])).toEqual([])
  expect(events(fxOf({ track: trackInstrument('synth') }), [{ ...envelope, enabled: false }])).toEqual([])
  expect(events(fxOf({}), [envelope])).toEqual([])
})

test('two instruments of one kind move only their own lane', () => {
  const fx = fxOf({ a: trackInstrument('synth', 'one'), b: trackInstrument('synth', 'two') })
  const events = parameterEvents(playback([trackOf('a'), trackOf('b')], fx, [lane(laneKey('synth', 'output.gain', 'b', 'two'), [[0, 0.25]], true, 'b')]))

  expect(events.map((event) => [event.target.trackId, event.parameterTarget, event.value])).toEqual([['b', 1, 0.25]])
})

test('an out-of-range lane value is held inside the core range, not refused with its block', async () => {
  const wild = lane(laneKey('sampler', 'output.gain'), [[0, 1], [1, 99]])
  const played = playback([trackOf()], fxOf({ track: trackInstrument('sampler') }), [wild])

  expect(parameterEvents(played).map((event) => event.value)).toEqual([1, 4])
  expect(level((await render('sampler', played))[0], 1.2, 1.9)).toBeGreaterThan(0)
})

test('a note that starts before the first lane point plays the first point from its start', async () => {
  const late = lane(laneKey('synth', 'filter.frequency'), [[1, 300]])
  const fx = fxOf({ track: trackInstrument('synth') })
  const schedule = playback([trackOf()], fx, [late])

  expect(parameterEvents(schedule).map((event) => [event.frame, event.value])).toEqual([[0, 300], [48_000, 300]])
  const played = (await render('synth', schedule))[0]
  const plain = (await render('synth', playback([trackOf()], fx, [])))[0]

  expect(level(played, 0.2, 0.9)).toBeLessThan(0.7 * level(plain, 0.2, 0.9))
})

test('export and playback compile the same lane events for every kind, and the core renders them bit for bit', async () => {
  for (const kind of kinds) {
    const fx = fxOf({ track: trackInstrument(kind) })
    const parameter = kind === 'granular' ? 'volume' : 'output.gain'
    const envelope = lane(laneKey(kind, parameter), [[0, kind === 'granular' ? 0 : 1], [0.5, kind === 'granular' ? -6 : 0.5, 'linear'], [0.75, kind === 'granular' ? -12 : 0.25]])
    const played = playback([trackOf()], fx, [envelope])
    const sent = exported([trackOf()], fx, [envelope])
    const snapshotAutomation = compilePortableExportAutomation({ envelopes: [envelope], instruments: instrumentIdentities(fx.trackFx), startSec: 0, endSec: seconds, sampleRateHz, bpm, revision: 1, epoch: 1 })

    // An export ends at its range end, so the note-off the playback schedule places on that frame is not part of it.
    expect([kind, sent]).toEqual([kind, played.filter((event) => event.frame < seconds * sampleRateHz)])
    expect([kind, parameterEvents(snapshotAutomation).map(({ frame, parameterTarget, value }) => [frame, parameterTarget, value])])
      .toEqual([kind, parameterEvents(played).map(({ frame, parameterTarget, value }) => [frame, parameterTarget, value])])
    expect(parameterEvents(played).length).toBeGreaterThan(3)
    expect([kind, Array.from((await render(kind, sent))[0])]).toEqual([kind, Array.from((await render(kind, played.filter((event) => event.frame < seconds * sampleRateHz)))[0])])
  }
})

test('every compiled lane event names a parameter its instrument declares; one that it does not is refused', () => {
  const graphOf = (instrument: Instrument): AudioCoreGraphSnapshot => ({
    version: 1, revision: 1, contractHash: processorContractHash, masterNodeId: 'master', assets: [],
    nodes: [
      { id: 'track', kind: 'instrument', inputLayout: 'stereo', outputLayout: 'stereo', latencyFrames: 0, processorOrder: [], instrument: instrument.state,
        mixer: { instanceId: 100, gain: 1, pan: 0, muted: false, soloed: false, parameterTargets: mixerParameterRegistry } },
      { id: 'master', kind: 'master', inputLayout: 'stereo', outputLayout: 'stereo', latencyFrames: 0, processorOrder: [],
        mixer: { instanceId: 900, gain: 1, pan: 0, muted: false, soloed: false, parameterTargets: mixerParameterRegistry } },
    ],
    edges: [{ version: 1, id: 'track-master', fromNodeId: 'track', toNodeId: 'master', gain: 1, kind: 'output', tap: 'post-fader', sidechain: false, pdcDelayFrames: 0 }],
  })

  for (const kind of kinds) {
    const graph = graphOf(renders[kind]())
    const target: Extract<PortableFrameScheduleEvent, { type: 'instrument-parameter' }>['target'] = { kind: 'instrument', trackId: 'track' }

    expect(targetReasons({ frame: 0, sequence: 1, type: 'instrument-parameter', target, parameterTarget: 3, value: 1 }, graph)).toEqual([])
    expect(targetReasons({ frame: 0, sequence: 1, type: 'instrument-parameter', target, parameterTarget: 19, value: 1 }, graph).length).toBe(kind === 'synth' ? 0 : 1)
    expect(targetReasons({ frame: 0, sequence: 1, type: 'instrument-parameter', target, parameterTarget: 25, value: 1 }, graph)).toHaveLength(1)
  }
})

test('a project with an enabled Synth lane is a supported portable export, with the lane in its automation', () => {
  const fx = fxOf({ track: trackInstrument('synth') })

  const result = compilePortableExportSnapshot({
    tracks: [trackOf()], bpm, range: { mode: 'custom', startSec: 0, endSec: seconds }, sampleRateHz, revision: 1, epoch: 1, firstSequence: 1,
    fx, allowInstruments: true, automationEnvelopes: [step('synth', 'filter.frequency', 8_000, 300)],
  })

  if (!result.supported) throw new Error(result.reasons.join('\n'))
  expect(parameterEvents(result.automation).map((event) => [event.frame, event.parameterTarget, event.value])).toEqual([[0, 3, 8_000], [48_000, 3, 300]])
})

// A stop, seek or loop restart opens a new transport epoch. What the lanes set is gone with it: the parameter is back at its knob value
// unless a lane of the new position sets it again. Rendered in the wasm core: a 1 s lane on the first segment, then a restart.
const restartRenders = async (kind: Kind, parameter: string, before: number, after: number) => {
  const fx = fxOf({ track: trackInstrument(kind) })
  const lanes = [lane(laneKey(kind, parameter), [[0, before], [0.5, after]])]
  const restartFrame = 24_000 * 2
  const frames = restartFrame + 24_000 * 2
  const laneRun = playback([trackOf()], fx, lanes).filter((event) => event.frame < restartFrame)
  const plainRun = playback([trackOf()], fx, [])
  const knobRestart = playback([trackOf()], fx, [])
  const laneRestart = playback([trackOf()], fx, lanes)

  const render = async (first: readonly PortableFrameScheduleEvent[], second: readonly PortableFrameScheduleEvent[]) =>
    (await renderInstrument(renders[kind](), sampleRateHz, { frames, notes: [], schedule: first, restart: { frame: restartFrame, schedule: second } }))[0]

  return {
    automated: await render(laneRun, knobRestart),
    reference: await render(plainRun, knobRestart),
    heldByLane: await render(laneRun, laneRestart),
    restartFrame,
  }
}

const restartCases: readonly (readonly [Kind, string, number, number])[] = [
  ['synth', 'output.gain', 1, 0.25],
  ['synth', 'filter.frequency', 8_000, 300],
  ['sampler', 'output.gain', 1, 0.25],
  ['sampler', 'output.pan', 0, 1],
  ['granular', 'volume', 0, -12],
  ['granular', 'position', 0.25, 0.75],
]

test.each(restartCases)('after a restart with no lane left, a %s %s lane is back at its knob value in the wasm core', async (kind, parameter, before, after) => {
  const { automated, reference, heldByLane, restartFrame } = await restartRenders(kind, parameter, before, after)
  const settled = restartFrame + 9_600
  const firstSegment = (signal: Float32Array) => level(signal, 0.9, 0.99)
  const secondSegment = (signal: Float32Array) => rms(signal, settled, signal.length)

  console.log('RESTART', kind, parameter, 'lane effect before the restart', (firstSegment(automated) / firstSegment(reference)).toFixed(4), 'after the restart', (secondSegment(automated) / secondSegment(reference)).toFixed(6), 'lane held through a restart that still has it', (secondSegment(heldByLane) / secondSegment(reference)).toFixed(4))
  expect(Math.abs(firstSegment(automated) / firstSegment(reference) - 1)).toBeGreaterThan(0.01)
  expect(secondSegment(automated) / secondSegment(reference)).toBeCloseTo(1, 4)
  // findIndex finds no differing sample: the settled render equals the one of an instrument no lane ever touched, bit for bit.
  expect(firstDifference(automated.subarray(settled), reference.subarray(settled))).toBe(-1)
})

// Envelope times are not captured when a note starts: the core reads them from the running instrument every frame. A lane that moved after
// the note began and before it was released sets how that note releases (the state's release is 50 ms; the lane moves it to 2 s at 0.25 s).
test('an envelope-time lane that moved before the release sets the release of a held note', async () => {
  const fx = fxOf({ track: trackInstrument('synth') })
  const note = [trackOf('track', 1)]
  const envelope = lane(laneKey('synth', 'amp.release'), [[0, 0.05], [0.25, 2]])
  const withLane = (await renderInstrument(renders.synth(), sampleRateHz, { frames: seconds * sampleRateHz, notes: [], schedule: playback(note, fx, [envelope]) }))[0]
  const without = (await renderInstrument(renders.synth(), sampleRateHz, { frames: seconds * sampleRateHz, notes: [], schedule: playback(note, fx, []) }))[0]

  // The note is held for 0.5 s and released there.
  console.log('RELEASE held ratio', (level(withLane, 0.3, 0.45) / level(without, 0.3, 0.45)).toFixed(4), 'tail with lane', level(withLane, 0.6, 0.8).toFixed(4), 'without', level(without, 0.6, 0.8).toFixed(6))
  expect(level(withLane, 0.3, 0.45) / level(without, 0.3, 0.45)).toBeCloseTo(1, 3)
  expect(level(without, 0.6, 0.8)).toBeLessThan(0.001)
  expect(level(withLane, 0.6, 0.8)).toBeGreaterThan(0.1)
})
