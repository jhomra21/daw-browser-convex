// Acceptance tests S2-S5 (f) from instruments-research-2026-11-27/synth.md: alias ratio, envelope stage times, a held-note sustain change,
// voice-steal click and filter peak gain, rendered through the production wasm core. The core's synth does not meet most of them yet.
import { peakFrequencyHz, gainsDb, peakGainDb, decayTimeSec, spectralPeaksHz, inharmonicRatioDb, releaseTimeSec, sineEnvelope, stepRatio } from '../instrument-dsp'
import { hann, maxAbsDiff, peakFrame, rms, spectrum } from '../dsp'
import { instruments, synthTarget } from '../instruments'
import type { Family } from './index'
import type { Scenario } from '../harness'
import type { InstrumentNote, InstrumentRenderOptions } from '../render-instrument'
import type { SynthLfoWave, SynthParamsUpdate } from '../../../packages/shared/src/synth-params'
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

// ---- S6 voice modes ----------------------------------------------------------------------------------------------------------------

const sine: SynthParamsUpdate = { ...bare, oscillators: [{ wave: 'sine', level: 1, detuneCents: 0 }, { enabled: false }] }
const cents = (hz: number, referenceHz: number) => 1200 * Math.log2(hz / referenceHz)

// Frequency of a sine over [from, from + length) from its linearly interpolated rising zero crossings.
const crossingHz = (signal: Float32Array, rate: number, from: number, length: number) => {
  const crossings: number[] = []

  for (let n = from; n < from + length - 1; n += 1) {
    if (signal[n] < 0 && signal[n + 1] >= 0) crossings.push(n + -signal[n] / (signal[n + 1] - signal[n]))
  }

  return crossings.length < 2 ? 0 : (crossings.length - 1) * rate / (crossings[crossings.length - 1] - crossings[0])
}

// Power of the strongest line within 3% of `hz`, in dB, over a Hann window.
const toneDb = (signal: Float32Array, hz: number, rate: number, from: number, size: number) => {
  const { re, im } = spectrum(signal.subarray(from, from + size), size, hann(size))
  let power = 0

  for (let bin = Math.floor(0.97 * hz * size / rate); bin <= Math.ceil(1.03 * hz * size / rate); bin += 1) power = Math.max(power, re[bin] ** 2 + im[bin] ** 2)

  return 10 * Math.log10(power + 1e-30)
}

const noteHz = (pitch: number) => 440 * 2 ** ((pitch - 69) / 12)

const voiceSteal: Scenario = {
  effect: 'synth',
  name: 's6-steal-vs-capacity',
  rates: [48000],
  run: async (h) => {
    const size = 8192
    const from = Math.round(0.4 * h.rate)
    const notes = (pitches: readonly number[]): InstrumentNote[] => pitches.map((pitch, index) => ({ frame: index * 480, pitch, velocity: 1 }))
    const render = async (update: SynthParamsUpdate, pitches: readonly number[]) => (await h.renderInstrument(instruments.synth({ ...sine, ...update }), { frames: Math.round(0.6 * h.rate), notes: notes(pitches) }))[0]

    // Voices count sub-voices: Poly 4 holds four notes, a fifth takes the oldest; Unison 8 holds two notes of four voices.
    const poly = await render({ voiceMode: 'poly', polyphony: 4 }, [48, 55, 62, 69, 76])
    h.atMost('Poly 4 voices, 5th note: the oldest note is silent after its fade (re the 2nd)', toneDb(poly, noteHz(48), h.rate, from, size) - toneDb(poly, noteHz(55), h.rate, from, size), -60, 'dB', 'S6')
    const polyHeld = await render({ voiceMode: 'poly', polyphony: 4 }, [48, 55, 62, 69])
    h.atLeast('Poly 4 voices, 4 notes: the oldest note still sounds (re the 2nd)', toneDb(polyHeld, noteHz(48), h.rate, from, size) - toneDb(polyHeld, noteHz(55), h.rate, from, size), -6, 'dB', 'S6')

    const unison = await render({ voiceMode: 'unison', polyphony: 8 }, [48, 55, 62])
    h.atMost('Unison 8 voices, 3rd note: the whole oldest group is silent (re the 2nd)', toneDb(unison, noteHz(48), h.rate, from, size) - toneDb(unison, noteHz(55), h.rate, from, size), -60, 'dB', 'S6')
    const unisonHeld = await render({ voiceMode: 'unison', polyphony: 8 }, [48, 55])
    const unisonAlone = await render({ voiceMode: 'unison', polyphony: 8 }, [48])
    h.atLeast('Unison 8 voices, 2 notes: the oldest group keeps its level (re the same note alone)', toneDb(unisonHeld, noteHz(48), h.rate, from, size) - toneDb(unisonAlone, noteHz(48), h.rate, from, size), -1, 'dB', 'S6')
  },
}

const monoLegato: Scenario = {
  effect: 'synth',
  name: 's6-mono-legato-level',
  rates: [48000],
  run: async (h) => {
    const window = Math.round(0.01 * h.rate)
    const sustain = 0.6
    const update: SynthParamsUpdate = { ...sine, voiceMode: 'mono', thickness: 0, ampEnvelope: { attackSec: 0.05, decaySec: 0.05, sustain, releaseSec: 0.05 } }
    const notes: InstrumentNote[] = [{ frame: 0, pitch: 60, velocity: 1, offFrame: Math.round(0.9 * h.rate) }, { frame: Math.round(0.5 * h.rate), pitch: 67, velocity: 1, offFrame: Math.round(1.3 * h.rate) }]
    const plateau = rms((await h.renderInstrument(instruments.synth(update), { frames: h.rate, notes: notes.slice(0, 1) }))[0], Math.round(0.3 * h.rate), Math.round(0.4 * h.rate))

    for (const legato of [true, false]) {
      const output = (await h.renderInstrument(instruments.synth({ ...update, legato }), { frames: Math.round(1.5 * h.rate), notes }))[0]
      let lowest = Infinity

      // Between the second note-on (0.5 s) and the first note-off (0.9 s) both notes are held.
      for (let from = Math.round(0.5 * h.rate); from + window < Math.round(0.9 * h.rate); from += window) lowest = Math.min(lowest, rms(output, from, from + window) / plateau)

      if (legato) h.atLeast('Mono legato, overlapping notes: lowest 10 ms level / sustain level', lowest, 0.9, '', 'S6: 0.9 x sustain')
      else h.info('Mono without legato, overlapping notes: lowest 10 ms level / sustain level', lowest, '', 'the second note re-attacks')
    }
  },
}

const glide: Scenario = {
  effect: 'synth',
  name: 's6-glide-time',
  rates: [48000],
  run: async (h) => {
    const glideSec = 0.2
    const start = Math.round(0.5 * h.rate)

    const output = (await h.renderInstrument(
      instruments.synth({ ...sine, voiceMode: 'mono', legato: true, glideMs: 1000 * glideSec }),
      { frames: h.rate, notes: [{ frame: 0, pitch: 60, velocity: 1, offFrame: Math.round(0.9 * h.rate) }, { frame: start, pitch: 72, velocity: 1, offFrame: Math.round(0.95 * h.rate) }] },
    ))[0]

    const window = Math.round(0.01 * h.rate)
    const target = noteHz(72)
    const hz = (seconds: number) => crossingHz(output, h.rate, start + Math.round(seconds * h.rate), window)

    h.within('before the second note: pitch of note 1', cents(crossingHz(output, h.rate, start - 2 * window, window), noteHz(60)), 0, 3, 'ct', 'S6')
    // The ramp is linear in log-frequency: half way through the glide the pitch is half way up.
    h.within('half way through the glide: pitch above note 1', cents(hz(glideSec / 2 - 0.005), noteHz(60)), 600, 40, 'ct', 'S6: log-domain ramp')
    h.within('2% of the glide time after its end: pitch above the target', cents(hz(glideSec * 1.02), target), 0, 3, 'ct', 'S6: target within 2% of glide time')
    let highest = -Infinity

    for (let seconds = 0; seconds < 0.4; seconds += 0.01) highest = Math.max(highest, cents(hz(seconds), target))
    h.atMost('highest pitch of the glide above the target', highest, 3, 'ct', 'S6: no overshoot')
  },
}

const unisonSplit: Scenario = {
  effect: 'synth',
  name: 's6-unison-peak-split',
  rates: [48000],
  run: async (h) => {
    const size = 131072
    const from = Math.round(0.25 * h.rate)

    for (const strength of [0.6, 1]) {
      const output = (await h.renderInstrument(instruments.synth({ ...sine, voiceMode: 'unison', polyphony: 4, strength }), { frames: from + size, notes: [{ frame: 0, pitch: 84, velocity: 1 }] }))[0]
      const peaks = spectralPeaksHz(output, h.rate, from, size)

      h.within(`Unison strength ${strength}: peaks found`, peaks.length, 4, 0, '', 'S6')

      if (peaks.length >= 2) h.within(`Unison strength ${strength}: split of the outer peaks`, cents(peaks[peaks.length - 1], peaks[0]), 100 * strength, 1, 'ct', 'S6: Strength +-1 ct')
    }
  },
}

const drift: Scenario = {
  effect: 'synth',
  name: 's6-drift',
  rates: [48000],
  run: async (h) => {
    const notes: InstrumentNote[] = [{ frame: 0, pitch: 69, velocity: 1 }]
    const render = async (drift: number, frames: number, played = notes) => (await h.renderInstrument(instruments.synth({ ...sine, drift }), { frames, notes: played }))[0]
    const identical = (a: Float32Array, b: Float32Array) => maxAbsDiff(a, b)

    h.atMost('Drift 0: two renders differ by', identical(await render(0, 2 * h.rate), await render(0, 2 * h.rate)), 0, '', 'S6: bit-identical')
    h.atMost('Drift 1: two renders differ by', identical(await render(1, 2 * h.rate), await render(1, 2 * h.rate)), 0, '', 'S6: seeded, so repeatable')
    // An offline export renders whole blocks in one go and the live path in render quanta: a longer render must start with the shorter one.
    h.atMost('Drift 1: a 1 s render and the first second of a 3 s render differ by', identical(await render(1, h.rate), (await render(1, 3 * h.rate)).subarray(0, h.rate)), 0, '', 'S6: live = export')

    const flat = await render(0, 2 * h.rate)
    const drifting = await render(1, 2 * h.rate)
    h.atLeast('Drift 1 against Drift 0: largest difference', maxAbsDiff(flat, drifting), 0.05, '', 'S6: the voice moves')

    let widest = 0
    const window = Math.round(0.05 * h.rate)

    for (let from = Math.round(0.1 * h.rate); from + window < 2 * h.rate; from += window) widest = Math.max(widest, Math.abs(cents(crossingHz(drifting, h.rate, from, window), 440)))
    h.atMost('Drift 1: largest pitch deviation of a voice', widest, 21, 'ct', 'S6: set maximum 20 ct')

    // Two notes of one pitch start in the same block with their own seeds: their voices do not stay together.
    const pair = await render(1, 2 * h.rate, [{ frame: 0, pitch: 69, velocity: 1 }, { frame: 0, pitch: 69, velocity: 1 }])
    h.atLeast('Drift 1: two voices of one pitch, difference to twice one voice', maxAbsDiff(pair, drifting.map((value) => 2 * value)), 0.05, '', 'S6: voices differ')
  },
}

// ---- S7 modulation and S9 velocity -------------------------------------------------------------------------------------------------

// A sine held at full level with the LFO on the amplitude only: the output envelope is the tremolo `1 - amount * (0.5 + 0.5 * lfo)`.
const tremolo = (update: SynthParamsUpdate['lfo']): SynthParamsUpdate => ({ ...sine, lfo: { enabled: true, amp: 1, pitchCents: 0, filterOctaves: 0, pan: 0, ...update } })
const lfoWaves: SynthLfoWave[] = ['sine', 'triangle', 'sawUp', 'sawDown', 'square', 'sampleHold', 'wander']
const randomWaves: SynthLfoWave[] = ['sampleHold', 'wander']
const held = (frames: number): InstrumentNote[] => [{ frame: 0, pitch: 69, velocity: 1, offFrame: frames }]

// The 10 ms peak of a signal, one value per window.
const peaks = (signal: Float32Array, rate: number, frames: number) => {
  const window = Math.round(0.01 * rate)
  const out: number[] = []

  for (let from = 0; from + window <= frames; from += window) out.push(signal.subarray(from, from + window).reduce((largest, value) => Math.max(largest, Math.abs(value)), 0))

  return out
}

// The LFO rate from the tremolo: the interpolated falling crossings of the envelope's mid level; the first and last bound whole cycles.
const tremoloRateHz = (signal: Float32Array, rate: number, frames: number) => {
  const envelope = peaks(signal, rate, frames)
  const mid = (Math.max(...envelope) + Math.min(...envelope)) / 2
  const crossings: number[] = []

  for (let index = 1; index < envelope.length; index += 1) {
    if (envelope[index - 1] > mid && envelope[index] <= mid) crossings.push(index - 1 + (envelope[index - 1] - mid) / (envelope[index - 1] - envelope[index]))
  }

  return (crossings.length - 1) / ((crossings[crossings.length - 1] - crossings[0]) * 0.01)
}

const ampLfo: Scenario = {
  effect: 'synth',
  name: 's7-amp-lfo-tremolo-never-above-unmodulated',
  rates: [48000],
  run: async (h) => {
    const frames = 4 * h.rate
    const peakOf = (signal: Float32Array) => signal.reduce((largest, value) => Math.max(largest, Math.abs(value)), 0)
    const plain = peakOf((await h.renderInstrument(instruments.synth(sine), { frames, notes: held(frames) }))[0])

    for (const wave of lfoWaves) {
      const output = (await h.renderInstrument(instruments.synth(tremolo({ wave, frequencyHz: 5 })), { frames, notes: held(frames) }))[0]

      h.atMost(`amp LFO ${wave}, amount 100%: peak / unmodulated peak`, peakOf(output) / plain, 1.001, '', 'S7: never above the unmodulated level')
    }

    const envelope = peaks((await h.renderInstrument(instruments.synth(tremolo({ wave: 'sine', frequencyHz: 5 })), { frames, notes: held(frames) }))[0], h.rate, frames)
    h.atMost('amp LFO sine, amount 100%: quietest 10 ms / unmodulated peak', Math.min(...envelope) / plain, 0.1, '', 'S7: the tremolo reaches 1 - amount')
  },
}

const lfoRate: Scenario = {
  effect: 'synth',
  name: 's7-lfo-rate-and-tempo-sync',
  rates: [48000],
  run: async (h) => {
    const frames = 10 * h.rate

    for (const frequencyHz of [0.5, 2.3]) {
      const output = (await h.renderInstrument(instruments.synth(tremolo({ wave: 'sine', frequencyHz })), { frames, notes: held(frames) }))[0]

      h.within(`LFO ${frequencyHz} Hz over 10 s: measured rate`, tremoloRateHz(output, h.rate, frames) / frequencyHz, 1, 0.001, '', 'S7: within 0.1%')
    }

    // The harness plays at 120 bpm: a quarter note (division 5) is 2 Hz, a dotted eighth (division 7) is 8/3 Hz.
    for (const [division, frequencyHz] of [[5, 2], [7, 8 / 3]]) {
      const output = (await h.renderInstrument(instruments.synth(tremolo({ wave: 'sine', sync: true, division, frequencyHz: 0.1 })), { frames, notes: held(frames) }))[0]

      h.within(`LFO synced to division ${division} at 120 bpm: measured rate`, tremoloRateHz(output, h.rate, frames) / frequencyHz, 1, 0.001, '', 'S7: the division of the tempo')
    }
  },
}

const lfoRandom: Scenario = {
  effect: 'synth',
  name: 's7-lfo-random-waves-repeat',
  rates: [48000],
  run: async (h) => {
    const render = async (wave: SynthLfoWave, frames: number) => (await h.renderInstrument(instruments.synth(tremolo({ wave, frequencyHz: 4 })), { frames, notes: held(2 * h.rate) }))[0]

    for (const wave of randomWaves) {
      const first = await render(wave, 2 * h.rate)

      h.atMost(`LFO ${wave}: two renders differ by`, maxAbsDiff(first, await render(wave, 2 * h.rate)), 0, '', 'S7: bit-identical')
      // An export renders in one go and the live path in quanta: the longer render must start with the shorter one.
      h.atMost(`LFO ${wave}: a 1 s render and the first second of a 2 s render differ by`, maxAbsDiff(first.subarray(0, h.rate), (await render(wave, h.rate))), 0, '', 'S7: live = export')
      const levels = peaks(first, h.rate, 2 * h.rate)

      h.atLeast(`LFO ${wave}: spread of the 10 ms levels`, Math.max(...levels) - Math.min(...levels), 0.2, '', 'S7: the wave moves')
    }
  },
}

const matrixVelocity: Scenario = {
  effect: 'synth',
  name: 's7-matrix-velocity-to-cutoff',
  rates: [48000],
  run: async (h) => {
    const size = 8192
    const frames = 6 * h.rate
    const amount = 0.4
    const fc = 500

    // Velocity moves the low-pass cutoff by amount x 5 octaves x velocity.
    for (const velocity of [0.2, 1]) {
      const notes = [{ frame: 0, pitch: 60, velocity }]
      const flat = (await h.renderInstrument(instruments.synth({ ...bare, ...noiseVoice }), { frames, notes }))[0]
      const synth = instruments.synth({ ...bare, ...noiseVoice, filter: { enabled: true, mode: 'lowpass', slope: 12, frequencyHz: fc, resonance: 0 }, modulation: [{ source: 'velocity', destination: 'lpFrequency', amount }] })
      const filtered = (await h.renderInstrument(synth, { frames, notes }))[0]
      const curve: SynthFilterCurve = { mode: 'lowpass', slope: 12, frequencyHz: fc * 2 ** (amount * 5 * velocity), resonance: 0, highpassHz: 20 }
      const frequencies = [100, 300, 700, 1000, 1400, 3000, 6000, 10000]
      const measured = gainsDb(filtered, flat, h.rate, size, frequencies)
      const worst = Math.max(...measured.map((db, index) => Math.abs(db - 20 * Math.log10(synthFilterMagnitude(curve, frequencies[index], h.rate)))))

      h.atMost(`velocity ${velocity} to LP Freq 40%: worst gap to the low-pass at ${Math.round(curve.frequencyHz)} Hz`, worst, 0.75, 'dB', 'S7: +2 octaves at velocity 1, +0.4 at 0.2')
    }
  },
}

const velocityToVolume: Scenario = {
  effect: 'synth',
  name: 's9-velocity-to-volume',
  rates: [48000],
  run: async (h) => {
    const frames = h.rate
    const level = async (velocity: number, velocityToVolume: number) => rms((await h.renderInstrument(instruments.synth({ ...sine, velocityToVolume }), { frames, notes: [{ frame: 0, pitch: 69, velocity }] }))[0], Math.round(0.2 * h.rate), Math.round(0.8 * h.rate))

    // amplitude = (1 - a) + a x velocity, so the level at velocity 0.5 against velocity 1 is (1 - a/2).
    for (const a of [0, 0.5, 1]) {
      h.within(`Vel > Vol ${a * 100}%: level at velocity 0.5 against velocity 1`, 20 * Math.log10(await level(0.5, a) / await level(1, a)), 20 * Math.log10(1 - a / 2), 0.1, 'dB', 'S9')
    }
  },
}

// A pitch bend through the schedule the host installs: the whole instrument, then one note of two.
const pitchBend: Scenario = {
  effect: 'synth',
  name: 's8-pitch-bend',
  rates: [48000],
  run: async (h) => {
    const frames = h.rate
    const size = 16384
    const from = Math.round(0.6 * h.rate)
    const bendFrame = Math.round(0.3 * h.rate) + 17

    const render = (expression: InstrumentRenderOptions['expression'], notes: readonly InstrumentNote[], update: SynthParamsUpdate = sine) =>
      h.renderInstrument(instruments.synth(update), { frames, notes, expression })

    const held = [{ frame: 0, pitch: 69, velocity: 1 }]
    const flat = (await render([], held))[0]
    const bent = (await render([{ frame: bendFrame, kind: 'pitch-bend', value: 1 }], held))[0]
    await h.wav('bend', [bent, bent])

    h.within('A4 after +1 on the default 2 st PB Range: shift of the FFT peak', cents(peakFrequencyHz(bent, h.rate, from, size), peakFrequencyHz(flat, h.rate, from, size)), 200, 2, 'ct', 'S8: 200 ± 2')
    const diverged = bent.findIndex((value, index) => Math.abs(value - flat[index]) > 1e-6)
    h.between('first sample the bend changes, from the event frame', diverged - bendFrame, 0, 1, 'frames', 'S8: the step lands within 1 sample of the event')

    const two = [{ frame: 0, pitch: 60, velocity: 1 }, { frame: 0, pitch: 72, velocity: 1 }]
    const own = (await render([{ frame: bendFrame, kind: 'pitch-bend', value: 1, note: 0 }], two))[0]
    const both = (await render([], two))[0]
    const [bentLow, steadyHigh] = [peakFrequencyHz(own, h.rate, from, size), spectralPeaksHz(own, h.rate, from, size).find((hz) => hz > 400) ?? 0]
    h.within('two notes, one bent +1: the bent C4 against the unbent C4', cents(bentLow, peakFrequencyHz(both, h.rate, from, size)), 200, 2, 'ct', 'S8: per-note bend')
    h.within('two notes, one bent +1: the other note (C5) against unbent', cents(steadyHigh, spectralPeaksHz(both, h.rate, from, size).find((hz) => hz > 400) ?? 0), 0, 1, 'ct', 'S8: nothing leaks to another note')

    // The same bend as a live event, the way a hardware wheel reaches the portable host with the transport stopped.
    const live = (await h.renderInstrument(instruments.synth(sine), { frames, notes: held, expression: [{ frame: bendFrame, kind: 'pitch-bend', value: 1 }], transportRunning: false }))[0]
    h.within('live wheel +1 with the transport stopped: shift of the FFT peak', cents(peakFrequencyHz(live, h.rate, from, size), peakFrequencyHz(flat, h.rate, from, size)), 200, 2, 'ct', 'S8: live pitch bend reaches the host')

    const noNotePb = (await render([{ frame: bendFrame, kind: 'pitch-bend', value: 1, note: 0 }], held, { ...sine, notePitchBend: false }))[0]
    h.within('Note PB off, the note bent +1: shift of the FFT peak', cents(peakFrequencyHz(noNotePb, h.rate, from, size), peakFrequencyHz(flat, h.rate, from, size)), 0, 1, 'ct', 'S8: Note PB gates a note\'s own bend')
  },
}

export const synth: Family = {
  scenarios: [alias, envelopes, sustainChange, steal, filterPeak, filterResponse, selfOscillation, cutoffZipper, voiceSteal, monoLegato, glide, unisonSplit, drift, ampLfo, lfoRate, lfoRandom, matrixVelocity, velocityToVolume, pitchBend],
  notEncoded: [
    'S4 fast cutoff modulation and NaN fuzz; S5 harmonic amplitudes against 1/n; S7 matrix destinations other than LP Freq (the core tests cover each); S8 beyond the pitch bend (the core tests cover mod wheel, pressure and slide) and S10-S12 (MPE, safety).',
  ],
}
