import { createEffect, createMemo, createSignal, onCleanup, untrack, type Accessor, onSettled, createTrackedEffect } from 'solid-js'

import type { AudioEngine } from '@daw-browser/audio-engine/audio-engine'
import { createStoredValue } from '~/lib/stored-value'
import { DEFAULT_NOTE_VELOCITY } from '~/lib/midi-editor-grid'
import { createTimelineTrackIndex } from '@daw-browser/timeline-core/track-index'
import type { Track } from '@daw-browser/timeline-core/types'
import { isClipKindCompatibleWithTrack, bestEffort, type ProjectMidiMapping } from '@daw-browser/shared'
import { useMidiKeyboardInput } from './useMidiKeyboardInput'
import { useProjectMidiMappings } from './useProjectMidiMappings'
import { useMidiAccess } from '~/context/midi-access'
import { createLiveMidiRouter } from '~/lib/midi/live-midi-router'
import { createLiveMidiExpression } from '~/lib/midi/live-midi-expression'
import { createProjectMidiMappingRouter, type MappedMove } from '~/lib/midi/project-midi-mapping-router'
import type { LiveProcessorControl, LiveVstParameterSink } from '~/lib/live-processor-control'
import { shouldUseNativeLiveMidi } from '~/lib/midi/live-midi-backend'
import { projectMidiProjectTracks, subscribeMidiProjectProjection } from '~/lib/midi/editor-persistence'
import { createDesktopAudioLifecycleReconciler } from '~/lib/desktop-audio-lifecycle'
import { createLiveMidiArpeggiator, type LiveMidiArpeggiatorClock, type LiveMidiArpeggiatorRelease } from '~/lib/midi/live-midi-arpeggiator'
import { createKeyedTimers } from '~/lib/keyed-timers'

import type { TimelineSelectionController } from '~/lib/timeline-selection'
import type { createNativeLiveMidi, NativeLiveMidiNoteHandle } from '~/lib/desktop/native-live-midi'
import type { PortableLiveNoteHandle } from '~/lib/portable-browser-playback-controller'
import type { PortableExpressionKind } from '@daw-browser/audio-engine/portable-frame-scheduling'
import { desktopBridge } from '~/lib/runtime'

type UseTimelineMidiOverlayOptions = {
  audioEngine: AudioEngine
  requiresNativeAudio?: boolean
  tracks: Accessor<Track[]>
  projectId: Accessor<string>
  bpm: Accessor<number>
  isPlaying: Accessor<boolean>
  playheadSec: Accessor<number>
  selection: TimelineSelectionController
  activeRecordingTargetId?: Accessor<string | null>
  dockedMidiClipId: Accessor<string | null>
  // The mappings of a cloud project, from its timeline view; a local project's are read from its project state.
  cloudMidiMappings?: Accessor<readonly ProjectMidiMapping[] | undefined>
  // The prepared browser session's live parameter path, once there is one.
  liveProcessorControl?: () => Pick<LiveProcessorControl, 'preview'> | undefined
  // The desktop host's VST3 parameter queue while a native session is prepared to play one.
  nativeVstParameters?: () => LiveVstParameterSink | undefined
  // A controller moved a mapped parameter. Called with or without a session: the parameter follows and saves either way.
  onMappedMove?: (move: MappedMove, details: { immediate: boolean }) => void
  // Drops the mapped moves still waiting to be saved: the project or its mappings changed under them.
  cancelMappedMoves?: () => void
  nativeLiveMidi?: {
    isActive: () => boolean
    isAvailable: () => boolean
    start: (note: { trackId: string; pitch: number; velocity: number; songSec?: number }) => NativeLiveMidiNoteHandle | undefined
    stop: (handle: NativeLiveMidiNoteHandle, force?: boolean, songSec?: number) => void
    // Ends a note whose host may still hold its note-on for a future frame, which then never sounds.
    cancel: (handle: NativeLiveMidiNoteHandle) => void
    expression: ReturnType<typeof createNativeLiveMidi>['sendExpression']
    // Whether the host holds an event for a future transport frame: while the transport runs without a loop.
    canHoldFrames?: () => boolean
    subscribeReset?: (listener: () => void) => () => boolean
  }
  effectsPanelOpen: Accessor<boolean>
  portableLiveMidi?: {
    prepare: () => void
    start: (note: { trackId: string; pitch: number; velocity: number; when?: number }) => PortableLiveNoteHandle | undefined
    stop: (handle: PortableLiveNoteHandle, force?: boolean, when?: number) => void
    cancel: (handle: PortableLiveNoteHandle) => void
    expression: (expression: { trackId: string; kind: PortableExpressionKind; value: number; note?: PortableLiveNoteHandle; when?: number }) => void
  }
}

type UseTimelineMidiOverlayReturn = {
  midiEditorClipId: Accessor<string | null>
  auditionNote: (trackId: string, pitch: number, velocity?: number, durSec?: number) => void
  midiKeyboard: {
    enabled: Accessor<boolean>
    canPlay: Accessor<boolean>
    targetLabel: Accessor<string | null>
    octave: Accessor<number>
    toggle: () => void
    isActive: (pitch: number) => boolean
  }
}

// Both hosts hold a live event until its frame, and a note played in the meantime is not held up behind it.
const LIVE_LEAD_SEC = 0.05

type LiveBackendHandle = NativeLiveMidiNoteHandle | PortableLiveNoteHandle

type LiveNote =
  | { handle: number; arpeggiator: ReturnType<typeof createLiveMidiArpeggiator<LiveBackendHandle>> }

export function useTimelineMidiOverlay(
  options: UseTimelineMidiOverlayOptions,
): UseTimelineMidiOverlayReturn {
  const midiAccess = useMidiAccess()
  const requiresNativeAudio = options.requiresNativeAudio === true
  const [midiKeyboardEnabled, setMidiKeyboardEnabled] = createSignal(false)
  const [projectionRevision, setProjectionRevision] = createSignal(0)
  const activeLiveNotes = new Map<number, LiveNote>()

  const auditionReleaseTimers = createKeyedTimers({
    schedule: (callback, delayMs) => window.setTimeout(callback, delayMs),
    clear: (timer) => window.clearTimeout(timer),
  })

  let liveTargetKey: string | undefined

  const projectedTracks = createMemo(() => {
    projectionRevision()

    return projectMidiProjectTracks(options.projectId(), options.tracks())
  })

  const trackIndex = createMemo(() => createTimelineTrackIndex(projectedTracks()))

  const midiEditorClipId = createMemo(() => {
    const clipId = options.dockedMidiClipId()

    return clipId && trackIndex().clipEntryById.get(clipId)?.clip.midi ? clipId : null
  })

  const storedMidiKeyboardEnabled = createStoredValue<boolean>({
    key: (scope) => `mb:midi_kb:${scope}`,
    fallback: () => false,
    parse: (raw) => raw === '1',
    serialize: (value) => value ? '1' : '0',
  })

  const midiKeyboardStorageScope = () => options.projectId() || 'default'

  const isPlayableMidiTrack = (track: Track | undefined) => isClipKindCompatibleWithTrack(track, 'midi')

  const resolveTargetTrack = () => {
    const recordingTrackId = options.activeRecordingTargetId?.()

    if (recordingTrackId) {
      const recordingTrack = trackIndex().trackById.get(recordingTrackId)

      if (isPlayableMidiTrack(recordingTrack)) return recordingTrack
    }

    const clipId = midiEditorClipId()

    if (clipId) {
      const match = trackIndex().clipEntryById.get(clipId)

      if (match && isPlayableMidiTrack(match.track)) return match.track
    }

    const fxTarget = options.selection.selectedFXTarget()

    if (fxTarget !== 'master') {
      const track = trackIndex().trackById.get(fxTarget)

      if (isPlayableMidiTrack(track)) return track
    }

    const selectedTrack = trackIndex().trackById.get(options.selection.selectedTrackId())

    if (isPlayableMidiTrack(selectedTrack)) return selectedTrack

    return undefined
  }

  const midiKeyboardTarget = createMemo(resolveTargetTrack)
  const audioHostBridge = desktopBridge()?.audioHost
  const hasAudioLifecycle = audioHostBridge !== undefined
  const lifecycleBridge = audioHostBridge
  let midiSuspended = false
  let nativeMidiReady = !hasAudioLifecycle
  const resolveTargetTrackId = () => midiKeyboardTarget()?.id
  const midiKeyboardCanPlay = createMemo(() => Boolean(midiKeyboardTarget()))
  const midiKeyboardTargetLabel = createMemo(() => midiKeyboardTarget()?.name ?? null)

  const usesNativeLiveMidi = (native: UseTimelineMidiOverlayOptions['nativeLiveMidi']): native is NonNullable<typeof native> =>
    native !== undefined
    && !midiSuspended
    && (requiresNativeAudio || (nativeMidiReady && shouldUseNativeLiveMidi(native)))

  // The arp's audio clock. The portable session plays on the audio context, so its time is the context's and the song
  // position the engine clock's. The native host has no context here: its notes are placed by song position (the
  // host holds an event for its transport frame), so time only paces the timer and the position is the published
  // playhead. The portable host holds an event for its context frame; the native one for its transport frame.
  const liveClock: LiveMidiArpeggiatorClock = {
    now: () => {
      if (usesNativeLiveMidi(options.nativeLiveMidi)) return performance.now() / 1000
      // Before the context exists the audio clock reads 0, which would anchor a fresh set's grid at the wrong time.
      options.audioEngine.ensureAudio()

      return options.audioEngine.currentTime
    },
    songBeat: () => {
      if (!options.isPlaying()) return undefined
      const songSec = usesNativeLiveMidi(options.nativeLiveMidi) ? options.playheadSec() : options.audioEngine.currentTimelineSec

      return songSec * options.bpm() / 60
    },
    leadSec: () => usesNativeLiveMidi(options.nativeLiveMidi)
      ? options.nativeLiveMidi.canHoldFrames?.() ? LIVE_LEAD_SEC : 0
      : LIVE_LEAD_SEC,
  }

  // An arp time follows the native clock while the native host is in use, even for a note the portable session plays
  // when the host declines its track; the portable session takes the audio context's time.
  const contextTimeOfArpTime = (time: number | undefined) => time !== undefined && usesNativeLiveMidi(options.nativeLiveMidi)
    ? time - performance.now() / 1000 + options.audioEngine.currentTime
    : time

  const songSecOfBeat = (songBeat: number | undefined) => songBeat === undefined ? undefined : songBeat * 60 / options.bpm()

  // Every note, played or arpeggiated, goes to the native host or to the portable session. An arp step carries its audio
  // time and song position; the backend places it at the context frame (portable) or the transport frame (native).
  const liveNoteBackend = {
    start: (note: { trackId: string; pitch: number; velocity: number; when?: number; at?: number; songBeat?: number }): LiveBackendHandle | undefined => {
      if (usesNativeLiveMidi(options.nativeLiveMidi)) {
        const handle = options.nativeLiveMidi.start({ trackId: note.trackId, pitch: note.pitch, velocity: note.velocity, songSec: songSecOfBeat(note.songBeat) })

        if (handle) return handle
      }

      if (requiresNativeAudio) return undefined

      options.audioEngine.ensureAudio()
      bestEffort(options.audioEngine.resume(), 'the note starts without waiting for the context to resume')

      return options.portableLiveMidi?.start({ trackId: note.trackId, pitch: note.pitch, velocity: note.velocity, when: note.at === undefined ? note.when : contextTimeOfArpTime(note.at) })
    },
    stop: (handle: LiveBackendHandle, release: LiveMidiArpeggiatorRelease = {}) => {
      const force = release.force === true

      if (release.cancel) {
        if (handle.backend === 'native') options.nativeLiveMidi?.cancel(handle)
        else options.portableLiveMidi?.cancel(handle)

        return
      }

      if (handle.backend === 'native') options.nativeLiveMidi?.stop(handle, force, songSecOfBeat(release.songBeat))
      else options.portableLiveMidi?.stop(handle, force, release.at === undefined ? release.when : contextTimeOfArpTime(release.at))
    },
  }

  // Wheel and pressure go where the notes they move went: a note's own backend, else the one the next note would use.
  const liveExpression = createLiveMidiExpression<LiveBackendHandle>({
    held: (sourceId, channel, note) => hardwareRouter.held(sourceId, channel, note),
    backendHandle: (sourceId) => liveArpeggiator.backendHandle(sourceId),
    trackId: resolveTargetTrackId,
    send: ({ trackId, kind, value, handle, when }) => {
      if (handle?.backend === 'native' || (handle === undefined && usesNativeLiveMidi(options.nativeLiveMidi))) {
        options.nativeLiveMidi?.expression({ trackId, kind, value, note: handle?.backend === 'native' ? handle : undefined })
      } else if (!requiresNativeAudio) {
        options.portableLiveMidi?.expression({ trackId, kind, value, note: handle?.backend === 'portable' ? handle : undefined, when })
      }
    },
  })

  // The channel each hardware note came in on, for the member channel's expression to forget when the note ends.
  const hardwareNoteChannels = new Map<number, { sourceId: string; channel: number }>()

  const liveArpeggiator = createLiveMidiArpeggiator<LiveBackendHandle>({
    ...liveNoteBackend,
    clock: liveClock,
    getConfig: () => {
      const trackId = resolveTargetTrackId()

      return {
        trackId,
        params: trackId ? options.audioEngine.instruments.getTrackArpeggiator(trackId) : undefined,
        bpm: options.bpm(),
      }
    },
  })

  const stopLiveNote = (pitch: number, force = false) => {
    try {
      const entry = activeLiveNotes.get(pitch)

      if (!entry) return
      activeLiveNotes.delete(pitch)
      auditionReleaseTimers.cancel(pitch)
      entry.arpeggiator.noteOff(entry.handle, force)
    } catch {}
  }

  const forceStopAllLiveNotes = () => {
    for (const pitch of Array.from(activeLiveNotes.keys())) {
      stopLiveNote(pitch, true)
    }

    auditionReleaseTimers.clear()
    hardwareRouter.panic()
    liveArpeggiator.panic()
    hardwareNoteChannels.clear()
    liveExpression.reset()
  }

  const stopNativeLiveNotes = () => {
    forceStopAllLiveNotes()
  }

  const auditionNote = (trackId: string, pitch: number, velocity = DEFAULT_NOTE_VELOCITY, durSec = 0.35) => {
    try {
      if (!isPlayableMidiTrack(trackIndex().trackById.get(trackId))) return

      const auditionArpeggiator = createLiveMidiArpeggiator<LiveBackendHandle>({
        ...liveNoteBackend,
        clock: liveClock,
        getConfig: () => ({
          trackId,
          params: options.audioEngine.instruments.getTrackArpeggiator(trackId),
          bpm: options.bpm(),
        }),
      })

      stopLiveNote(pitch, true)

      const sourceId = auditionArpeggiator.noteOn(pitch, velocity)

      if (sourceId === undefined) return
      activeLiveNotes.set(pitch, { handle: sourceId, arpeggiator: auditionArpeggiator })
      // UI audition notes have no sustained pointer lifecycle; this bounded one-shot note-off prevents a successful
      // preview from hanging. A plain note is released without force: one still waiting for the session then plays
      // for its length from when it starts instead of being dropped. An arpeggiated one is forced to stop its pattern.
      const forced = options.audioEngine.instruments.getTrackArpeggiator(trackId)?.enabled === true

      auditionReleaseTimers.schedule(pitch, Math.max(0, durSec * 1000), () => stopLiveNote(pitch, forced))
    } catch {}
  }

  const startLiveNote = (pitch: number, velocity = DEFAULT_NOTE_VELOCITY) => {
    try {
      if (midiSuspended) return

      if (activeLiveNotes.has(pitch)) return
      const sourceId = liveArpeggiator.noteOn(pitch, velocity)

      if (sourceId !== undefined) activeLiveNotes.set(pitch, { handle: sourceId, arpeggiator: liveArpeggiator })
    } catch {}
  }

  createEffect(
    () => options.projectId(),
    (projectId) => {
      const unsubscribe = subscribeMidiProjectProjection(projectId, () => {
        setProjectionRevision((revision) => revision + 1)
      })

      return unsubscribe
    },
  )

  createEffect(
    () => storedMidiKeyboardEnabled.read(midiKeyboardStorageScope()),
    (enabled) => {
      setMidiKeyboardEnabled(enabled)
    },
  )

  createEffect(
    () => ({ scope: midiKeyboardStorageScope(), enabled: midiKeyboardEnabled() }),
    ({ scope, enabled }) => {
      storedMidiKeyboardEnabled.write(scope, enabled)
    },
  )

  // The browser's paused session is prepared where a note is about to be played: MIDI input is on, or the effects
  // panel shows the selected MIDI track's instrument. Preparing is a no-op once a session exists.
  createEffect(
    () => {
      if (requiresNativeAudio || !options.portableLiveMidi) return undefined
      const panelTrack = options.effectsPanelOpen() ? trackIndex().trackById.get(options.selection.selectedFXTarget()) : undefined

      return (midiKeyboardEnabled() && midiKeyboardCanPlay()) || isPlayableMidiTrack(panelTrack)
        ? midiKeyboardTarget()?.id ?? panelTrack?.id
        : undefined
    },
    (trackId) => {
      if (trackId === undefined || usesNativeLiveMidi(options.nativeLiveMidi)) return
      // The session needs the audio context, which the first note would otherwise be the one to create.
      options.audioEngine.ensureAudio()
      options.portableLiveMidi?.prepare()
    },
  )

  const midiKeyboard = useMidiKeyboardInput({
    projectId: () => options.projectId(),
    enabled: midiKeyboardEnabled,
    canPlay: midiKeyboardCanPlay,
    onStartLiveNote: startLiveNote,
    onStopLiveNote: stopLiveNote,
  })

  const hardwareRouter = createLiveMidiRouter({
    acceptsChannel: (channel) => {
      if (midiSuspended) return false
      const track = resolveTargetTrack()

      if (!track) return false
      const clipId = midiEditorClipId()
      const clip = clipId ? trackIndex().clipEntryById.get(clipId)?.clip : undefined

      return !clip?.midi?.inputChannel || clip.midi.inputChannel === channel
    },
    startNote: (event) => {
      try {
        const trackId = resolveTargetTrackId()

        if (!trackId) return undefined
        const times = options.audioEngine.midiEventTimes(event.timeStamp)
        const sourceId = liveArpeggiator.noteOn(event.note, event.velocity, times?.scheduledContextTime)

        if (sourceId === undefined) return undefined
        hardwareNoteChannels.set(sourceId, { sourceId: event.sourceId, channel: event.channel })
        const backend = liveArpeggiator.backendHandle(sourceId)

        if (backend) liveExpression.noteStarted(event.sourceId, event.channel, backend)

        return { id: sourceId }
      } catch {
        return undefined
      }
    },
    releaseNote: (handle, timeStamp, force) => {
      const times = options.audioEngine.midiEventTimes(timeStamp)
      liveArpeggiator.noteOff(handle.id, force, times?.scheduledContextTime)
      const note = hardwareNoteChannels.get(handle.id)
      hardwareNoteChannels.delete(handle.id)

      if (note) liveExpression.noteReleased(note.sourceId, note.channel)
    },
    applyExpression: (event) => {
      liveExpression.receive(event, options.audioEngine.midiEventTimes(event.timeStamp)?.scheduledContextTime)
    },
  })

  // Mapped controllers act on the project, not on the selected track or clip, so they bypass the note router's channel and target filters.
  const mappingRouter = createProjectMidiMappingRouter({
    control: () => options.liveProcessorControl?.(),
    vst: () => options.nativeVstParameters?.(),
    moved: (move, details) => options.onMappedMove?.(move, details),
  })

  const projectMidiMappings = useProjectMidiMappings(options.projectId, () => options.cloudMidiMappings?.())

  createEffect(
    () => ({ projectId: options.projectId(), mappings: projectMidiMappings() }),
    ({ mappings }) => {
      mappingRouter.setMappings(mappings)

      return () => options.cancelMappedMoves?.()
    },
  )

  const removeNativeLiveMidiReset = options.nativeLiveMidi?.subscribeReset?.(() => {
    forceStopAllLiveNotes()
  })

  createTrackedEffect(() => {
    const targetKey = [
      options.projectId(),
      options.selection.selectedTrackId(),
      options.selection.selectedFXTarget(),
      midiEditorClipId(),
      resolveTargetTrackId(),
    ].join('\u0000')

    if (liveTargetKey !== undefined && liveTargetKey !== targetKey) {
      forceStopAllLiveNotes()
    }

    liveTargetKey = targetKey
    liveArpeggiator.configure()
  })

  onCleanup(options.audioEngine.subscribeArpeggiator((trackId) => {
    if (untrack(resolveTargetTrackId) !== trackId) return
    liveArpeggiator.configure()
  }))

  createEffect(
    () => options.bpm(),
    () => {
      liveArpeggiator.configure()
    },
  )

  onSettled(() => {
    const unsubscribe = midiAccess.subscribe(hardwareRouter.receive)

    const unsubscribeReset = midiAccess.subscribeSourceReset((event) => {
      hardwareRouter.resetSource(event.sourceId)
      mappingRouter.clearToggles()
    })

    const unsubscribeMappings = midiAccess.subscribe((event) => {
      if (!midiSuspended) mappingRouter.receive(event)
    })

    const onVisibilityChange = () => {
      if (document.hidden) {
        forceStopAllLiveNotes()
      }
    }

    const removeAudioLifecycle = lifecycleBridge
      ? createDesktopAudioLifecycleReconciler(lifecycleBridge, (lifecycle) => {
        if (lifecycle.state === "suspended") {
          midiSuspended = true
          nativeMidiReady = false
          forceStopAllLiveNotes()
        } else {
          midiSuspended = false
          nativeMidiReady = lifecycle.state === "ready"

          if (!nativeMidiReady) stopNativeLiveNotes()
        }
        })
      : undefined

    document.addEventListener('visibilitychange', onVisibilityChange)

    return () => {
      unsubscribe()
      unsubscribeMappings()
      unsubscribeReset()
      document.removeEventListener('visibilitychange', onVisibilityChange)
      removeAudioLifecycle?.()
      forceStopAllLiveNotes()
      mappingRouter.clearToggles()
    }
  })

  onCleanup(() => {
    removeNativeLiveMidiReset?.()
    forceStopAllLiveNotes()
    auditionReleaseTimers.clear()
  })

  return {
    midiEditorClipId,
    auditionNote,
    midiKeyboard: {
      enabled: midiKeyboardEnabled,
      canPlay: midiKeyboardCanPlay,
      targetLabel: midiKeyboardTargetLabel,
      octave: midiKeyboard.octave,
      toggle: () => setMidiKeyboardEnabled(value => !value),
      isActive: midiKeyboard.isActive,
    },
  }
}
