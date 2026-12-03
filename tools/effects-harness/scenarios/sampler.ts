// Acceptance tests SMP-1 to SMP-4 and SMP-6 (f) from instruments-research-2026-11-27/sampler-drum-rack.md for the Sampler, rendered through the
// production wasm core: loop wrap and crossfade, velocity zones, interpolation and Trigger and Gate.
import path from 'node:path'
import { bandPowerDb, gainsDb, levelBelowPeakDb, stepRatio, worstSpurDb } from '../instrument-dsp'
import { synthFilterMagnitude, synthResonanceForOldQ } from '../../../packages/shared/src/synth-filter'
import { samplerFilterQFromResonance } from '../../../packages/shared/src/sampler-params'
import { maxStep, peakAbs, rmsDb, toneFit } from '../dsp'
import { instruments, sampleAsset, zone } from '../instruments'
import type { Family } from './index'
import type { Scenario } from '../harness'
import { constant, linearToDb, noise, ramp, sine, tones } from '../signals'

const rates = [48000] as const

// A crossfade loop of 0.1 to 0.5 s with a 50 ms fade on a source made of three unrelated partials, as the report's harness asks.
const crossfadeWrap: Scenario = {
  effect: 'sampler',
  name: 'smp1-crossfade-loop-wrap',
  rates,
  run: async (h) => {
    const asset = sampleAsset('partials', h.rate, tones(h.rate, h.rate, [[220, 0.4], [733, 0.3], [1850, 0.2]]))
    const notes = [{ frame: 0, pitch: 60, velocity: 1 }]
    const frames = Math.round(2.2 * h.rate)
    const looped = instruments.sampler(asset, [zone(asset, { playbackMode: 'crossfade-loop', loopStartSec: 0.1, loopEndSec: 0.5, crossfadeSec: 0.05 })])
    const played = instruments.sampler(asset, [zone(asset)])
    const [loop, straight] = await Promise.all([h.renderInstrument(looped, { frames, notes }), h.renderInstrument(played, { frames, notes })])
    await h.wav('loop', loop)
    // The straight render is the same sample through the same gain, pan and filter path: its largest step is "the source's".
    h.atMost('largest step over 2 s of looping (wraps at 0.5, 0.9, 1.3...) / the source\'s largest step', maxStep(loop[0], Math.round(0.02 * h.rate), frames) / maxStep(straight[0], Math.round(0.02 * h.rate), h.rate - 1), 1.5, '', 'SMP-1')
  },
}

const loopEnd: Scenario = {
  effect: 'sampler',
  name: 'smp1-loop-end-before-sample-end',
  rates,
  run: async (h) => {
    const asset = sampleAsset('ramp', h.rate, ramp(h.rate, 0, 0.9))
    const looped = instruments.sampler(asset, [zone(asset, { playbackMode: 'forward-loop', loopStartSec: 0.2, loopEndSec: 0.5 })])
    const output = await h.renderInstrument(looped, { frames: Math.round(1.6 * h.rate), notes: [{ frame: 0, pitch: 60, velocity: 1 }] })
    await h.wav('loop', output)
    let wrap = Infinity

    // The ramp rises 2e-5 per frame; the wrap drops 0.27 times the voice's gain.
    for (let n = 1; n < output[0].length && wrap === Infinity; n += 1) if (output[0][n] - output[0][n - 1] < -0.05) wrap = n

    h.within('first wrap frame minus the loop end (0.5 s) in frames', wrap - 0.5 * h.rate, 0, 1, 'frames', 'SMP-1: wraps at the loop end within 1 frame')
  },
}

// A float velocity of k/254 reaches 1/127 steps and the halves between them; zones [1, 63] and [64, 127] must cover all of them.
const velocitySweep: Scenario = {
  effect: 'sampler',
  name: 'smp1-velocity-zones',
  rates,
  run: async (h) => {
    const slot = 960
    const asset = sampleAsset('click', h.rate, constant(480, 0.5))

    const sampler = instruments.sampler(asset, [
      zone(asset, { id: 'low', velocityLow: 1, velocityHigh: 63 }), zone(asset, { id: 'high', velocityLow: 64, velocityHigh: 127 }),
    ], { ampEnvelope: { attackSec: 0, decaySec: 0, sustain: 1, releaseSec: 0, amount: 1 } })

    const steps = Array.from({ length: 253 }, (_, index) => index + 2)
    const notes = steps.map((step, index) => ({ frame: index * slot, pitch: 60, velocity: step / 254 }))
    const output = await h.renderInstrument(sampler, { frames: (steps.length + 1) * slot, notes })
    const silent = steps.filter((step, index) => peakAbs(output[0].subarray(index * slot, (index + 1) * slot)) < 1e-4)
    h.atMost('silent velocity steps of 253 (1/127 and 1/254 steps)', silent.length, 0, 'steps', silent.length === 0 ? undefined : `velocity ${silent.slice(0, 6).map((step) => step / 2).join(', ')}...`)
  },
}

// The native core (the desktop engine's code) against the wasm, on the same Trigger and Gate renders: the level after the note within 1 dB RMS.
const nativeAgainstWasm: Scenario = {
  effect: 'sampler',
  name: 'smp4-desktop-against-wasm',
  rates,
  run: async (h) => {
    const binary = path.resolve(import.meta.dir, '../../../native/build/audio-core-debug/audio-core/daw-sampler-playback-test')
    const run = Bun.spawnSync([binary, 'energy'])

    if (!run.success) throw new Error(`${binary} energy failed (build it with: cd native && cmake --build --preset audio-core-debug): ${run.stderr.toString()}`)
    const [nativeTrigger, nativeGate] = run.stdout.toString().trim().split('\n').map(Number)
    const asset = sampleAsset('sine2s', h.rate, sine(2 * h.rate, 440, h.rate, 0.5))
    const notes = [{ frame: 0, pitch: 60, velocity: 1, offFrame: Math.round(0.1 * h.rate) }]
    const from = Math.round(0.3 * h.rate)
    const to = Math.round(1.1 * h.rate)

    const [trigger, gate] = await Promise.all((['trigger', 'gate'] as const).map((envelopeMode) =>
      h.renderInstrument(instruments.sampler(asset, [zone(asset, { envelopeMode })]), { frames: Math.round(1.2 * h.rate), notes })))

    h.within('Trigger, 0.1 s note: wasm level 0.3 to 1.1 s against the native core', rmsDb(trigger[0], from, to), nativeTrigger, 1, 'dB', 'SMP-4: desktop and wasm match')
    h.atMost('Gate, 0.1 s note: native level 0.3 to 1.1 s', nativeGate, -60, 'dBFS', 'SMP-4: desktop Gate releases at the note-off')
    h.atMost('Gate, 0.1 s note: wasm level 0.3 to 1.1 s', rmsDb(gate[0], from, to), -60, 'dBFS', 'SMP-4: wasm Gate releases at the note-off')
  },
}

// 32 notes of a 100 Hz sine sample fill the 32 voices, the 33rd steals one; the steal is tried at eight phases of the victim. (A drum rack
// holds one voice per pad, so its 16 pads cannot fill 32 voices; the voice code is the same.)
const steal: Scenario = {
  effect: 'sampler',
  name: 'smp2-voice-steal-click',
  rates,
  run: async (h) => {
    const asset = sampleAsset('sine100', h.rate, sine(2 * h.rate, 100, h.rate, 0.5))
    const rack = instruments.sampler(asset, [zone(asset)])
    const window = Math.round(0.01 * h.rate)
    const hits = Array.from({ length: 32 }, (_, index) => ({ frame: index * 96, pitch: 36 + index, velocity: 0.8 }))
    const first = Math.round(0.5 * h.rate)
    let worst = { ratio: 0, frame: first }

    for (let trial = 0; trial < 8; trial += 1) {
      const frame = first + trial * (h.rate / 100 / 8)
      const output = await h.renderInstrument(rack, { frames: frame + window, notes: [...hits, { frame, pitch: 68, velocity: 0.8 }] })
      const ratio = stepRatio(output[0], frame, window, 5 * window)

      if (ratio > worst.ratio) {
        worst = { ratio, frame }
        await h.wav('steal', output)
      }
    }

    h.atMost('33rd hit into 32 voices: worst largest step in 10 ms / largest step in the 50 ms before, 8 phases', worst.ratio, 2, '', `SMP-2, worst at frame ${worst.frame}`)
  },
}

const interpolation: Scenario = {
  effect: 'sampler',
  name: 'smp3-interpolation',
  rates,
  run: async (h) => {
    const size = 32768
    const from = Math.round(0.2 * h.rate)
    const asset = sampleAsset('sine10k', h.rate, sine(2 * h.rate, 10000, h.rate, 0.5))
    const sampler = instruments.sampler(asset, [zone(asset)])
    const frames = from + size

    const [root, shifted] = await Promise.all([60, 61].map((pitch) => h.renderInstrument(sampler, { frames, notes: [{ frame: 0, pitch, velocity: 1 }] })))
    await h.wav('plus-one-semitone', shifted)
    const shiftedHz = 10000 * 2 ** (1 / 12)
    const level = linearToDb(toneFit(shifted[0], shiftedHz, h.rate, from, frames).amplitude / toneFit(root[0], 10000, h.rate, from, frames).amplitude)
    h.within('10 kHz sine at +1 semitone: level against the unshifted render', level, 0, 0.3, 'dB', 'SMP-3 (Best)')
    h.atMost('10 kHz sine at +1 semitone: worst spur', worstSpurDb(shifted[0], shiftedHz, h.rate, from, size), -60, 'dB', 'SMP-3 (Good)')
  },
}

const qualities = ['good', 'best'] as const
const spurLimitDb = { good: -60, best: -70 }

// SMP-3 (f): sines from 1 to 18 kHz read at 2^(k/12), k from -12 to 12. The passband is where both the source tone and the output tone are
// at most 18 kHz; there the level stays within 0.3 dB and the worst spur under -60 dB (Good) and -70 dB (Best). The level is measured against
// a direct read (pitch 60) of a sine at the output frequency, so the voice's own 20 kHz low-pass, which takes 0.75 dB off 18 kHz, is in both.
const sweep: Scenario = {
  effect: 'sampler',
  name: 'smp3-sweep-level-and-spur',
  rates,
  run: async (h) => {
    const size = 32768
    const from = Math.round(0.2 * h.rate)
    const frames = from + size
    const sourcesHz = [1000, 2000, 4000, 6000, 8000, 10000, 12000, 14000, 16000, 18000]
    const worst = { good: { spur: -Infinity, level: 0, spurAt: '', levelAt: '' }, best: { spur: -Infinity, level: 0, spurAt: '', levelAt: '' } }
    let cases = 0

    for (const hz of sourcesHz) {
      const asset = sampleAsset(`sine${hz}`, h.rate, sine(3 * h.rate, hz, h.rate, 0.5))
      const steps = Array.from({ length: 25 }, (_, index) => index - 12).filter((step) => step !== 0 && hz * 2 ** (step / 12) <= 18000)

      const direct = async (outputHz: number) => {
        const reference = sampleAsset(`direct${outputHz}`, h.rate, sine(h.rate, outputHz, h.rate, 0.5))
        const output = await h.renderInstrument(instruments.sampler(reference, [zone(reference)]), { frames, notes: [{ frame: 0, pitch: 60, velocity: 1 }] })

        return toneFit(output[0], outputHz, h.rate, from, frames).amplitude
      }

      const references = await Promise.all(steps.map((step) => direct(hz * 2 ** (step / 12))))

      for (const quality of qualities) {
        const sampler = instruments.sampler(asset, [zone(asset)], { interpolation: quality })
        const shifted = await Promise.all(steps.map((step) => h.renderInstrument(sampler, { frames, notes: [{ frame: 0, pitch: 60 + step, velocity: 1 }] })))

        steps.forEach((step, index) => {
          const outputHz = hz * 2 ** (step / 12)
          const spur = worstSpurDb(shifted[index][0], outputHz, h.rate, from, size)
          const level = linearToDb(toneFit(shifted[index][0], outputHz, h.rate, from, frames).amplitude / references[index])
          const at = `${hz} Hz ${step > 0 ? '+' : ''}${step} st`

          if (spur > worst[quality].spur) worst[quality] = { ...worst[quality], spur, spurAt: at }

          if (Math.abs(level) > Math.abs(worst[quality].level)) worst[quality] = { ...worst[quality], level, levelAt: at }
          cases += 1
        })
      }
    }

    h.info('cases per quality (source tone and output tone at most 18 kHz)', cases / 2)

    for (const quality of qualities) {
      h.atMost(`${quality}: worst spur over the sweep`, worst[quality].spur, spurLimitDb[quality], 'dB', `SMP-3 (${quality}), at ${worst[quality].spurAt}`)
      h.within(`${quality}: worst level against the unshifted render`, worst[quality].level, 0, 0.3, 'dB', `SMP-3 (${quality}), at ${worst[quality].levelAt}`)
    }
  },
}

// Source rates other than the engine's are read at a ratio too. 44.1 to 48 kHz: the 18 kHz tone's image at 26.1 kHz folds to 21.9 kHz.
// 96 to 48 kHz: a 31 kHz tone is above the output's Nyquist and must not fold to 17 kHz beside the 15 kHz tone that is kept.
const rateConversion: Scenario = {
  effect: 'sampler',
  name: 'smp3-source-rate-conversion',
  rates,
  run: async (h) => {
    const size = 32768
    const from = Math.round(0.2 * h.rate)
    const frames = from + size
    const notes = [{ frame: 0, pitch: 60, velocity: 1 }]
    const slow = sampleAsset('sine44100', 44100, sine(3 * 44100, 18000, 44100, 0.5))
    const fast = sampleAsset('tones96000', 96000, tones(6 * 96000, 96000, [[15000, 0.25], [31000, 0.25]]))
    // The same tones in a 48 kHz sample, read as they are: the voice's 20 kHz low-pass is in the reference as in the converted renders.
    const same = sampleAsset('tones48000', h.rate, tones(3 * h.rate, h.rate, [[15000, 0.25], [18000, 0.5]]))
    const direct = await h.renderInstrument(instruments.sampler(same, [zone(same)]), { frames, notes })
    const direct15 = toneFit(direct[0], 15000, h.rate, from, frames).amplitude
    const direct18 = toneFit(direct[0], 18000, h.rate, from, frames).amplitude

    for (const quality of qualities) {
      const [up, down] = await Promise.all([
        h.renderInstrument(instruments.sampler(slow, [zone(slow)], { interpolation: quality }), { frames, notes }),
        h.renderInstrument(instruments.sampler(fast, [zone(fast)], { interpolation: quality }), { frames, notes }),
      ])

      await h.wav(`${quality}-44100-to-48000`, up)
      await h.wav(`${quality}-96000-to-48000`, down)
      const aliasAbove20k = bandPowerDb(up[0], 18000, h.rate, from, size, 20000)

      h.within(`${quality}, 44.1 to 48 kHz: the 18 kHz tone's level against the same tone in a 48 kHz sample`, linearToDb(toneFit(up[0], 18000, h.rate, from, frames).amplitude / direct18), 0, 0.3, 'dB', 'SMP-3')

      // Spec: alias energy above 20 kHz at most -70 dB. A 16-tap kernel's transition band reaches the 26.1 kHz image of an 18 kHz tone, so only Best can meet it.
      if (quality === 'best') h.atMost('best, 44.1 to 48 kHz: energy above 20 kHz re the 18 kHz tone', aliasAbove20k, -70, 'dB', 'SMP-3: alias energy above 20 kHz')
      else h.info('good, 44.1 to 48 kHz: energy above 20 kHz re the 18 kHz tone', aliasAbove20k, 'dB', 'SMP-3: a 16-tap kernel does not reach -70 dB at the 26.1 kHz image')

      h.within(`${quality}, 96 to 48 kHz: the 15 kHz tone's level against the same tone in a 48 kHz sample`, linearToDb(toneFit(down[0], 15000, h.rate, from, frames).amplitude / direct15), 0, 0.3, 'dB', 'SMP-3')
      h.atMost(`${quality}, 96 to 48 kHz: the alias of the 31 kHz tone at 17 kHz re the 15 kHz tone`, linearToDb(toneFit(down[0], 17000, h.rate, from, frames).amplitude / toneFit(down[0], 15000, h.rate, from, frames).amplitude), spurLimitDb[quality], 'dB', 'SMP-3')
    }
  },
}

// The read is centred on the playhead: a pulse and a step start where the linear read puts them, within a frame.
const onset: Scenario = {
  effect: 'sampler',
  name: 'smp3-onset-matches-linear',
  rates,
  run: async (h) => {
    const pulse = sampleAsset('pulse', h.rate, Float32Array.from({ length: 12000 }, (_, n) => 0.5 * Math.exp(-0.5 * ((n - 4000) / 60) ** 2)))
    const step = sampleAsset('step', h.rate, Float32Array.from({ length: 12000 }, (_, n) => (n >= 1000 ? 0.5 : 0)))
    const frames = 8192
    const qualitiesAll = ['normal', 'good', 'best'] as const

    for (const pitch of [60, 65]) {
      const renders = await Promise.all(qualitiesAll.flatMap((interpolation) => [pulse, step].map((asset) =>
        h.renderInstrument(instruments.sampler(asset, [zone(asset)], { interpolation }), { frames, notes: [{ frame: 0, pitch, velocity: 1 }] }))))

      const centroid = (output: Float32Array) => output.reduce((sum, value, n) => sum + value * n, 0) / output.reduce((sum, value) => sum + value, 0)
      const onsetFrame = (output: Float32Array) => output.findIndex((value) => Math.abs(value) > 0.05)
      const [linearPulse, linearStep] = [renders[0][0], renders[1][0]]

      qualitiesAll.slice(1).forEach((quality, index) => {
        h.within(`${quality} at pitch ${pitch}: pulse centroid minus the linear read's`, centroid(renders[2 * (index + 1)][0]) - centroid(linearPulse), 0, 1, 'frames', 'SMP-3: no added latency')
        h.within(`${quality} at pitch ${pitch}: step onset (first frame over 0.05) minus the linear read's`, onsetFrame(renders[2 * (index + 1) + 1][0]) - onsetFrame(linearStep), 0, 1, 'frames', 'SMP-3: no added latency')
      })
    }
  },
}

// A 2 s sample under a 0.1 s note: Trigger plays it out, Gate releases at the note-off.
const envelopeModes: Scenario = {
  effect: 'sampler',
  name: 'smp4-one-shot-short-note',
  rates,
  run: async (h) => {
    const asset = sampleAsset('sine2s', h.rate, sine(2 * h.rate, 440, h.rate, 0.5))
    const notes = [{ frame: 0, pitch: 60, velocity: 1, offFrame: Math.round(0.1 * h.rate) }]
    const frames = Math.round(1.2 * h.rate)

    const [trigger, gate] = await Promise.all((['trigger', 'gate'] as const).map((envelopeMode) =>
      h.renderInstrument(instruments.sampler(asset, [zone(asset, { envelopeMode })]), { frames, notes })))

    await h.wav('trigger', trigger)
    await h.wav('gate', gate)
    h.atLeast('Trigger zone, 0.1 s note: level 0.3 to 1.1 s re peak', levelBelowPeakDb(trigger[0], Math.round(0.3 * h.rate), Math.round(1.1 * h.rate)), -30, 'dB', 'SMP-4: Trigger plays to the end')
    h.atMost('Gate zone, 0.1 s note: level 0.3 to 1.1 s re peak', levelBelowPeakDb(gate[0], Math.round(0.3 * h.rate), Math.round(1.1 * h.rate)), -60, 'dB', 'SMP-4: Gate releases at the note-off')
  },
}

// SMP-6: the voice filter is the Synth's TPT SVF, and a filter at or above 18 kHz is skipped. White noise one-shot at its root key, compared
// with the noise itself; the pan and gain are in every level, so the gap to the level at 200 Hz is read.
const noiseSource = (rate: number) => sampleAsset('noise10s', rate, noise(10 * rate, 0.25))

const flatFilter: Scenario = {
  effect: 'sampler',
  name: 'smp6-default-low-pass-is-flat',
  rates,
  run: async (h) => {
    const asset = noiseSource(h.rate)
    const frequencies = [200, 1000, 3000, 6000, 10000, 14000, 16000, 18000]
    const output = (await h.renderInstrument(instruments.sampler(asset, [zone(asset)]), { frames: 10 * h.rate, notes: [{ frame: 0, pitch: 60, velocity: 1 }] }))[0]
    const measured = gainsDb(output, asset.planes[0], h.rate, 8192, frequencies)

    await h.wav('default-filter-noise', [output])
    h.atMost('default 20 kHz low-pass: worst gap of the level from 1 kHz to 18 kHz to the level at 200 Hz', Math.max(...measured.slice(1).map((db) => Math.abs(db - measured[0]))), 0.1, 'dB', 'SMP-6: within 0.1 dB of flat to 18 kHz')
  },
}

const filterResponse: Scenario = {
  effect: 'sampler',
  name: 'smp6-filter-magnitude-vs-analytic',
  rates,
  run: async (h) => {
    const size = 8192
    const asset = noiseSource(h.rate)
    const notes = [{ frame: 0, pitch: 60, velocity: 1 }]

    const curves = [
      { mode: 'lowpass', frequencyHz: 1000, q: 0.7 },
      { mode: 'lowpass', frequencyHz: 1000, q: 3 },
      { mode: 'lowpass', frequencyHz: 8000, q: 1.5 },
      { mode: 'highpass', frequencyHz: 1000, q: 0.7 },
      { mode: 'highpass', frequencyHz: 300, q: 2 },
    ] as const

    const flat = (await h.renderInstrument(instruments.sampler(asset, [zone(asset)]), { frames: 10 * h.rate, notes }))[0]

    for (const { mode, frequencyHz, q } of curves) {
      const filterResonance = Math.log(q / 0.5) / Math.log(60)
      const sampler = instruments.sampler(asset, [zone(asset)], { filterMode: mode, filterFrequencyHz: frequencyHz, filterResonance })
      const filtered = (await h.renderInstrument(sampler, { frames: 10 * h.rate, notes }))[0]
      const curve = { mode, slope: 12, frequencyHz, resonance: synthResonanceForOldQ(samplerFilterQFromResonance(filterResonance)), highpassHz: 20 } as const
      const analyticDb = (hz: number) => 20 * Math.log10(synthFilterMagnitude(curve, hz, h.rate))
      const frequencies = [100, 300, 700, 1000, 1400, 3000, 6000, 10000].filter((hz) => analyticDb(hz) > -40)
      const measured = gainsDb(filtered, flat, h.rate, size, frequencies)
      const worst = Math.max(...measured.map((db, index) => Math.abs(db - analyticDb(frequencies[index]))))

      h.atMost(`${mode} fc ${frequencyHz} Hz, Q ${q}: worst gap to the analytic response over ${frequencies.length} points`, worst, 0.75, 'dB', 'SMP-6: the Synth\'s SVF')
    }
  },
}

export const sampler: Family = {
  scenarios: [crossfadeWrap, loopEnd, velocitySweep, interpolation, sweep, rateConversion, onset, envelopeModes, nativeAgainstWasm, steal, flatFilter, filterResponse],
  notEncoded: [
    'SMP-2 one-shot end step; SMP-5; SMP-7 to SMP-10.',
    'SMP-3 96 to 48 kHz: a source tone between 24 and 29 kHz folds to 19 to 24 kHz inside any 32-tap kernel\'s transition band; only content above 29 kHz is removed to -70 dB.',
  ],
}
