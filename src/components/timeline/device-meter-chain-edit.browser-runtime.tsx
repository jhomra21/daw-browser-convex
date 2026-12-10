// Page side of the chain meters while the chain changes under a subscribed panel E2E (driver: device-meter-chain-edit.browser.test.ts).
//
// The real Timeline mounts over a local project with a Synth track whose chain is a Compressor, a Gate and a Limiter, with the Effects
// panel open and Play running the production portable engine. While it plays, a Tremolo is added, the Gate is removed, a closed Gate
// is added and then moved up; then the Tremolo is turned off and on, and a Gate is added first while stopped. After each change the page reads the fill of every thin meter, so a meter that never moves, or one that
// stays with the wrong device, shows as its own failing result.
import '~/index.css'
import { render } from '@solidjs/web'
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/solid-router'
import { QueryClient, QueryClientProvider } from '@tanstack/solid-query'
import { ColorModeProvider } from '@kobalte/core/color-mode'
import { createAudioEffectInstanceId, createDefaultCompressorParams, createDefaultGateParams, createDefaultLimiterParams, createDefaultSynthParams, createDefaultTremoloParams } from '@daw-browser/shared'
import Timeline from '~/components/Timeline'
import { AppPreferencesProvider } from '~/context/app-preferences'
import { MidiAccessProvider } from '~/context/midi-access'
import { deleteLocalEffectInstance, listLocalEffects, reorderLocalMixedEffects, setLocalEffectInstance } from '~/lib/local-effects'
import { createLocalProject } from '~/lib/local-project-db'
import { saveLocalProjectState } from '~/lib/local-project-state'
import { defaultAppPreferences } from '~/lib/preferences/app-preferences'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const loopSec = 2
const observeMs = 2_500
const settleMs = 1_000
const silent = 0.02

// The fixture waits for the page to settle; the product code under test never polls.
const eventually = async (check: () => boolean | Promise<boolean>) => {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (await check()) return true
    await sleep(25)
  }

  return false
}

const nameButton = (name: string) => [...document.querySelectorAll<HTMLElement>('[data-track-name]')].find((candidate) => candidate.textContent === name)
const button = (label: string) => [...document.querySelectorAll('button')].find((candidate) => candidate.textContent?.trim() === label)
const meterFills = () => [...document.querySelectorAll<HTMLElement>('[data-device-meter] [data-meter-fill]')]
const scaleOf = (fill: HTMLElement) => Number(/scaleY\(([^)]+)\)/.exec(fill.style.transform)?.[1] ?? 0)

// What a user does to add a device: finds it in the Effects tab of the browser and clicks it.
const addFromBrowser = async (name: string) => {
  const tabs = [...document.querySelectorAll('button')].filter((candidate) => candidate.textContent?.trim() === 'Effects')
  const search = document.querySelector<HTMLInputElement>('input[type="search"]')
  tabs.at(-1)?.click()

  if (!search) return false
  search.value = name
  search.dispatchEvent(new Event('input', { bubbles: true }))
  await eventually(() => button(name) !== undefined)
  button(name)?.click()

  return true
}

// The highest fill each thin meter reaches over the window, in chain order (the left and right fills of a meter side by side).
const observe = (windowMs: number) => new Promise<number[]>((resolve) => {
  const peaks: number[] = []
  const started = performance.now()

  const sample = () => {
    for (const [index, fill] of meterFills().entries()) peaks[index] = Math.max(peaks[index] ?? 0, scaleOf(fill))

    if (performance.now() - started < windowMs) requestAnimationFrame(sample)
    else resolve(Array.from({ length: peaks.length / 2 }, (_, meter) => Math.max(peaks[meter * 2] ?? 0, peaks[meter * 2 + 1] ?? 0)))
  }

  requestAnimationFrame(sample)
})

const main = async () => {
  const audioContext = new AudioContext({ latencyHint: 'interactive' })
  await audioContext.resume()
  Object.defineProperty(window, 'AudioContext', { configurable: true, writable: true, value: function sharedAudioContext() { return audioContext } })

  const project = await createLocalProject(`Meter edit ${crypto.randomUUID()}`)
  const repository = createLocalTimelineRepository(project.id)
  const keys = await repository.createTrack({ name: 'Keys', kind: 'instrument' })
  await repository.createClip({ trackId: keys.id, startSec: 0, duration: loopSec, name: 'Keys clip', midi: { wave: 'sine', notes: [{ id: 'a', beat: 0, length: 1, pitch: 60, velocity: 0.8 }, { id: 'b', beat: 2, length: 1, pitch: 64, velocity: 0.8 }] } })
  const ids = { compressor: createAudioEffectInstanceId(), gate: createAudioEffectInstanceId(), limiter: createAudioEffectInstanceId(), tremolo: '', closedGate: createAudioEffectInstanceId() }
  const closedGate = { version: 1, state: { ...createDefaultGateParams(), thresholdDb: 0 } }
  await setLocalEffectInstance(project.id, keys.id, 'instrument', { kind: 'synth', instanceId: createAudioEffectInstanceId(), params: createDefaultSynthParams() }, { instanceId: createAudioEffectInstanceId() })
  await setLocalEffectInstance(project.id, keys.id, 'compressor', { ...createDefaultCompressorParams(), thresholdDb: -30, ratio: 4 }, { instanceId: ids.compressor })
  await setLocalEffectInstance(project.id, keys.id, 'gate', { version: 1, state: createDefaultGateParams() }, { instanceId: ids.gate })
  await setLocalEffectInstance(project.id, keys.id, 'limiter', { version: 1, state: createDefaultLimiterParams() }, { instanceId: ids.limiter })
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
  await eventually(() => meterFills().length === 8)
  document.querySelector<HTMLElement>('button[aria-label="Play"]')?.click()

  const results: Record<string, boolean> = {}
  const allRead = (name: string, peaks: number[], meters: number) => { results[`${name}: ${meters} meters, each reads a level (peaks ${peaks.map((peak) => peak.toFixed(2)).join(' ')})`] = peaks.length === meters && peaks.every((peak) => peak > silent) }
  const meterCount = (meters: number) => eventually(() => meterFills().length === meters * 2)

  allRead('playing', await observe(observeMs), 4)

  results['the Tremolo is found in the browser'] = await addFromBrowser('Tremolo')
  await meterCount(5)
  await eventually(async () => (ids.tremolo = (await listLocalEffects(project.id)).find((row) => row.effect === 'tremolo')?.instanceId ?? '') !== '')
  allRead('a Tremolo added from the browser', await observe(observeMs), 5)

  await deleteLocalEffectInstance(project.id, keys.id, 'gate', ids.gate)
  await meterCount(4)
  allRead('the Gate removed', await observe(observeMs), 4)

  await setLocalEffectInstance(project.id, keys.id, 'gate', closedGate, { instanceId: ids.closedGate, index: 4 })
  await meterCount(5)
  await sleep(settleMs)
  const beforeMove = await observe(observeMs)
  results[`a closed Gate last: only the meter after it is silent (peaks ${beforeMove.map((peak) => peak.toFixed(2)).join(' ')})`] = beforeMove.length === 5 && beforeMove.every((peak, meter) => (peak > silent) === (meter < 4))

  await reorderLocalMixedEffects(project.id, keys.id, [ids.compressor, ids.closedGate, ids.limiter, ids.tremolo].map((instanceId) => ({ kind: 'builtin', instanceId })))
  await sleep(settleMs)
  const afterMove = await observe(observeMs)
  results[`the closed Gate moved up: the meters after it follow it into silence (peaks ${afterMove.map((peak) => peak.toFixed(2)).join(' ')})`] = afterMove.length === 5 && afterMove.every((peak, meter) => (peak > silent) === (meter < 2))

  await deleteLocalEffectInstance(project.id, keys.id, 'gate', ids.closedGate)
  await meterCount(4)
  await setLocalEffectInstance(project.id, keys.id, 'tremolo', { version: 1, state: { ...createDefaultTremoloParams(), enabled: false } }, { instanceId: ids.tremolo })
  allRead('the Tremolo turned off', await observe(observeMs), 4)
  await setLocalEffectInstance(project.id, keys.id, 'tremolo', { version: 1, state: createDefaultTremoloParams() }, { instanceId: ids.tremolo })
  allRead('the Tremolo turned on again', await observe(observeMs), 4)

  document.querySelector<HTMLElement>('button[aria-label="Pause"]')?.click()
  await setLocalEffectInstance(project.id, keys.id, 'gate', { version: 1, state: createDefaultGateParams() }, { instanceId: ids.gate, index: 5 })
  await reorderLocalMixedEffects(project.id, keys.id, [ids.gate, ids.compressor, ids.limiter, ids.tremolo].map((instanceId) => ({ kind: 'builtin', instanceId })))
  await meterCount(5)
  document.querySelector<HTMLElement>('button[aria-label="Play"]')?.click()
  allRead('a Gate added first while stopped, then Play', await observe(observeMs), 5)

  Object.defineProperty(window, '__browserFixtureResults', { value: results })
}

main().catch((error) => { Object.assign(window, { __browserFixtureError: String(error instanceof Error ? error.stack : error) }) })
