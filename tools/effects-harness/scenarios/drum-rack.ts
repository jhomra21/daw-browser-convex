// Acceptance tests SMP-2, SMP-4 and DRM-1 and DRM-2 (f) from instruments-research-2026-11-27/sampler-drum-rack.md for the Drum Rack, rendered through
// the production wasm core: a long pad sample under a short note, the voice-steal click and one voice per pad.
import { levelBelowPeakDb, worstSpurDb } from '../instrument-dsp'
import { peakAbs, toneFit } from '../dsp'
import { instruments, sampleAsset } from '../instruments'
import type { Family } from './index'
import type { Scenario } from '../harness'
import { constant, linearToDb, noise, sine } from '../signals'
import type { DrumRackPadParams } from '../../../packages/shared/src/drum-rack-params'

const rates = [48000] as const
const nativeBinary = new URL('../../../native/build/audio-core-debug/audio-core/daw-drum-rack-pads-test', import.meta.url).pathname

const shortNote: Scenario = {
  effect: 'drum-rack',
  name: 'smp4-pad-short-note',
  rates,
  run: async (h) => {
    const rack = instruments.drumRack(sampleAsset('sine2s', h.rate, sine(2 * h.rate, 440, h.rate, 0.5)))
    const output = await h.renderInstrument(rack, { frames: Math.round(1.2 * h.rate), notes: [{ frame: 0, pitch: 36, velocity: 1, offFrame: Math.round(0.1 * h.rate) }] })
    await h.wav('short-note', output)
    h.atLeast('2 s pad sample, 0.1 s note: level 0.3 to 1.1 s re peak', levelBelowPeakDb(output[0], Math.round(0.3 * h.rate), Math.round(1.1 * h.rate)), -30, 'dB', 'SMP-4: Trigger plays to the end')
  },
}

// A closed hat on every 16th at 120 bpm with a 2 s sample: every earlier hit would still sound if hits stacked. On a constant sample the
// level is the number of voices times one voice's level, read 50 ms after each hit, once the 6 ms retrigger fade is over.
const hatPattern: Scenario = {
  effect: 'drum-rack',
  name: 'drm2-hat-pattern-one-voice-per-pad',
  rates,
  run: async (h) => {
    const rack = instruments.drumRack(sampleAsset('constant2s', h.rate, constant(2 * h.rate, 0.25)))
    const sixteenth = Math.round(0.125 * h.rate)
    const hat = 42
    const hits = Array.from({ length: 32 }, (_, index) => ({ frame: index * sixteenth, pitch: hat, velocity: 1 }))
    const [pattern, single] = await Promise.all([h.renderInstrument(rack, { frames: 32 * sixteenth, notes: hits }), h.renderInstrument(rack, { frames: sixteenth, notes: [hits[0]] })])
    const oneVoice = peakAbs(single[0].subarray(Math.round(0.05 * h.rate), sixteenth))
    let most = 0

    for (const { frame } of hits) most = Math.max(most, Math.abs(pattern[0][frame + Math.round(0.05 * h.rate)]) / oneVoice)

    await h.wav('hats', pattern)
    h.atMost('voices of the hat pad 50 ms after a hit (level / one voice\'s level), worst of 32 hits', most, 1.05, 'voices', 'DRM-2: at most one active voice per pad')
  },
}

const padModes: Scenario = {
  effect: 'drum-rack',
  name: 'smp4-pad-gate-short-note',
  rates,
  run: async (h) => {
    const rack = instruments.drumRack(sampleAsset('sine2s', h.rate, sine(2 * h.rate, 440, h.rate, 0.5)), 'gate')
    const output = await h.renderInstrument(rack, { frames: Math.round(1.2 * h.rate), notes: [{ frame: 0, pitch: 36, velocity: 1, offFrame: Math.round(0.1 * h.rate) }] })
    await h.wav('gate-short-note', output)
    h.atMost('Gate pad, 0.1 s note: level 0.3 to 1.1 s re peak', levelBelowPeakDb(output[0], Math.round(0.3 * h.rate), Math.round(1.1 * h.rate)), -60, 'dB', 'SMP-4: Gate releases at the note-off')
  },
}

// SMP-3 on pads: a 10 kHz sample a semitone up through the rack's Interpolation (the rack default is Good).
const padInterpolation: Scenario = {
  effect: 'drum-rack',
  name: 'smp3-pad-interpolation',
  rates,
  run: async (h) => {
    const size = 32768
    const from = Math.round(0.2 * h.rate)
    const asset = sampleAsset('sine10k', h.rate, sine(2 * h.rate, 10000, h.rate, 0.5))
    const shiftedHz = 10000 * 2 ** (1 / 12)

    const render = (options: { interpolation?: 'normal' | 'good' | 'best'; transpose: number }) =>
      h.renderInstrument(instruments.drumRack(asset, 'trigger', options), { frames: from + size, notes: [{ frame: 0, pitch: 36, velocity: 1 }] })

    const [root, normal, good, best, byDefault] = await Promise.all([render({ transpose: 0 }), ...(['normal', 'good', 'best'] as const).map((interpolation) => render({ interpolation, transpose: 1 })), render({ transpose: 1 })])
    const reference = toneFit(root[0], 10000, h.rate, from, from + size).amplitude

    await h.wav('best-plus-one-semitone', best)
    h.info('Normal: worst spur, 10 kHz one semitone up', worstSpurDb(normal[0], shiftedHz, h.rate, from, size), 'dB', 'the linear read, for comparison')
    h.atMost('Good: worst spur, 10 kHz one semitone up', worstSpurDb(good[0], shiftedHz, h.rate, from, size), -60, 'dB', 'SMP-3 (Good)')
    h.atMost('Best: worst spur, 10 kHz one semitone up', worstSpurDb(best[0], shiftedHz, h.rate, from, size), -70, 'dB', 'SMP-3 (Best)')
    h.within('Best: level against the unshifted pad', linearToDb(toneFit(best[0], shiftedHz, h.rate, from, from + size).amplitude / reference), 0, 0.3, 'dB', 'SMP-3 (Best)')
    h.atMost('default rack: worst spur, 10 kHz one semitone up', worstSpurDb(byDefault[0], shiftedHz, h.rate, from, size), -60, 'dB', 'the rack defaults to Good')
  },
}

// Instruments Phase 2 step 2c: a 128-pad rack with a distinct constant sample per pad. Note n must answer with pad n's sample on the wasm core
// (level n+1 times note 0's) and with the same level as the native core, whose test binary plays the same schedule.
const everyNote: Scenario = {
  effect: 'drum-rack',
  name: 'pads128-every-note-plays-its-pad',
  rates,
  run: async (h) => {
    const slot = 1024
    const from = 64
    const to = 400
    const assets = Array.from({ length: 128 }, (_, note) => sampleAsset(`pad-sample-${note}`, h.rate, constant(480, (note + 1) / 256)))
    const notes = assets.map((_, note) => ({ frame: note * slot, pitch: note, velocity: 1 }))
    const output = await h.renderInstrument(instruments.drumRackPerPad(assets), { frames: 128 * slot, notes })
    const level = (note: number) => output[0].subarray(note * slot + from, note * slot + to).reduce((sum, value) => sum + value, 0) / (to - from)
    const unit = level(0)
    let worstRatio = 0

    for (let note = 0; note < 128; note += 1) worstRatio = Math.max(worstRatio, Math.abs(level(note) / unit / (note + 1) - 1))

    await h.wav('every-note', output)
    h.atMost('128 pads: worst deviation of a note\'s level from (note + 1) x note 0\'s', worstRatio, 0.01, 'ratio', 'each note 0..127 plays its own pad\'s sample')

    const native = Bun.spawnSync([nativeBinary, 'levels'])

    if (native.exitCode !== 0) throw new Error('native test binary missing: cmake --build --preset audio-core-debug')

    const nativeLevels = native.stdout.toString().trim().split('\n').map(Number)
    let worstApart = 0

    for (let note = 0; note < 128; note += 1) worstApart = Math.max(worstApart, Math.abs(level(note) / nativeLevels[note] - 1))

    h.atMost('128 pads: worst difference between the wasm and native level of a note', worstApart, 0.01, 'ratio', 'wasm and native play the same pad on every note')
  },
}

// DRM-1 (f): the pad envelope and Reverse, on a constant 2 s sample (so the level is the envelope) and on noise. Times are read from the
// first frame past a level, so they carry no more than a frame of error.
const padEnvelope: Scenario = {
  effect: 'drum-rack',
  name: 'drm1-attack-hold-decay',
  rates,
  run: async (h) => {
    const asset = sampleAsset('constant2s', h.rate, constant(2 * h.rate, 0.25))
    const ms = (frames: number) => 1000 * frames / h.rate
    const notes = [{ frame: 0, pitch: 36, velocity: 1 }]
    const frames = Math.round(1.5 * h.rate)
    const render = (pad: Partial<DrumRackPadParams>) => h.renderInstrument(instruments.drumRack(asset, 'trigger', { pad }), { frames, notes })

    const [attack, decay, hold] = await Promise.all([
      render({ attackMs: 50 }),
      render({ decayMs: 200 }),
      render({ holdMs: 100, decayMs: 200 }),
    ])

    await h.wav('attack-50ms', attack)
    await h.wav('decay-200ms', decay)
    const steady = peakAbs(attack[0])
    const firstAbove = (signal: Float32Array, level: number) => signal.findIndex((value) => Math.abs(value) >= level)
    const lastAbove = (signal: Float32Array, level: number) => signal.findLastIndex((value) => Math.abs(value) >= level)

    h.within('Attack 50 ms: time to reach 99.9% of the level', ms(firstAbove(attack[0], 0.999 * steady)), 50, 1, 'ms', 'DRM-1: attack within 1 ms of the setting')

    // Hold is infinite until the rack sets one, so Decay 200 ms is read from the start of the hold here: the level is flat until then.
    const heldFrom = firstAbove(hold[0], 0.999 * steady)
    const heldUntil = lastAbove(hold[0], 0.999 * steady)

    h.within('Hold 100 ms, Decay 200 ms: time at the full level', ms(heldUntil - heldFrom), 100, 1, 'ms', 'DRM-1: Hold keeps the level')
    h.within('Hold 100 ms, Decay 200 ms: time the level falls to -60 dB, after the hold', ms(lastAbove(hold[0], 0.001 * steady) - heldUntil), 200, 10, 'ms', 'DRM-1: decay to -60 dB at the setting within 5%')
    h.atLeast('default Hold (infinite), Decay 200 ms: level at 1 s re peak', levelBelowPeakDb(decay[0], Math.round(0.9 * h.rate), Math.round(1.1 * h.rate)), -0.1, 'dB', 'DRM-1: an infinite Hold plays to the end')
  },
}

const padReverse: Scenario = {
  effect: 'drum-rack',
  name: 'drm1-reverse-equals-reversed-source',
  rates,
  run: async (h) => {
    const source = noise(Math.round(0.5 * h.rate), 0.4, 7)
    const asset = sampleAsset('noise500ms', h.rate, source)
    const frames = source.length + 2000
    const [forward, reversed] = await Promise.all([false, true].map((reverse) => h.renderInstrument(instruments.drumRack(asset, 'trigger', { pad: { reverse } }), { frames, notes: [{ frame: 0, pitch: 36, velocity: 1 }] })))
    const expected = Float32Array.from(source).reverse()

    await h.wav('reverse', reversed)
    // The gain between the render and its source is the pad's pan and gain, so the reversed render is fitted to the reversed source by one gain.

    const residualDb = (output: Float32Array, reference: Float32Array) => {
      let [dot, power] = [0, 0]

      // Leave out the first and last 200 frames: the 6 ms retrigger fade and the end fade every pad has.
      const [from, to] = [200, reference.length - 200]

      for (let n = from; n < to; n += 1) { dot += output[n] * reference[n]; power += reference[n] * reference[n] }

      const gain = dot / power
      let error = 0

      for (let n = from; n < to; n += 1) error += (output[n] - gain * reference[n]) ** 2

      return 10 * Math.log10(error / (gain * gain * power))
    }

    h.atMost('Reverse: residual of the output against the reversed source, one gain fitted', residualDb(reversed[0], expected), -90, 'dB', 'DRM-1: reverse output equals the reversed source within -90 dB')
    h.atMost('forward (control): residual of the output against the source', residualDb(forward[0], Float32Array.from(source)), -90, 'dB', 'the same fit without Reverse')
  },
}

export const drumRack: Family = {
  scenarios: [shortNote, padModes, hatPattern, padInterpolation, everyNote, padEnvelope, padReverse],
  notEncoded: [
    'DRM-1 Detune, Solo and Vel>Vol (covered by the compiler and core tests, not by a harness row).',
  ],
}
