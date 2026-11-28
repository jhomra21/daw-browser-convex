// Acceptance tests S2-S5 (f) from instruments-research-2026-11-27/synth.md: alias ratio, envelope stage times, a held-note sustain change,
// voice-steal click and filter peak gain, rendered through the production wasm core. The core's synth does not meet most of them yet.
import { gainsDb, peakGainDb, decayTimeSec, inharmonicRatioDb, releaseTimeSec, sineEnvelope, stepRatio } from '../instrument-dsp'
import { peakFrame } from '../dsp'
import { instruments, synthTarget } from '../instruments'
import type { Family } from './index'
import type { Scenario } from '../harness'
import type { InstrumentNote } from '../render-instrument'
import type { SynthParamsUpdate } from '../../../packages/shared/src/synth-params'
import { synthFilterMagnitude, synthResonanceForOldQ } from '../../../packages/shared/src/synth-filter'
import type { SynthFilterCurve } from '../../../packages/shared/src/synth-filter'

// A pitch and the detune on it that put the oscillator on exactly `frequencyHz` (the synth's note table is 12-TET at A4 = 440 Hz).
const tuned = (frequencyHz: number) => {
  const cents = 1200 * Math.log2(frequencyHz / 440)
  const pitch = Math.round(69 + cents / 100)

  return { pitch, detuneCents: cents - 100 * (pitch - 69) }
}

const bare: SynthParamsUpdate = { filter: { enabled: false }, ampEnvelope: { attackSec: 0, decaySec: 0, sustain: 1, releaseSec: 0.05 } }

const alias: Scenario = {
  effect: 'synth',
  name: 's5-saw-alias-ratio',
  rates: [48000],
  run: async (h) => {
    const size = 65536
    const start = Math.round(0.25 * h.rate)

    // 1000 Hz is nudged: at 48 and 96 kHz every alias of an exact 1000 Hz saw lands on a harmonic and would count as one.
    for (const frequencyHz of [440, 1000.7, 2094, 4186, 7902]) {
      const { pitch, detuneCents } = tuned(frequencyHz)
      const synth = instruments.synth({ ...bare, oscillators: [{ wave: 'sawtooth', level: 1, detuneCents }, { enabled: false }] })
      const output = await h.renderInstrument(synth, { frames: start + size, notes: [{ frame: 0, pitch, velocity: 1 }] })
      const ratio = inharmonicRatioDb(output[0], frequencyHz, h.rate, start, size)
      const name = `saw ${frequencyHz} Hz inharmonic / harmonic energy`

      if (frequencyHz === 4186) h.atMost(name, ratio, -40, 'dB', 'S5')
      else if (frequencyHz === 1000.7) h.atMost(name, ratio, -50, 'dB', 'S5')
      else h.info(name, ratio, 'dB', 'engine before: 440 -35.2, 2094 -28.3, 7902 -26.4 (D4)')
    }
  },
}

// A sine of exactly 100 frames per cycle makes the one-period RMS window an exact envelope (instrument-dsp.ts sineEnvelope).
const envelopes: Scenario = {
  effect: 'synth',
  name: 's2-envelope-stage-times',
  rates: [48000],
  run: async (h) => {
    const period = 100
    const { pitch, detuneCents } = tuned(h.rate / period)
    const offFrame = Math.round(0.6 * h.rate)

    const envelope = async (sustain: number) => {
      const synth = instruments.synth({
        filter: { enabled: false }, oscillators: [{ wave: 'sine', level: 1, detuneCents }, { enabled: false }],
        ampEnvelope: { attackSec: 0, decaySec: 0.1, sustain, releaseSec: 0.1 },
      })

      const output = await h.renderInstrument(synth, { frames: h.rate, notes: [{ frame: 0, pitch, velocity: 1, offFrame }] })

      return { output, envelope: sineEnvelope(output[0], period) }
    }

    // Sustain 1 never decays: its plateau is the note's peak amplitude, whatever the velocity and level gains are.
    const plateau = (await envelope(1)).envelope[Math.round(0.3 * h.rate)]

    for (const sustain of [0, 0.5, 0.9]) {
      const { output, envelope: raw } = await envelope(sustain)
      const normalised = raw.map((value) => value / plateau)
      await h.wav(`sustain-${sustain}`, output)
      h.within(`decay 100 ms to sustain ${sustain}`, 1000 * decayTimeSec(normalised, h.rate, period, 0, sustain), 100, 2, 'ms', 'S2: max(1 ms, 2%)')

      // From sustain 0 the note-off level is 0: there is nothing to release.
      if (sustain > 0) h.within(`release 100 ms from sustain ${sustain}`, 1000 * releaseTimeSec(normalised, h.rate, period, offFrame), 100, 2, 'ms', 'S2: note-off to -60 dB')
    }
  },
}

const sustainChange: Scenario = {
  effect: 'synth',
  name: 's2-held-note-sustain-change',
  rates: [48000],
  run: async (h) => {
    const period = 100
    const { pitch, detuneCents } = tuned(h.rate / period)
    const changeFrame = Math.round(0.4 * h.rate / 128) * 128

    const render = (sustain: number, live: boolean) => h.renderInstrument(instruments.synth({
      filter: { enabled: false }, oscillators: [{ wave: 'sine', level: 1, detuneCents }, { enabled: false }],
      ampEnvelope: { attackSec: 0, decaySec: 0.01, sustain, releaseSec: 0.1 },
    }), {
      frames: h.rate, notes: [{ frame: 0, pitch, velocity: 1 }],
      parameters: live ? [{ frame: changeFrame, target: synthTarget('synth.ampSustain'), value: 0.3 }] : [],
    })

    const plateau = sineEnvelope((await render(1, false))[0], period)[Math.round(0.3 * h.rate)]
    const level = sineEnvelope((await render(0.8, true))[0], period)[changeFrame + Math.round(0.02 * h.rate)] / plateau
    h.between('level 20 ms after sustain 0.8 -> 0.3 on a held note', level, 0.297, 0.303, '', 'S2: 0.3 ± 1%')
  },
}

// The oldest voice is the victim: the steal is placed on its crest, the worst case for a hard cut.
const steal: Scenario = {
  effect: 'synth',
  name: 's3-voice-steal-click',
  rates: [48000],
  run: async (h) => {
    const window = Math.round(0.01 * h.rate)
    const held: InstrumentNote[] = Array.from({ length: 16 }, (_, index) => ({ frame: index * 128, pitch: 24 + index, velocity: 1 }))
    const render = (notes: readonly InstrumentNote[]) => h.renderInstrument(instruments.synth({ ...bare, oscillators: [{ wave: 'sine', level: 1 }, { enabled: false }] }), { frames: Math.round(0.8 * h.rate), notes })
    const searchFrom = Math.round(0.5 * h.rate)
    const victim = (await render(held.slice(0, 1)))[0]
    const stealFrame = searchFrom + peakFrame(victim.subarray(searchFrom, searchFrom + 1500))
    const stolen = await render([...held, { frame: stealFrame, pitch: 72, velocity: 1 }])
    await h.wav('steal', stolen)

    // Voices sum linearly, so the new note rendered alone is taken out: what is left is the held voices and the victim's exit, where the click is.
    // The new note's own steps (a louder 523 Hz sine than the 16 low notes before it) would otherwise count as a click.
    const newNote = (await render([{ frame: stealFrame, pitch: 72, velocity: 1 }]))[0]
    const withoutNewNote = stolen[0].map((value, index) => value - newNote[index])
    h.atMost('17th note into 16 voices, new note subtracted: largest step in 10 ms / largest step in the 50 ms before', stepRatio(withoutNewNote, stealFrame, window, 5 * window), 1.5, '', 'S3, on the victim\'s crest')
  },
}

const filterPeak: Scenario = {
  effect: 'synth',
  name: 's4-filter-peak-gain',
  rates: [48000],
  run: async (h) => {
    const frames = 4 * h.rate
    const noiseVoice: SynthParamsUpdate = { oscillators: [{ enabled: false }, { enabled: false }], noise: { enabled: true, level: 1 } }
    const notes = [{ frame: 0, pitch: 60, velocity: 1 }]
    const flat = (await h.renderInstrument(instruments.synth({ ...bare, ...noiseVoice }), { frames, notes }))[0]

    // A stored linear Q (the old RBJ peak at the cutoff is Q) migrates to the Resonance with the same peak: 0 dB for 0.7, 14.0 dB for 5, 20.0 dB for 10 (D5).
    for (const [q, peakDb] of [[0.7, 0], [5, 14], [10, 20]]) {
      const synth = instruments.synth({ ...bare, ...noiseVoice, filter: { enabled: true, mode: 'lowpass', frequencyHz: 1000, resonance: synthResonanceForOldQ(q) } })
      const filtered = (await h.renderInstrument(synth, { frames, notes }))[0]
      h.within(`low-pass peak gain, 1 kHz, stored q ${q}`, peakGainDb(filtered, flat, h.rate, 4096, 300, 3000), peakDb, 0.5, 'dB', 'S4: the old Q at the same resonant peak')
    }
  },
}

const noiseVoice: SynthParamsUpdate = { oscillators: [{ enabled: false }, { enabled: false }], noise: { enabled: true, level: 1 } }

// White noise through the filter against the analytic TPT SVF transfer function (packages/shared synthFilterMagnitude).
// A point where the analytic gain is under -40 dB is left out: the noise estimate has no resolution there.
const filterResponse: Scenario = {
  effect: 'synth',
  name: 's4-filter-magnitude-vs-analytic',
  rates: [48000],
  run: async (h) => {
    const size = 8192
    const frames = 10 * h.rate
    const notes = [{ frame: 0, pitch: 60, velocity: 1 }]
    const flat = (await h.renderInstrument(instruments.synth({ ...bare, ...noiseVoice }), { frames, notes }))[0]

    const curves: SynthFilterCurve[] = [
      { mode: 'lowpass', slope: 12, frequencyHz: 1000, resonance: 0, highpassHz: 20 },
      { mode: 'lowpass', slope: 24, frequencyHz: 1000, resonance: 0.5, highpassHz: 20 },
      { mode: 'highpass', slope: 12, frequencyHz: 1000, resonance: 0.5, highpassHz: 20 },
      { mode: 'highpass', slope: 24, frequencyHz: 1000, resonance: 0, highpassHz: 20 },
      { mode: 'lowpass', slope: 12, frequencyHz: 8000, resonance: 0.3, highpassHz: 20 },
      { mode: 'highpass', slope: 12, frequencyHz: 50, resonance: 0.3, highpassHz: 20 },
      { mode: 'lowpass', slope: 12, frequencyHz: 8000, resonance: 0, highpassHz: 400 },
      { mode: 'lowpass', slope: 24, frequencyHz: 8000, resonance: 0, highpassHz: 1000 },
    ]

    for (const curve of curves) {
      const filter = { enabled: true, mode: curve.mode, slope: curve.slope, frequencyHz: curve.frequencyHz, resonance: curve.resonance, highpassHz: curve.highpassHz }
      const filtered = (await h.renderInstrument(instruments.synth({ ...bare, ...noiseVoice, filter }), { frames, notes }))[0]
      const analyticDb = (hz: number) => 20 * Math.log10(synthFilterMagnitude(curve, hz, h.rate))
      const frequencies = [100, 300, 700, 1000, 1400, 3000, 6000, 10000].filter((hz) => analyticDb(hz) > -40)
      const measured = gainsDb(filtered, flat, h.rate, size, frequencies)
      const worst = Math.max(...measured.map((db, index) => Math.abs(db - analyticDb(frequencies[index]))))

      h.atMost(`${curve.mode} ${curve.slope} dB, fc ${curve.frequencyHz} Hz, resonance ${curve.resonance}, high-pass ${curve.highpassHz} Hz: worst gap to the analytic response over ${frequencies.length} points`, worst, 0.75, 'dB', 'S4')
    }
  },
}

// Resonance at 100% rings on its own and stays bounded; the output is finite throughout.
const selfOscillation: Scenario = {
  effect: 'synth',
  name: 's4-self-oscillation-bounded',
  rates: [48000],
  run: async (h) => {
    const frames = 6 * h.rate
    const notes = [{ frame: 0, pitch: 60, velocity: 1, offFrame: 3 * h.rate }]

    for (const slope of [12, 24] as const) {
      const synth = instruments.synth({ ...bare, ...noiseVoice, filter: { enabled: true, mode: 'lowpass', slope, frequencyHz: 1000, resonance: 1 } })
      const output = (await h.renderInstrument(synth, { frames, notes }))[0]
      const peak = output.reduce((largest, value) => Math.max(largest, Math.abs(value)), 0)

      h.atMost(`${slope} dB low-pass at resonance 100%: peak`, Number.isFinite(peak) ? peak : Infinity, 6, '', 'S4: bounded by the filter memory limit')
    }
  },
}

// A 100 Hz sine, well under both cutoffs so its own level does not change, through a low-pass whose cutoff jumps from 800 Hz to 6 kHz:
// the step in the output at the jump, against the steady state before it.
const cutoffZipper: Scenario = {
  effect: 'synth',
  name: 's4-cutoff-step-no-zipper',
  rates: [48000],
  run: async (h) => {
    const { pitch, detuneCents } = tuned(100)
    const jump = Math.round(0.5 * h.rate)
    const window = Math.round(0.01 * h.rate)

    for (const slope of [12, 24] as const) {
      const synth = instruments.synth({ ...bare, oscillators: [{ wave: 'sine', level: 1, detuneCents }, { enabled: false }], filter: { enabled: true, mode: 'lowpass', slope, frequencyHz: 800, resonance: 0.6 } })
      const output = await h.renderInstrument(synth, { frames: h.rate, notes: [{ frame: 0, pitch, velocity: 1 }], parameters: [{ frame: jump, target: synthTarget('synth.filterCutoffHz'), value: 6000 }] })

      h.atMost(`${slope} dB, cutoff 800 Hz to 6 kHz on a 100 Hz sine: largest step in 10 ms / largest step in the 50 ms before`, stepRatio(output[0], jump, window, 5 * window), 2, '', 'S4')
    }
  },
}

export const synth: Family = {
  scenarios: [alias, envelopes, sustainChange, steal, filterPeak, filterResponse, selfOscillation, cutoffZipper],
  notEncoded: [
    'S4 fast cutoff modulation and NaN fuzz; S5 harmonic amplitudes against 1/n; S6-S12 (voice modes, modulation, pitch bend, velocity, safety).',
  ],
}
