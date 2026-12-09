// Page side of the device meters across a loop wrap E2E (driver: device-meter-loop.browser.test.ts).
//
// The real Timeline mounts over a local project with a Synth track whose chain is a Compressor, a Gate and a Limiter, and a transport
// loop over its clip. The Effects panel is open and Play runs the production portable engine. Every frame, the page reads the fill of
// each chain meter, and the playhead tells where the loop wrapped.
//
// How a wrap could blank the meters, and the scenario that catches it
// - the panel's subscription is dropped and made again at the wrap -> the meters are all 0 for a frame after they had a level
import '~/index.css'
import { render } from '@solidjs/web'
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/solid-router'
import { QueryClient, QueryClientProvider } from '@tanstack/solid-query'
import { ColorModeProvider } from '@kobalte/core/color-mode'
import { createAudioEffectInstanceId, createDefaultCompressorParams, createDefaultGateParams, createDefaultLimiterParams, createDefaultSynthParams } from '@daw-browser/shared'
import Timeline from '~/components/Timeline'
import { AppPreferencesProvider } from '~/context/app-preferences'
import { MidiAccessProvider } from '~/context/midi-access'
import { setLocalEffectInstance } from '~/lib/local-effects'
import { createLocalProject } from '~/lib/local-project-db'
import { saveLocalProjectState } from '~/lib/local-project-state'
import { defaultAppPreferences } from '~/lib/preferences/app-preferences'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const loopSec = 2
const observeMs = 7_000

// The fixture waits for the page to settle; the product code under test never polls.
const eventually = async (check: () => boolean) => {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (check()) return true
    await sleep(25)
  }

  return false
}

const nameButton = (name: string) => [...document.querySelectorAll<HTMLElement>('[data-track-name]')].find((candidate) => candidate.textContent === name)
const button = (label: string) => [...document.querySelectorAll('button')].find((candidate) => candidate.textContent?.trim() === label)
const meterFills = () => [...document.querySelectorAll<HTMLElement>('[data-device-meter] [data-meter-fill]')]
const scaleOf = (fill: HTMLElement) => Number(/scaleY\(([^)]+)\)/.exec(fill.style.transform)?.[1] ?? 0)
const playhead = () => Number(document.querySelector('[aria-label="Playhead position"]')?.getAttribute('aria-valuenow') ?? 0)

const main = async () => {
  const audioContext = new AudioContext({ latencyHint: 'interactive' })
  await audioContext.resume()
  Object.defineProperty(window, 'AudioContext', { configurable: true, writable: true, value: function sharedAudioContext() { return audioContext } })

  const project = await createLocalProject(`Meter loop ${crypto.randomUUID()}`)
  const repository = createLocalTimelineRepository(project.id)
  const keys = await repository.createTrack({ name: 'Keys', kind: 'instrument' })
  await repository.createClip({ trackId: keys.id, startSec: 0, duration: loopSec, name: 'Keys clip', midi: { wave: 'sine', notes: [{ id: 'held', beat: 0, length: 4, pitch: 60, velocity: 1 }] } })
  await setLocalEffectInstance(project.id, keys.id, 'instrument', { kind: 'synth', instanceId: createAudioEffectInstanceId(), params: createDefaultSynthParams() }, { instanceId: createAudioEffectInstanceId() })
  await setLocalEffectInstance(project.id, keys.id, 'compressor', { ...createDefaultCompressorParams(), thresholdDb: -30, ratio: 4 }, { instanceId: createAudioEffectInstanceId() })
  await setLocalEffectInstance(project.id, keys.id, 'gate', { version: 1, state: createDefaultGateParams() }, { instanceId: createAudioEffectInstanceId() })
  await setLocalEffectInstance(project.id, keys.id, 'limiter', { version: 1, state: createDefaultLimiterParams() }, { instanceId: createAudioEffectInstanceId() })
  await saveLocalProjectState(project.id, 'bpm', 120)
  await saveLocalProjectState(project.id, 'loop', { enabled: true, startSec: 0, endSec: loopSec })

  history.replaceState(null, '', `?timeline&projectId=${project.id}`)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(['session'], null)

  const route = createRootRoute({
    component: () => <QueryClientProvider client={client}>
      <ColorModeProvider>
        <AppPreferencesProvider initialPreferences={defaultAppPreferences}>
          <MidiAccessProvider>
            <Timeline bootstrapIfEmpty={false} dashboardEnabled={false} dashboardView={() => null} setDashboardParam={() => {}} />
          </MidiAccessProvider>
        </AppPreferencesProvider>
      </ColorModeProvider>
    </QueryClientProvider>,
  })

  render(() => <RouterProvider router={createRouter({ routeTree: route, history: createMemoryHistory({ initialEntries: ['/'] }) })} />, document.body)
  await eventually(() => nameButton('Keys') !== undefined)
  nameButton('Keys')?.click()
  await eventually(() => button('Effects') !== undefined)
  button('Effects')?.click()
  await eventually(() => meterFills().length > 0)
  document.querySelector<HTMLElement>('button[aria-label="Play"]')?.click()

  // One entry per animation frame: whether any meter reads, and the playhead.
  const frames: { reading: boolean; playhead: number }[] = []

  const sample = () => {
    const reading = meterFills().some((fill) => scaleOf(fill) > 0)
    frames.push({ reading, playhead: playhead() })

    if (performance.now() - started < observeMs) requestAnimationFrame(sample)
  }

  const started = performance.now()
  requestAnimationFrame(sample)
  await sleep(observeMs + 200)
  document.querySelector<HTMLElement>('button[aria-label="Pause"]')?.click()

  const wraps = frames.filter((frame, index) => index > 0 && frame.playhead < (frames[index - 1]?.playhead ?? 0) - 0.5).length
  const firstReading = frames.findIndex((frame) => frame.reading)
  const blankFrames = firstReading < 0 ? 0 : frames.slice(firstReading).filter((frame) => !frame.reading).length

  Object.defineProperty(window, '__browserFixtureResults', {
    value: {
      'the meters show a level while the clip plays': firstReading >= 0,
      'the loop wraps at least twice with the meters on screen': wraps >= 2,
      'a wrap leaves no frame with every meter at 0': blankFrames === 0,
    },
  })
}

main().catch((error) => { Object.assign(window, { __browserFixtureError: String(error instanceof Error ? error.stack : error) }) })
