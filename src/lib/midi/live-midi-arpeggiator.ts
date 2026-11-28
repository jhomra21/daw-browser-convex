import { arpeggiatorStepBeats, arpeggiatorSteps, type ArpeggiatorParams } from '@daw-browser/shared'

export type LiveMidiArpeggiatorScheduler = {
  schedule: (callback: () => void, delayMs: number) => number
  clear: (timer: number) => void
}

export type LiveMidiArpeggiatorRelease = {
  force?: boolean
  reason?: 'manual' | 'gate'
  when?: number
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
  releaseTimer: number
}

type LiveMidiArpeggiatorOptions<Handle> = {
  getConfig: () => LiveMidiArpeggiatorConfig
  start: (note: { trackId: string; pitch: number; velocity: number; when?: number }) => Handle | undefined
  stop: (handle: Handle, release?: LiveMidiArpeggiatorRelease) => void
  scheduler?: LiveMidiArpeggiatorScheduler
  // A stopped transport has no song position to wait for, so a fresh set starts its own grid on the press.
  isPlaying: () => boolean
  // Milliseconds on any monotonic clock; injected so tests step time without timers.
  now?: () => number
}

// A timer fires on its own step's beat, which a range excludes at its end, so the range reaches slightly past it.
const STEP_RANGE_SLACK_BEATS = 1e-6

const configFingerprint = (config: LiveMidiArpeggiatorConfig) => JSON.stringify(config)

export function createLiveMidiArpeggiator<Handle>(
  options: LiveMidiArpeggiatorOptions<Handle>,
) {
  // Live musical timing is event-driven but needs one bounded timer for the next
  // step and one bounded timer for each gate release. Both are cancelled on reset.
  const scheduler: LiveMidiArpeggiatorScheduler = options.scheduler ?? {
    schedule: (callback, delayMs) => window.setTimeout(callback, delayMs),
    clear: (timer) => window.clearTimeout(timer),
  }

  const now = options.now ?? (() => performance.now())
  const sourceNotes = new Map<number, SourceNote<Handle>>()
  const emittedNotes = new Map<number, EmittedNote<Handle>>()
  let nextSourceId = 1
  let nextEmissionId = 1
  // The song beat is a free-running clock re-anchored when the bpm changes; steps are read from it by position,
  // so the timer only wakes the arp and its lateness never shifts a step.
  let anchorMs = 0
  let anchorBeat = 0
  let clockBpm = 0
  let cursorBeat = 0
  let nextStepTimer: number | undefined
  let configKey = ''
  let previousConfig: LiveMidiArpeggiatorConfig | undefined
  let generation = 0

  const currentConfig = () => options.getConfig()
  const enabled = () => currentConfig().params?.enabled === true

  const beatNow = () => anchorBeat + (clockBpm > 0 ? (now() - anchorMs) * clockBpm / 60_000 : 0)

  const rebase = (bpm: number) => {
    const nextBpm = Math.max(1, bpm)

    if (nextBpm === clockBpm) return
    anchorBeat = beatNow()
    anchorMs = now()
    clockBpm = nextBpm
  }

  const clearNextStepTimer = () => {
    if (nextStepTimer === undefined) return
    scheduler.clear(nextStepTimer)
    nextStepTimer = undefined
  }

  const releaseEmission = (emissionId: number, force = false) => {
    const emitted = emittedNotes.get(emissionId)

    if (!emitted) return
    emittedNotes.delete(emissionId)
    scheduler.clear(emitted.releaseTimer)
    options.stop(emitted.handle, {
      force,
      reason: force ? 'manual' : 'gate',
    })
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

  const scheduleNextStep = (token: number) => {
    const config = currentConfig()
    const params = config.params

    if (
      token !== generation
      || !config.trackId
      || !params?.enabled
      || sourceNotes.size === 0
    ) return
    const stepBeats = arpeggiatorStepBeats(params.rate)
    const msPerBeat = 60_000 / clockBpm
    const nextBeat = Math.ceil(cursorBeat / stepBeats - 1e-9) * stepBeats
    nextStepTimer = scheduler.schedule(() => {
      nextStepTimer = undefined

      if (token !== generation) return

      if (configFingerprint(currentConfig()) !== configKey) {
        configure()

        return
      }

      const trackId = config.trackId
      const to = beatNow() + STEP_RANGE_SLACK_BEATS

      if (!trackId) return

      for (const step of arpeggiatorSteps(heldNotes(), params, cursorBeat, to)) {
        const handle = options.start({ trackId, pitch: step.pitch, velocity: step.velocity })

        if (handle === undefined) continue
        const emissionId = nextEmissionId
        nextEmissionId += 1

        const releaseTimer = scheduler.schedule(() => releaseEmission(emissionId), step.length * msPerBeat)

        emittedNotes.set(emissionId, { handle, releaseTimer })
      }

      cursorBeat = to
      scheduleNextStep(token)
    }, Math.max(0, (nextBeat - beatNow()) * msPerBeat))
  }

  // A restart after a parameter change resumes at the cursor so no step is replayed or skipped.
  const startStepping = (fromBeat: number) => {
    cursorBeat = fromBeat
    generation += 1
    scheduleNextStep(generation)
  }

  const configure = () => {
    const nextConfig = currentConfig()
    const nextKey = configFingerprint(nextConfig)

    if (nextKey === configKey) return
    rebase(nextConfig.bpm)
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

      startStepping(wasEnabled ? cursorBeat : beatNow())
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

      if (sourceNotes.size === 0 && !options.isPlaying()) {
        anchorBeat = 0
        anchorMs = now()
        // A latched set was still stepping on the old origin.
        clearNextStepTimer()
      }

      latched = false
      sourceNotes.set(sourceId, { pitch, velocity, when, down: true })

      if (nextStepTimer === undefined) startStepping(beatNow())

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
    panic: () => reset(true),
    reset: () => reset(true),
  }
}
