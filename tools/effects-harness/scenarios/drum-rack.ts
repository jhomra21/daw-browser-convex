// Acceptance tests SMP-2, SMP-4 and DRM-2 (f) from instruments-research-2026-11-27/sampler-drum-rack.md for the Drum Rack, rendered through
// the production wasm core: a long pad sample under a short note, the voice-steal click and one voice per pad.
import { levelBelowPeakDb } from '../instrument-dsp'
import { peakAbs } from '../dsp'
import { instruments, sampleAsset } from '../instruments'
import type { Family } from './index'
import type { Scenario } from '../harness'
import { constant, sine } from '../signals'

const rates = [48000] as const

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

export const drumRack: Family = {
  scenarios: [shortNote, padModes, hatPattern],
  notEncoded: [
    'DRM-1 pad controls (detune, AHD, reverse, solo); SMP-3 resampler on pads.',
  ],
}
