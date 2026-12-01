// Page side of the live arpeggiator E2E (driver: live-arp-midi.browser.test.ts). The real useTimelineMidiOverlay and the real
// AudioEngine run over a native host that declines every note and a portable host that records what it is given.
import { flush } from 'solid-js'
import { render } from '@solidjs/web'
import { ColorModeProvider } from '@kobalte/core/color-mode'

import { AudioEngine } from '@daw-browser/audio-engine/audio-engine'
import { createDefaultArpeggiatorParams } from '@daw-browser/shared'
import { AppPreferencesProvider } from '~/context/app-preferences'
import { MidiAccessProvider } from '~/context/midi-access'
import { defaultAppPreferences } from '~/lib/preferences/app-preferences'
import type { RuntimeTrack } from '~/lib/timeline-runtime-types'
import type { PortableLiveNoteHandle } from '~/lib/portable-browser-playback-controller'
import { useTimelineMidiOverlay } from './useTimelineMidiOverlay'
import { useTimelineSelectionState } from './useTimelineSelectionState'

const trackId = 'arp'
const track: RuntimeTrack = { id: trackId, name: 'Arp', kind: 'instrument', volume: 1, clips: [] }

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

type PortableStart = { noteId: number; when: number | undefined; contextTime: number }

const mount = () => {
  const engine = new AudioEngine()
  engine.ensureAudio()
  engine.setTrackArpeggiator(trackId, { ...createDefaultArpeggiatorParams(), rate: '1/16' })
  const projectId = `project:${crypto.randomUUID()}`
  const starts: PortableStart[] = []
  const stops: Array<{ noteId: number; when: number | undefined }> = []
  const cancels: number[] = []
  let nextNoteId = 1
  const host = document.createElement('div')
  document.body.append(host)
  let overlay: ReturnType<typeof useTimelineMidiOverlay> | undefined

  const dispose = render(() => (
    <ColorModeProvider>
      <AppPreferencesProvider initialPreferences={defaultAppPreferences}>
        <MidiAccessProvider>
          {(() => {
            const selection = useTimelineSelectionState({ projectId: () => projectId, tracks: () => [track] })

            overlay = useTimelineMidiOverlay({
              audioEngine: engine, tracks: () => [track], projectId: () => projectId, bpm: () => 120, isPlaying: () => false,
              playheadSec: () => 0, selection, dockedMidiClipId: () => null, effectsPanelOpen: () => false,
              nativeLiveMidi: { isActive: () => true, isAvailable: () => true, start: () => undefined, stop: () => undefined, cancel: () => undefined, expression: () => undefined },
              portableLiveMidi: {
                prepare: () => undefined,
                start: (note): PortableLiveNoteHandle => {
                  const noteId = nextNoteId++
                  starts.push({ noteId, when: note.when, contextTime: engine.currentTime })

                  return { backend: 'portable', trackId: note.trackId, pitch: note.pitch, noteId }
                },
                stop: (handle, _force, when) => { stops.push({ noteId: handle.noteId, when }) },
                cancel: (handle) => { cancels.push(handle.noteId) },
                expression: () => undefined,
              },
            })

            return null
          })()}
        </MidiAccessProvider>
      </AppPreferencesProvider>
    </ColorModeProvider>
  ), host)

  flush()

  return { stops, cancels, overlay: overlay ?? (() => { throw new Error('The overlay did not mount.') })(), starts, unmount: () => { dispose(); host.remove() } }
}

const run = async () => {
  try {
    const results: Record<string, boolean> = {}
    // The page clock is well ahead of a context built later, as in the app.
    await sleep(1000)
    const fallback = mount()
    fallback.overlay.auditionNote(trackId, 60, 1, 0.4)
    await sleep(500)
    // The portable fallback takes an AudioContext time: an arp step is placed within a lead of the context's present.
    results['arp-fallback-steps-carry-audio-context-time'] = fallback.starts.length > 0
      && fallback.starts.every(({ when, contextTime }) => when !== undefined && when >= contextTime - 0.1 && when <= contextTime + 0.5)
    // The key goes up while steps are queued a lead ahead: they are cancelled, never released at their own frame, where a
    // one-shot pad would still play the whole sample.
    results['arp-key-up-cancels-queued-steps'] = fallback.cancels.length > 0
      && fallback.stops.every((stop) => fallback.starts.find((start) => start.noteId === stop.noteId)?.when !== stop.when)
    fallback.unmount()

    Object.defineProperty(window, '__browserFixtureData', { value: {} })
    Object.defineProperty(window, '__browserFixtureResults', { value: results })
  } catch (error) {
    Object.assign(window, { __browserFixtureError: String(error instanceof Error ? error.stack : error) })
  }
}

void run()
