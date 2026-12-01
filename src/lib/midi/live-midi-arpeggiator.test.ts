import { describe, expect, test } from 'bun:test'
import {
  createLiveMidiArpeggiator,
  type LiveMidiArpeggiatorRelease,
  type LiveMidiArpeggiatorScheduler,
} from './live-midi-arpeggiator'
import { arpeggiateClipNotes, normalizeArpeggiatorParams, type ArpeggiatorParams } from '@daw-browser/shared'

const params = (overrides: Partial<{
  enabled: boolean
  pattern: ArpeggiatorParams['pattern'] | 'random'
  rate: '1/4' | '1/8' | '1/16' | '1/32'
  steps: number
  gate: number
  hold: boolean
  retrigger: NonNullable<ArpeggiatorParams['retrigger']>
  interval: number
}> = {}) => ({
  ...normalizeArpeggiatorParams({
  enabled: true,
  pattern: 'up' as const,
  rate: '1/4' as const,
  gate: 0.5,
  hold: true,
  ...overrides,
  distance: 12,
  steps: overrides.steps ?? 0,
  }),
})

type HarnessOptions = {
  // Extra milliseconds a timer fires after its time, by the order it fires in.
  lateness?: (timer: number) => number
}

const createHarness = (initialParams = params(), harnessOptions: HarnessOptions = {}) => {
  let now = 0
  let firedTimers = 0
  let nextTimerId = 1
  const timers = new Map<number, { callback: () => void; at: number }>()
  const started: Array<{ pitch: number; velocity: number }> = []
  const startTimes: Array<number | undefined> = []
  const startBeats: Array<number | undefined> = []
  const stopped: Array<{ id: number; force: LiveMidiArpeggiatorRelease | undefined }> = []

  const scheduler: LiveMidiArpeggiatorScheduler = {
    schedule: (callback, delayMs) => {
      const id = nextTimerId
      nextTimerId += 1
      timers.set(id, { callback, at: now + delayMs })

      return id
    },
    clear: (timer) => {
      timers.delete(timer)
    },
  }

  let config = { trackId: 'track-1', params: initialParams, bpm: 60 }
  // The song position is the transport origin plus the time played since, as the engine clock reports it.
  let transport: { originSec: number; originBeat: number } | undefined
  let nextHandle = 1

  const arp = createLiveMidiArpeggiator<number>({
    getConfig: () => config,
    scheduler,
    clock: {
      now: () => now / 1000,
      leadSec: () => 0.006,
      songBeat: () => transport && transport.originBeat + (now / 1000 - transport.originSec) * config.bpm / 60,
    },
    start: ({ pitch, velocity, when, at, songBeat }) => {
      started.push({ pitch, velocity })
      startTimes.push(at ?? when)
      startBeats.push(songBeat)

      return nextHandle++
    },
    stop: (id, force) => stopped.push({ id, force }),
  })

  const advance = (ms: number) => {
    const target = now + ms
    let next = [...timers.entries()].sort((left, right) => left[1].at - right[1].at)[0]

    while (next && next[1].at <= target) {
      now = Math.max(now, next[1].at + (harnessOptions.lateness?.(firedTimers) ?? 0))
      firedTimers += 1
      timers.delete(next[0])
      next[1].callback()
      next = [...timers.entries()].sort((left, right) => left[1].at - right[1].at)[0]
    }

    now = target
  }

  return {
    arp,
    started,
    startTimes,
    startBeats,
    stopped,
    setParams: (nextParams: typeof initialParams) => { config = { ...config, params: nextParams } },
    setPlaying: (value: boolean) => { transport = value ? { originSec: now / 1000, originBeat: 0 } : undefined },
    locate: (beat: number) => { transport = { originSec: now / 1000, originBeat: beat } },
    now: () => now,
    // Audio time of each started note in whole milliseconds.
    startedAtMs: () => startTimes.map((time) => Math.round((time ?? Number.NaN) * 1000)),
    // The transport reports a continuous beat across a tempo change.
    setBpm: (bpm: number) => {
      transport = transport && { originSec: now / 1000, originBeat: transport.originBeat + (now / 1000 - transport.originSec) * config.bpm / 60 }
      config = { ...config, bpm }
    },
    setTrack: (trackId: string) => { config = { ...config, trackId } },
    advance,
  }
}

describe('live MIDI arpeggiator', () => {
  test('sequences held notes with rate, octave, pattern, and gate timing', () => {
    const harness = createHarness(params({ steps: 1, rate: '1/8', gate: 0.5 }))
    const first = harness.arp.noteOn(60, 0.7)
    harness.arp.noteOn(64, 0.9)
    expect(first).toBe(1)
    harness.advance(0)
    expect(harness.started).toEqual([{ pitch: 60, velocity: 0.7 }])
    harness.advance(500)
    expect(harness.started.at(-1)).toEqual({ pitch: 64, velocity: 0.9 })
    harness.advance(250)
    expect(harness.stopped.length).toBe(2)
    harness.advance(500)
    expect(harness.started.at(-1)).toEqual({ pitch: 72, velocity: 0.7 })
  })

  test('holds until the final source release and panic releases emitted notes', () => {
    const harness = createHarness()
    const first = harness.arp.noteOn(60, 1)
    const second = harness.arp.noteOn(64, 1)
    harness.advance(0)
    harness.arp.noteOff(first ?? 0)
    expect(harness.stopped).toEqual([])
    harness.arp.noteOff(second ?? 0)
    expect(harness.stopped.length).toBe(0)
    const third = harness.arp.noteOn(67, 1)
    harness.advance(0)
    harness.arp.panic()
    expect(third).toBeDefined()
    expect(harness.stopped.at(-1)?.force?.force).toBe(true)
  })

  test('hold latches the last chord, then replacement notes replace it', () => {
    const harness = createHarness(params({ hold: true, rate: '1/8' }))
    const source = harness.arp.noteOn(60, 1)
    harness.advance(0)
    harness.arp.noteOff(source ?? 0)
    const startedBeforeReplacement = harness.started.length
    harness.advance(500)
    expect(harness.started.length).toBeGreaterThan(startedBeforeReplacement)
    const replacement = harness.arp.noteOn(67, 1)
    harness.advance(500)
    expect(harness.started.at(-1)?.pitch).toBe(67)
    harness.arp.noteOff(replacement ?? 0)
    harness.arp.panic()
    expect(harness.stopped.at(-1)?.force?.force).toBe(true)
  })

  test('hold disabled releases the final chord immediately', () => {
    const harness = createHarness(params({ enabled: false, hold: false }))
    const source = harness.arp.noteOn(60, 1)
    harness.advance(0)
    harness.arp.noteOff(source ?? 0)
    expect(harness.stopped.length).toBe(1)
  })

  test('forced final release overrides hold and force-stops emitted notes', () => {
    const harness = createHarness(params({ hold: true }))
    const source = harness.arp.noteOn(60, 1)
    harness.advance(0)
    harness.arp.noteOff(source ?? 0, true)
    expect(harness.stopped.at(-1)?.force?.force).toBe(true)
    const started = harness.started.length
    harness.advance(2_000)
    expect(harness.started.length).toBe(started)
  })

  test('disabled state is direct pass-through', () => {
    const harness = createHarness(params({ enabled: false }))
    const source = harness.arp.noteOn(60, 0.8)
    expect(harness.started).toEqual([{ pitch: 60, velocity: 0.8 }])
    harness.arp.noteOff(source ?? 0)
    expect(harness.stopped).toEqual([{ id: 1, force: { force: false, reason: 'manual', when: undefined } }])
  })

  test('same-target disabled parameter changes retain direct pass-through sources', () => {
    const harness = createHarness(params({ enabled: false }))
    const source = harness.arp.noteOn(60, 0.8, 12.5)
    harness.setParams(params({ enabled: false, gate: 0.25, rate: '1/8' }))
    harness.arp.configure()
    expect(harness.started).toEqual([{ pitch: 60, velocity: 0.8 }])
    expect(harness.stopped).toEqual([])
    harness.arp.noteOff(source ?? 0)
    expect(harness.stopped).toHaveLength(1)
  })

  test('BPM changes retain held sources and reschedule the next step', () => {
    const harness = createHarness(params({ rate: '1/4' }))
    harness.arp.noteOn(60, 0.8)
    harness.advance(0)
    expect(harness.started).toEqual([{ pitch: 60, velocity: 0.8 }])
    harness.setBpm(120)
    harness.arp.configure()
    expect(harness.started).toHaveLength(1)
    harness.advance(500)
    expect(harness.started).toHaveLength(2)
    expect(harness.stopped).toHaveLength(1)
  })

  test('panic and reset force-release disabled pass-through handles', () => {
    const harness = createHarness(params({ enabled: false }))
    harness.arp.noteOn(60, 0.8)
    harness.arp.noteOn(64, 0.9)
    harness.arp.panic()
    expect(harness.stopped).toEqual([
      { id: 1, force: { force: true, reason: 'manual' } },
      { id: 2, force: { force: true, reason: 'manual' } },
    ])
    harness.arp.noteOn(67, 1)
    harness.arp.reset()
    expect(harness.stopped.at(-1)).toEqual({ id: 3, force: { force: true, reason: 'manual' } })
  })

  test('parameter changes reset the sequence without retaining old voices', () => {
    const harness = createHarness()
    harness.arp.noteOn(60, 1)
    harness.advance(0)
    harness.setParams(params({ pattern: 'down', rate: '1/16' }))
    harness.arp.configure()
    expect(harness.stopped.length).toBe(1)
    harness.advance(0)
    expect(harness.started).toHaveLength(1)
    harness.advance(250)
    expect(harness.started.at(-1)?.pitch).toBe(60)
    expect(harness.started).toHaveLength(2)
  })

  test('covers directional, random, octave, and rate sequencing', () => {
    for (const pattern of ['up', 'down', 'updown', 'random-once'] as const) {
      const harness = createHarness(params({ pattern, steps: 1, rate: '1/16', gate: 1 }))
      harness.arp.noteOn(64, 1)
      harness.arp.noteOn(60, 1)
      harness.advance(0)
      harness.advance(250)
      expect(harness.started.length).toBeGreaterThanOrEqual(2)
      expect(harness.started.every((note) => note.pitch >= 60 && note.pitch <= 76)).toBe(true)
    }
  })

  test('duplicate pitches retain independent source ownership', () => {
    const harness = createHarness(params({ enabled: false, hold: false }))
    const first = harness.arp.noteOn(60, 0.5)
    const second = harness.arp.noteOn(60, 0.8)
    harness.arp.noteOff(first ?? 0)
    expect(harness.stopped.length).toBe(1)
    harness.arp.noteOff(second ?? 0)
    expect(harness.stopped.length).toBe(2)
  })

  test('track changes stop old ownership without leaking into the new track', () => {
    const harness = createHarness(params({ enabled: false }))
    const source = harness.arp.noteOn(60, 1)
    harness.setTrack('track-2')
    harness.arp.configure()
    expect(harness.stopped.length).toBe(1)
    expect(harness.arp.noteOff(source ?? 0)).toBeUndefined()
  })

  test('enabled and disabled transitions safely retrigger held source notes', () => {
    const harness = createHarness(params({ enabled: true }))
    const source = harness.arp.noteOn(60, 1)
    harness.advance(0)
    harness.setParams(params({ enabled: false }))
    harness.arp.configure()
    expect(harness.stopped.length).toBe(1)
    expect(harness.started.at(-1)?.pitch).toBe(60)
    harness.arp.noteOff(source ?? 0)
    expect(harness.stopped.length).toBe(2)
  })

  test('direct pass-through preserves source scheduling metadata', () => {
    const harness = createHarness(params({ enabled: false }))
    const source = harness.arp.noteOn(60, 1, 12.5)
    expect(source).toBe(1)
    expect(harness.startTimes).toEqual([12.5])
    harness.arp.noteOff(source ?? 0, false, 13.25)
    expect(harness.stopped).toEqual([
      { id: 1, force: { force: false, reason: 'manual', when: 13.25 } },
    ])
  })

  test('a key released before its queued step starts cancels that step, and the backend decides whether it had started', () => {
    const harness = createHarness(params({ rate: '1/4', gate: 0.5, hold: false }))
    const source = harness.arp.noteOn(60, 1) ?? 0
    harness.advance(0)
    // The second step is handed over a lead ahead of its frame at 1 s.
    harness.advance(994)
    expect(harness.startTimes).toEqual([0, 1])
    harness.arp.noteOff(source)
    expect(harness.stopped.at(-1)).toEqual({ id: 2, force: { force: false, reason: 'gate', cancel: true } })

    const late = createHarness(params({ rate: '1/4', gate: 0.5, hold: false }))
    const lateSource = late.arp.noteOn(60, 1) ?? 0
    late.advance(0)
    late.advance(994)
    late.advance(10)
    late.arp.noteOff(lateSource)
    expect(late.stopped.at(-1)).toEqual({ id: 2, force: { force: false, reason: 'gate', cancel: true } })
  })

  test('steps land on the beat grid however late the timers run', () => {
    const harness = createHarness(params({ rate: '1/8' }))
    harness.arp.noteOn(60, 1)
    harness.advance(0)

    for (let index = 0; index < 120; index += 1) harness.advance(500 + (index % 3) * 7)
    harness.advance(2_000)
    expect(harness.started.length).toBeGreaterThan(100)
    expect(harness.startTimes.every((at, index) => at === index * 0.5)).toBe(true)
  })

  test('adding and releasing keys keeps the pattern position', () => {
    const harness = createHarness(params({ hold: false, rate: '1/4', gate: 1 }))
    const c = harness.arp.noteOn(60, 1)
    harness.arp.noteOn(64, 1)
    harness.advance(0)
    harness.advance(1_000)
    harness.arp.noteOn(67, 1)
    harness.advance(1_000)
    harness.arp.noteOff(c ?? 0)
    harness.advance(1_000)
    harness.advance(1_000)
    expect(harness.started.map((note) => note.pitch)).toEqual([60, 64, 67, 67, 64])
    expect(harness.startedAtMs()).toEqual([0, 1_000, 2_000, 3_000, 4_000])
  })

  test('clip and live playback share Off, Note, and Beat restart points', () => {
    for (const retrigger of ['off', 'note', 'beat'] as const) {
      const settings = params({ rate: '1/8', steps: 0, retrigger, interval: 2 })
      const harness = createHarness(settings)
      harness.setPlaying(true)
      harness.arp.noteOn(60, 1)
      harness.advance(1200)
      harness.arp.noteOn(64, 1)
      harness.advance(0)
      harness.advance(2790)

      const clip = arpeggiateClipNotes([
        { beat: 0, length: 4, pitch: 60, velocity: 1 },
        { beat: 1.2, length: 2.8, pitch: 64, velocity: 1 },
      ], settings, 4)

      const live = harness.started.flatMap((event, index) => {
        const beat = harness.startBeats[index]

        return beat === undefined ? [] : [[beat, event.pitch]]
      })

      expect(clip.map(({ beat, pitch }) => [beat, pitch]), retrigger)
        .toEqual(live)
    }
  })

  test('hold extends while keys are down and the next chord after every key is up replaces it', () => {
    const harness = createHarness(params({ hold: true, rate: '1/4', gate: 1 }))
    const c = harness.arp.noteOn(60, 1) ?? 0
    const e = harness.arp.noteOn(64, 1) ?? 0
    harness.advance(0)
    harness.arp.noteOff(c)
    const g = harness.arp.noteOn(67, 1) ?? 0
    harness.arp.noteOff(e)
    harness.advance(1_000)
    harness.advance(1_000)
    expect(harness.started.map((note) => note.pitch)).toEqual([60, 64, 67])
    harness.arp.noteOff(g)
    const keys = [...harness.started]
    harness.advance(1_000)
    expect(harness.started.slice(keys.length).map((note) => note.pitch)).toEqual([60])
    harness.arp.noteOn(72, 1)
    harness.advance(1_000)
    harness.advance(1_000)
    expect(harness.started.slice(keys.length + 1).map((note) => note.pitch)).toEqual([72, 72, 72])
  })

  test('hold: while a key is down, playing a kept note again removes it and the step position carries on', () => {
    const harness = createHarness(params({ hold: true, rate: '1/4', gate: 1 }))
    const [c = 0, e = 0, g = 0] = [60, 64, 67].map((pitch) => harness.arp.noteOn(pitch, 1) ?? 0)
    harness.advance(0)
    harness.arp.noteOff(e)
    harness.arp.noteOff(g)
    harness.advance(3_000)
    expect(harness.started.map((note) => note.pitch)).toEqual([60, 64, 67, 60])
    const d = harness.arp.noteOn(62, 1) ?? 0
    harness.arp.noteOff(d)
    harness.advance(4_000)
    expect(harness.started.slice(4).map((note) => note.pitch)).toEqual([60, 62, 64, 67])
    expect(harness.arp.noteOn(62, 1)).toBeUndefined()
    harness.advance(3_000)
    expect(harness.started.slice(8).map((note) => note.pitch)).toEqual([67, 60, 64])
    expect(harness.startedAtMs()).toEqual(harness.startedAtMs().map((_, index) => index * 1_000))
    harness.arp.noteOff(c)
    harness.arp.noteOn(62, 1)
    harness.advance(1_000)
    harness.advance(1_000)
    expect(harness.started.slice(11).map((note) => note.pitch)).toEqual([62, 62, 62])
  })

  test('hold: a key that is still down is not removed by a second press of its pitch', () => {
    const harness = createHarness(params({ hold: true, rate: '1/4', gate: 1 }))
    harness.arp.noteOn(60, 1)
    harness.arp.noteOn(60, 1)
    harness.advance(0)
    harness.advance(2_000)
    expect(harness.started.map((note) => note.pitch)).toEqual([60, 60, 60])
  })

  test('stopped transport: a fresh set starts on its press, not on the next grid beat', () => {
    const harness = createHarness(params({ hold: false, rate: '1/4', gate: 1 }))
    harness.arp.configure()
    harness.advance(2_300)
    const a = harness.arp.noteOn(60, 1) ?? 0
    harness.advance(0)
    harness.advance(1_000)
    harness.arp.noteOff(a)
    harness.advance(400)
    harness.arp.noteOn(64, 1)
    harness.advance(0)
    harness.advance(1_000)
    expect(harness.startedAtMs()).toEqual([2_300, 3_300, 3_700, 4_700])
  })

  test('stopped transport: keys added to a running set keep its grid', () => {
    const harness = createHarness(params({ hold: false, rate: '1/4', gate: 1 }))
    harness.arp.noteOn(60, 1)
    harness.advance(0)
    harness.advance(400)
    harness.arp.noteOn(64, 1)
    harness.advance(1_600)
    expect(harness.startedAtMs()).toEqual([0, 1_000, 2_000])
  })

  test('playing transport: a fresh set waits for the next rate-grid beat', () => {
    const harness = createHarness(params({ hold: false, rate: '1/4', gate: 1 }))
    harness.setPlaying(true)
    harness.arp.configure()
    harness.advance(2_300)
    harness.arp.noteOn(60, 1)
    // The step is handed over just ahead of its audio time, never before the lead.
    harness.advance(693)
    expect(harness.started).toEqual([])
    harness.advance(1_007)
    expect(harness.startedAtMs()).toEqual([3_000, 4_000])
  })

  test('turning hold off drops the keys it was keeping', () => {
    const harness = createHarness(params({ hold: true, rate: '1/4' }))
    const a = harness.arp.noteOn(60, 1) ?? 0
    const b = harness.arp.noteOn(64, 1) ?? 0
    harness.arp.noteOff(a)
    harness.setParams(params({ hold: false, rate: '1/4' }))
    harness.arp.noteOff(b)
    const count = harness.started.length
    harness.advance(3_000)
    expect(harness.started.length).toBe(count)
  })

  describe('on the song grid', () => {
    const FRAME_RATE = 48_000
    const frames = (seconds: number | undefined) => Math.round((seconds ?? Number.NaN) * FRAME_RATE)

    const play = (harness: ReturnType<typeof createHarness>, until: number, step = 5) => {
      for (let at = 0; at < until; at += step) harness.advance(step)
    }

    const chord = (harness: ReturnType<typeof createHarness>) => {
      harness.setPlaying(true)
      harness.arp.configure()

      for (const pitch of [60, 64, 67]) harness.arp.noteOn(pitch, 1)
    }

    test('1/16 at 120 bpm over 4 bars: every step and gate release is on its exact frame with no drift or jitter', () => {
      const harness = createHarness(params({ rate: '1/16', gate: 0.8, hold: false }), { lateness: (timer) => (timer * 7) % 5 })
      harness.setBpm(120)
      chord(harness)
      play(harness, 8_000)
      const steps = 64
      const stepFrames = 6_000
      expect(harness.started.slice(0, steps).map((note) => note.pitch)).toEqual(Array.from({ length: steps }, (_, index) => [60, 64, 67][index % 3]))
      expect(harness.startTimes.slice(0, steps).map(frames)).toEqual(Array.from({ length: steps }, (_, index) => index * stepFrames))
      expect(harness.startBeats.slice(0, steps)).toEqual(Array.from({ length: steps }, (_, index) => index / 4))
      const releases = harness.stopped.slice(0, steps).map((stop) => frames(stop.force?.at))
      expect(releases).toEqual(Array.from({ length: steps }, (_, index) => index * stepFrames + 4_800))
    })

    test('a tempo change keeps the song grid: every step once, spaced by the new tempo', () => {
      const harness = createHarness(params({ rate: '1/16', gate: 0.5, hold: false }), { lateness: (timer) => timer % 4 })
      harness.setBpm(120)
      chord(harness)
      play(harness, 1_000)
      harness.setBpm(90)
      harness.arp.configure()
      play(harness, 3_000)
      const beats = harness.startBeats.map((beat) => beat ?? Number.NaN)
      expect(beats).toEqual(Array.from({ length: beats.length }, (_, index) => index / 4))
      const seconds = harness.startTimes.map((time) => time ?? Number.NaN)
      const changeIndex = beats.findIndex((_, index) => index > 0 && seconds[index]! - seconds[index - 1]! > 0.14)
      expect(changeIndex).toBeGreaterThan(6)

      for (let index = changeIndex; index < beats.length; index += 1) {
        expect(frames(seconds[index]! - seconds[index - 1]!)).toBe(frames(0.25 * 60 / 90))
      }
    })

    test('a locate while playing re-syncs to the song grid without a double or skipped step', () => {
      const harness = createHarness(params({ rate: '1/16', gate: 0.5, hold: false }))
      harness.setBpm(120)
      chord(harness)
      play(harness, 1_000)
      const before = harness.started.length
      harness.locate(40.1)
      play(harness, 1_000)
      const beats = harness.startBeats.map((beat) => beat ?? Number.NaN)
      expect(beats.slice(0, before)).toEqual(Array.from({ length: before }, (_, index) => index / 4))
      expect(beats.slice(before)).toEqual(Array.from({ length: beats.length - before }, (_, index) => 40.25 + index / 4))
      harness.locate(2.1)
      play(harness, 600)
      expect(harness.startBeats.slice(beats.length).map((beat) => beat ?? Number.NaN)).toEqual(
        Array.from({ length: harness.startBeats.length - beats.length }, (_, index) => 2.25 + index / 4),
      )
    })
  })
})
