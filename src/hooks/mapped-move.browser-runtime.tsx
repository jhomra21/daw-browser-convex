// Page side of the mapped-move E2E (driver: mapped-move.browser.test.ts). The real useTimelineMidiOverlay and MidiAccessProvider run
// over a Web MIDI input the page owns, with no playback session: a mapped parameter must follow and save without one.
import { flush } from 'solid-js'
import { render } from '@solidjs/web'
import { ColorModeProvider } from '@kobalte/core/color-mode'

import { AudioEngine } from '@daw-browser/audio-engine/audio-engine'
import { automationTargetKey, type ProjectMidiMapping } from '@daw-browser/shared'
import { AppPreferencesProvider } from '~/context/app-preferences'
import { MidiAccessProvider, useMidiAccess } from '~/context/midi-access'
import { defaultAppPreferences } from '~/lib/preferences/app-preferences'
import { createMappedMoveFollower, MAPPED_MOVE_SETTLE_MS } from '~/lib/midi/mapped-move-follower'
import type { RuntimeTrack } from '~/lib/timeline-runtime-types'
import { useTimelineMidiOverlay } from './useTimelineMidiOverlay'
import { useTimelineSelectionState } from './useTimelineSelectionState'

const track: RuntimeTrack = { id: 'lead', name: 'Lead', kind: 'instrument', volume: 0.8, clips: [] }
const volumeKey = automationTargetKey({ kind: 'track', trackId: track.id }, 'volume')

const mappings: ProjectMidiMapping[] = [
  { id: 'fader', source: { kind: 'cc', controller: 7 }, target: { trackId: track.id, parameterId: 'volume' }, outputMin: 0, outputMax: 1 },
  { id: 'mute-ish', source: { kind: 'note', pitch: 36 }, target: { trackId: track.id, parameterId: 'volume' }, outputMin: 0.2, outputMax: 0.9 },
]

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

type FixtureMessage = { data: number[]; timeStamp: number }

const listeners = new Set<(event: FixtureMessage) => void>()

const input = {
  id: 'in',
  name: 'Fixture',
  manufacturer: 'Fixture',
  state: 'connected' as const,
  addEventListener: (_type: 'midimessage', listener: (event: FixtureMessage) => void) => listeners.add(listener),
  removeEventListener: (_type: 'midimessage', listener: (event: FixtureMessage) => void) => listeners.delete(listener),
  close: async () => ({}),
}

Object.defineProperty(navigator, 'requestMIDIAccess', { configurable: true, value: async () => ({
  inputs: new Map([['in', input]]), addEventListener: () => undefined, removeEventListener: () => undefined,
}) })

const send = (...data: number[]) => { for (const listener of listeners) listener({ data, timeStamp: performance.now() }) }

const run = async () => {
  const results: Record<string, boolean> = {}
  const shown: Array<number | undefined> = []
  const saved: number[] = []
  const overridden: string[] = []
  let cancelled = 0
  const engine = new AudioEngine()
  const host = document.createElement('div')
  document.body.append(host)
  let midi: ReturnType<typeof useMidiAccess> | undefined

  const follower = createMappedMoveFollower({
    settleMs: MAPPED_MOVE_SETTLE_MS,
    scheduler: { schedule: (callback, delayMs) => window.setTimeout(callback, delayMs), clear: (timer) => window.clearTimeout(timer) },
    show: (values) => shown.push(values.get(volumeKey)),
    save: ({ value }) => { saved.push(value) },
    failed: (cause) => { throw cause },
  })

  try {
    const dispose = render(() => (
      <ColorModeProvider>
        <AppPreferencesProvider initialPreferences={defaultAppPreferences}>
          <MidiAccessProvider>
            {(() => {
              midi = useMidiAccess()
              const selection = useTimelineSelectionState({ projectId: () => 'cloud-project', tracks: () => [track] })

              useTimelineMidiOverlay({
                audioEngine: engine, tracks: () => [track], projectId: () => 'cloud-project', bpm: () => 120, isPlaying: () => false,
                playheadSec: () => 0, selection, dockedMidiClipId: () => null, effectsPanelOpen: () => false,
                cloudMidiMappings: () => mappings,
                onMappedMove: (move, details) => {
                  overridden.push(move.targetKey)
                  follower.move(move, details)
                },
                cancelMappedMoves: () => { cancelled++; follower.cancel() },
              })

              return null
            })()}
          </MidiAccessProvider>
        </AppPreferencesProvider>
      </ColorModeProvider>
    ), host)

    flush()
    await midi?.requestAccess()
    midi?.setInputSelected('in', true)
    await sleep(50)

    // A sweep of the fader: every event shows, and each takes the lane's override. Nothing is saved while it moves.
    for (const value of [32, 64, 127]) send(0xB0, 7, value)
    await sleep(MAPPED_MOVE_SETTLE_MS / 2)
    results['each-cc-event-follows-and-overrides'] = shown.length === 3 && overridden.length === 3 && overridden.every((key) => key === volumeKey)
    results['nothing-saves-while-the-controller-moves'] = saved.length === 0

    // The controller stops: the final value is saved once, and the display hands back to the project's value.
    await sleep(MAPPED_MOVE_SETTLE_MS * 2)
    results['final-value-saves-once-after-it-settles'] = saved.length === 1 && saved[0] === 1 && shown.at(-1) === undefined

    // A note is one discrete move: it saves as it arrives.
    send(0x90, 36, 100)
    results['note-toggle-saves-at-once'] = saved.length === 2 && saved[1] === 0.9

    // A move cut short by the mappings changing saves nothing.
    send(0xB0, 7, 10)
    dispose()
    await sleep(MAPPED_MOVE_SETTLE_MS * 2)
    results['unmount-cancels-a-pending-save'] = saved.length === 2 && cancelled > 0

    Object.defineProperty(window, '__browserFixtureData', { value: { shown, saved, overridden } })
    Object.defineProperty(window, '__browserFixtureResults', { value: results })
  } catch (error) {
    Object.assign(window, { __browserFixtureError: String(error instanceof Error ? error.stack : error) })
  } finally {
    host.remove()
  }
}

void run()
