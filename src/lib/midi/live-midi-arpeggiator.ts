import { arpeggiatorStepBeats, arpeggiatorSteps, type ArpeggiatorParams } from '@daw-browser/shared'

export type LiveMidiArpeggiatorScheduler = {
  schedule: (callback: () => void, delayMs: number) => number
  clear: (timer: number) => void
}

export type LiveMidiArpeggiatorRelease = {
  force?: boolean
  reason?: 'manual' | 'gate'
  // Seconds on the audio context: a hardware note-off's timestamp.
  when?: number
  // Seconds on the clock's audio time: the exact time of an arp release.
  at?: number
  // The song beat of an arp release that follows the song grid.
  songBeat?: number
  // The key went up before the gate release was due. The backend drops a step it still holds for its frame, so it never
  // sounds on any instrument, and releases one that already started.
  cancel?: boolean
}

export type LiveMidiArpeggiatorClock = {
  // Seconds on the audio clock the backends schedule against.
  now: () => number
  // The song position in beats while the transport plays, undefined while it is stopped.
  songBeat: () => number | undefined
  // How far ahead of its audio time the active backend takes an event: the portable host applies one in the first
  // render block after it arrives, the native host holds one until its transport frame.
  leadSec: () => number
}

type LiveMidiArpeggiatorConfig = {
  trackId: string | undefined
  params: ArpeggiatorParams | undefined
  bpm: number
}

type SourceNote<Handle> = {
  pitch: number
  velocity: number
  when?: number
  handle?: Handle
  // Arp sources only: false once the key is up but Hold keeps the note in the pattern.
  down?: boolean
}

type EmittedNote<Handle> = {
  handle: Handle
  releaseTime: number
  releaseBeat: number | undefined
}

type LiveMidiArpeggiatorOptions<Handle> = {
  getConfig: () => LiveMidiArpeggiatorConfig
  // `when` is a hardware note's timestamp. An arp step has `at`, its exact audio time, and `songBeat` while it sits on the song grid.
  start: (note: { trackId: string; pitch: number; velocity: number; when?: number; at?: number; songBeat?: number }) => Handle | undefined
  stop: (handle: Handle, release?: LiveMidiArpeggiatorRelease) => void
  scheduler?: LiveMidiArpeggiatorScheduler
  clock: LiveMidiArpeggiatorClock
}

// A wake aimed at a step can land a float rounding short of its lead; the slack keeps that step in the range.
const DUE_SLACK_SEC = 1e-6

// A transport position further than this from the running grid is a locate, not a late reading.
const RELOCATE_TOLERANCE_SEC = 0.1

const configFingerprint = (config: LiveMidiArpeggiatorConfig) => JSON.stringify(config)

export function createLiveMidiArpeggiator<Handle>(
  options: LiveMidiArpeggiatorOptions<Handle>,
) {
  // Live musical timing needs one bounded timer, aimed at the next due step or gate release and cancelled on reset.
  const scheduler: LiveMidiArpeggiatorScheduler = options.scheduler ?? {
    schedule: (callback, delayMs) => window.setTimeout(callback, delayMs),
    clear: (timer) => window.clearTimeout(timer),
  }

  const { clock } = options
  const sourceNotes = new Map<number, SourceNote<Handle>>()
  const emittedNotes = new Map<number, EmittedNote<Handle>>()
  let nextSourceId = 1
  let nextEmissionId = 1
  // Beats are a linear function of audio time. While the transport plays the grid is anchored to the song position and
  // re-anchored on a locate; stopped, it free-runs from the press that started the set. Steps are read from it by
  // position, so a late timer never shifts a step. The cursor is a time: every step before it has been emitted.
  let grid = { time: 0, beat: 0, bpm: 0 }
  let followsSong = false
  let cursorTime = 0
  let nextStepTimer: number | undefined
  let configKey = ''
  let previousConfig: LiveMidiArpeggiatorConfig | undefined
  let generation = 0

  const currentConfig = () => options.getConfig()
  const enabled = () => currentConfig().params?.enabled === true

  const beatAt = (time: number) => grid.beat + (time - grid.time) * grid.bpm / 60
  const timeAt = (beat: number) => grid.time + (beat - grid.beat) * 60 / grid.bpm

  // The grid at `time` on the current tempo: the song position while playing, else the free-running beat.
  const anchorGrid = (time: number, bpm: number) => {
    const song = clock.songBeat()

    grid = { time, beat: song ?? (grid.bpm > 0 ? beatAt(time) : 0), bpm }
    followsSong = song !== undefined
  }

  // Cursor and grid stay in step with the transport: a start or a locate re-anchors both, a late reading changes nothing.
  const followSong = (time: number) => {
    const song = clock.songBeat()

    if (song === undefined) {
      followsSong = false

      return
    }

    if (followsSong && Math.abs(song - beatAt(time)) * 60 / grid.bpm <= RELOCATE_TOLERANCE_SEC) return
    anchorGrid(time, grid.bpm)
    cursorTime = time
  }

  const clearNextStepTimer = () => {
    if (nextStepTimer === undefined) return
    scheduler.clear(nextStepTimer)
    nextStepTimer = undefined
  }

  const releaseEmission = (emissionId: number, force = false, scheduled = false) => {
    const emitted = emittedNotes.get(emissionId)

    if (!emitted) return
    emittedNotes.delete(emissionId)
    // A release before the gate end is the key going up. The backend holds a step for its frame and knows whether it has
    // started, so it decides: a held step never sounds, which a note-off at its frame would not guarantee for a one-shot.
    const release = scheduled ? { at: emitted.releaseTime, songBeat: emitted.releaseBeat } : { cancel: true }

    options.stop(emitted.handle, { force, reason: force ? 'manual' : 'gate', ...release })
  }

  const releaseAllEmitted = (force = false) => {
    for (const [emissionId] of emittedNotes) releaseEmission(emissionId, force)
  }

  const stopArpeggiator = (force = false) => {
    generation += 1
    clearNextStepTimer()
    releaseAllEmitted(force)
  }

  let latched = false

  const allReleased = () => sourceNotes.size > 0 && [...sourceNotes.values()].every((held) => held.down === false)

  // Keys Hold kept in the pattern leave it once Hold is off.
  const dropReleasedSources = () => {
    for (const [sourceId, source] of sourceNotes) if (source.down === false) sourceNotes.delete(sourceId)
  }

  const heldNotes = () => [...sourceNotes.values()].map(({ pitch, velocity }) => ({ pitch, velocity }))

  const scheduleNextWake = (token: number) => {
    const config = currentConfig()
    const params = config.params

    if (
      token !== generation
      || !config.trackId
      || !params?.enabled
      || sourceNotes.size === 0
    ) return
    const stepBeats = arpeggiatorStepBeats(params.rate, params.rateMode, params.freeMs, config.bpm)
    let due = timeAt(Math.ceil(beatAt(cursorTime) / stepBeats - 1e-9) * stepBeats)

    for (const { releaseTime } of emittedNotes.values()) due = Math.min(due, releaseTime)
    nextStepTimer = scheduler.schedule(() => wake(token), Math.max(0, (due - clock.leadSec() - clock.now()) * 1000))
  }

  // Hands the backend every gate release and step due within the lead, each with its audio time.
  const wake = (token: number) => {
    nextStepTimer = undefined

    if (token !== generation) return

    if (configFingerprint(currentConfig()) !== configKey) {
      configure()

      return
    }

    const { trackId, params, bpm } = currentConfig()

    if (!trackId || !params) return
    const time = clock.now()
    followSong(time)

    // A stalled timer (a throttled tab) resumes at the present instead of playing the steps it missed in a burst.
    if (time - cursorTime > RELOCATE_TOLERANCE_SEC) cursorTime = time
    // The timer wakes a lead before a due event and hands the backend everything due by then with its exact audio time.
    const horizon = time + clock.leadSec() + DUE_SLACK_SEC

    for (const [emissionId, { releaseTime }] of emittedNotes) if (releaseTime <= horizon) releaseEmission(emissionId, false, true)
    const following = followsSong

    const retriggerBeat = params.retrigger === 'beat'
      ? Math.floor(beatAt(cursorTime) / (params.interval ?? 1)) * (params.interval ?? 1)
      : params.retrigger === 'note'
        ? grid.beat
        : 0

    const repeatStartBeat = params.retrigger === 'off' ? grid.beat : retriggerBeat

    for (const step of arpeggiatorSteps(heldNotes(), params, beatAt(cursorTime), beatAt(horizon), bpm, retriggerBeat, repeatStartBeat)) {
      const when = timeAt(step.beat)
      const songBeat = following ? step.beat : undefined
      const handle = options.start({ trackId, pitch: step.pitch, velocity: step.velocity, at: when, songBeat })

      if (handle === undefined) continue
      const emissionId = nextEmissionId
      nextEmissionId += 1
      const releaseBeat = step.beat + step.length

      emittedNotes.set(emissionId, {
        handle,
        releaseTime: timeAt(releaseBeat),
        releaseBeat: following ? releaseBeat : undefined,
      })
    }

    cursorTime = Math.max(cursorTime, horizon)
    scheduleNextWake(token)
  }

  // A restart after a parameter change resumes at the cursor so no step is replayed or skipped.
  const startStepping = (fromTime: number) => {
    cursorTime = fromTime
    generation += 1
    scheduleNextWake(generation)
  }

  const configure = () => {
    const nextConfig = currentConfig()
    const nextKey = configFingerprint(nextConfig)

    if (nextKey === configKey) return
    const bpm = Math.max(1, nextConfig.bpm)

    // With no set held the next press anchors the grid, so a tempo or track change alone does not read (and start) the
    // audio clock.
    if (bpm !== grid.bpm) {
      if (sourceNotes.size > 0) anchorGrid(clock.now(), bpm)
      else grid = { ...grid, bpm }
    }

    const hadConfig = previousConfig !== undefined
    const trackChanged = hadConfig && previousConfig?.trackId !== nextConfig.trackId
    const wasEnabled = previousConfig?.params?.enabled === true
    const holdDisabled = latched && nextConfig.params?.hold !== true
    configKey = nextKey
    previousConfig = nextConfig

    if (trackChanged || holdDisabled) latched = false

    if (nextConfig.params?.hold !== true) dropReleasedSources()
    const sources = [...sourceNotes.entries()]
    stopArpeggiator()

    if (trackChanged || holdDisabled) {
      for (const source of sources) {
        if (source[1].handle !== undefined) {
          options.stop(source[1].handle, { force: true, reason: 'manual' })
        }
      }

      sourceNotes.clear()

      return
    }

    if (enabled() && sources.length > 0) {
      if (!wasEnabled) {
        for (const [sourceId, source] of sources) {
          if (source.handle === undefined) continue
          options.stop(source.handle, { force: true, reason: 'manual' })
          sourceNotes.set(sourceId, { pitch: source.pitch, velocity: source.velocity, down: true })
        }
      }

      startStepping(wasEnabled ? cursorTime : clock.now())
    } else if (!enabled()) {
      if (wasEnabled) {
        const trackId = nextConfig.trackId

        if (trackId && !latched) {
          for (const [sourceId, source] of sources) {
            if (source.handle !== undefined) continue
            const handle = options.start({ trackId, pitch: source.pitch, velocity: source.velocity, when: source.when })

            if (handle !== undefined) sourceNotes.set(sourceId, { ...source, handle })
          }

          return
        }
      }

      if (wasEnabled) {
        for (const source of sources) {
          if (source[1].handle !== undefined) options.stop(source[1].handle, { force: true, reason: 'manual' })
        }

        sourceNotes.clear()
      }
    }
  }

  const reset = (force: boolean) => {
    latched = false
    stopArpeggiator(force)

    for (const source of sourceNotes.values()) {
      if (source.handle !== undefined) options.stop(source.handle, { force, reason: 'manual' })
    }

    sourceNotes.clear()
    configKey = ''
    previousConfig = undefined
  }

  return {
    configure,
    noteOn: (pitch: number, velocity: number, when?: number) => {
      configure()
      const config = currentConfig()

      if (!config.trackId) return undefined

      const sourceId = nextSourceId
      nextSourceId += 1

      if (!config.params?.enabled) {
        const handle = options.start({ trackId: config.trackId, pitch, velocity, when })

        if (handle === undefined) return undefined
        sourceNotes.set(sourceId, { pitch, velocity, when, handle })

        return sourceId
      }

      // The pattern repeats until another key is pressed: the first press after every key went up starts a new set.
      if (latched) {
        sourceNotes.clear()
        latched = false
      }

      // While a key is down, Hold toggles a kept pitch: playing it again takes it out of the pattern.
      const released = [...sourceNotes].filter(([, held]) => held.pitch === pitch)

      if (config.params.hold === true && released.length > 0 && released.every(([, held]) => held.down === false)) {
        for (const [releasedId] of released) sourceNotes.delete(releasedId)
        latched = allReleased()

        if (sourceNotes.size === 0) stopArpeggiator()

        return undefined
      }

      if (sourceNotes.size === 0 && clock.songBeat() === undefined) {
        grid = { time: clock.now(), beat: 0, bpm: grid.bpm }
        followsSong = false
        // A latched set was still stepping on the old origin.
        clearNextStepTimer()
      }

      latched = false
      sourceNotes.set(sourceId, { pitch, velocity, when, down: true })

      const time = clock.now()

      if (config.params.retrigger === 'note' || config.params.retrigger === 'beat') {
        const songBeat = clock.songBeat()

        if (songBeat !== undefined) {
          const interval = config.params.retrigger === 'beat' ? config.params.interval ?? 1 : 0
          const beat = interval > 0 ? Math.ceil(songBeat / interval - 1e-9) * interval : songBeat
          grid = { time: time + (beat - songBeat) * 60 / Math.max(1, config.bpm), beat, bpm: Math.max(1, config.bpm) }
          followsSong = true
        } else {
          grid = { time, beat: grid.bpm > 0 ? beatAt(time) : 0, bpm: Math.max(1, config.bpm) }
          followsSong = false
        }

        clearNextStepTimer()
        startStepping(time)
      } else if (nextStepTimer === undefined) {
        followSong(time)
        startStepping(time)
      }

      return sourceId
    },
    noteOff: (sourceId: number, force = false, when?: number) => {
      configure()
      const source = sourceNotes.get(sourceId)

      if (!source) return

      if (source.handle !== undefined) {
        sourceNotes.delete(sourceId)
        options.stop(source.handle, { force, reason: 'manual', when })

        return
      }

      // Hold keeps a released key in the pattern; new presses add to it until Hold is turned off.
      if (currentConfig().params?.hold === true && !force) {
        sourceNotes.set(sourceId, { ...source, down: false })
        latched = allReleased()

        return
      }

      sourceNotes.delete(sourceId)
      dropReleasedSources()

      if (sourceNotes.size === 0) stopArpeggiator(force)
    },
    // The backend note a played key sounds, which an arpeggiated key (its notes are the pattern's steps) has not.
    backendHandle: (sourceId: number) => sourceNotes.get(sourceId)?.handle,
    panic: () => reset(true),
    reset: () => reset(true),
  }
}
