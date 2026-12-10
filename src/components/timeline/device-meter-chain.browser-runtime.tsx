// Page side of the chain meters of a five-device chain E2E (driver: device-meter-chain.browser.test.ts).
//
// The real Timeline mounts over a local project with a Synth track whose chain is a Compressor, a Gate, a Limiter and a Tremolo, and
// its clip loops. The Effects panel is open and Play runs the production portable engine. Every frame, the page reads the fill of each
// thin meter of the chain, so a meter that never moves (the one after the last device) shows as its own failing result.
import '~/index.css'
import { render } from '@solidjs/web'
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/solid-router'
import { QueryClient, QueryClientProvider } from '@tanstack/solid-query'
import { ColorModeProvider } from '@kobalte/core/color-mode'
import { createAudioEffectInstanceId, createDefaultCompressorParams, createDefaultGateParams, createDefaultLimiterParams, createDefaultSynthParams, createDefaultTremoloParams } from '@daw-browser/shared'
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

const main = async () => {
  const audioContext = new AudioContext({ latencyHint: 'interactive' })
  await audioContext.resume()
  Object.defineProperty(window, 'AudioContext', { configurable: true, writable: true, value: function sharedAudioContext() { return audioContext } })

  const project = await createLocalProject(`Meter loop ${crypto.randomUUID()}`)
  const repository = createLocalTimelineRepository(project.id)
  const keys = await repository.createTrack({ name: 'Keys', kind: 'instrument' })
  await repository.createClip({ trackId: keys.id, startSec: 0, duration: loopSec, name: 'Keys clip', midi: { wave: 'sine', notes: [{ id: 'a', beat: 0, length: 1, pitch: 60, velocity: 0.8 }, { id: 'b', beat: 2, length: 1, pitch: 64, velocity: 0.8 }] } })
  await setLocalEffectInstance(project.id, keys.id, 'instrument', { kind: 'synth', instanceId: createAudioEffectInstanceId(), params: createDefaultSynthParams() }, { instanceId: createAudioEffectInstanceId() })
  await setLocalEffectInstance(project.id, keys.id, 'compressor', { ...createDefaultCompressorParams(), thresholdDb: -30, ratio: 4 }, { instanceId: createAudioEffectInstanceId() })
  await setLocalEffectInstance(project.id, keys.id, 'tremolo', { version: 1, state: createDefaultTremoloParams() }, { instanceId: createAudioEffectInstanceId(), index: 1 })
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

  // The highest fill each thin meter reached, in chain order: the one before the first device, then one after each device.
  const peaks: number[] = []

  const sample = () => {
    for (const [index, fill] of meterFills().entries()) peaks[index] = Math.max(peaks[index] ?? 0, scaleOf(fill))

    if (performance.now() - started < observeMs) requestAnimationFrame(sample)
  }

  const started = performance.now()
  requestAnimationFrame(sample)
  await sleep(observeMs + 200)
  document.querySelector<HTMLElement>('button[aria-label="Pause"]')?.click()

  // Each meter has a left and a right fill; the report names the meters by their position.
  const meterPeaks = Array.from({ length: peaks.length / 2 }, (_, meter) => Math.max(peaks[meter * 2] ?? 0, peaks[meter * 2 + 1] ?? 0))

  Object.defineProperty(window, '__browserFixtureResults', {
    value: {
      'the chain has five thin meters': meterPeaks.length === 5,
      ...Object.fromEntries(meterPeaks.map((peak, meter) => [`meter ${meter + 1} reads a level (peak ${peak.toFixed(2)})`, peak > 0])),
    },
  })
}

main().catch((error) => { Object.assign(window, { __browserFixtureError: String(error instanceof Error ? error.stack : error) }) })
