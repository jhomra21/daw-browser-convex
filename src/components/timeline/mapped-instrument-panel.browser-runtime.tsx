// Page side of the Sampler and Granular Map Mode E2E (driver: mapped-instrument-panel.browser.test.ts). The real Timeline and its
// Effects panel run over a local project; a Web MIDI input the page owns plays the controller. Each device's knob is picked in Map
// Mode, learned from a CC, moved live and saved once the controller settles, all through the product's own wiring.
import '~/index.css'
import { createEffect } from 'solid-js'
import { render } from '@solidjs/web'
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/solid-router'
import { QueryClient, QueryClientProvider } from '@tanstack/solid-query'
import { ColorModeProvider } from '@kobalte/core/color-mode'
import {
  createDefaultGranularParams,
  createDefaultSamplerParams,
  granularAutomationKey,
  instrumentAutomationKey,
  normalizeTrackInstrumentParams,
  type JsonValue,
  type SamplerZone,
} from '@daw-browser/shared'
import Timeline from '~/components/Timeline'
import { AppPreferencesProvider } from '~/context/app-preferences'
import { MidiAccessProvider, useMidiAccess } from '~/context/midi-access'
import { convexApi, convexClient } from '~/lib/convex'
import { setLocalEffect } from '~/lib/local-effects'
import { createLocalProject } from '~/lib/local-project-db'
import { defaultAppPreferences } from '~/lib/preferences/app-preferences'
import { createProjectControlClient } from '~/lib/project-control-client'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'
import { MAPPED_MOVE_SETTLE_MS } from '~/lib/midi/mapped-move-follower'

const scenarios: Record<string, boolean> = {}
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

// The fixture waits for the page to settle; the product code under test never polls.
const eventually = async (check: () => boolean | Promise<boolean>) => {
  for (let attempt = 0; attempt < 400; attempt++) {
    if (await check()) return true
    await sleep(10)
  }

  return false
}

const listeners = new Set<(event: { data: number[]; timeStamp: number }) => void>()

const input = {
  id: 'fixture-input',
  name: 'Fixture controller',
  manufacturer: null,
  state: 'connected',
  addEventListener: (_type: string, listener: (event: { data: number[]; timeStamp: number }) => void) => { listeners.add(listener) },
  removeEventListener: (_type: string, listener: (event: { data: number[]; timeStamp: number }) => void) => { listeners.delete(listener) },
  close: async () => ({}),
}

Object.defineProperty(navigator, 'requestMIDIAccess', {
  configurable: true,
  value: async () => ({ inputs: new Map([[input.id, input]]), addEventListener: () => undefined, removeEventListener: () => undefined }),
})

const send = (...data: number[]) => { for (const listener of listeners) listener({ data, timeStamp: performance.now() }) }

const zone: SamplerZone = {
  id: 'zone-1',
  sample: { assetKey: 'fixture', name: 'Fixture', url: 'blob:fixture/zone', sourceKind: 'upload', source: { durationSec: 2, sampleRate: 48_000, channelCount: 1 } },
  keyLow: 0, keyHigh: 127, velocityLow: 1, velocityHigh: 127, rootNote: 60, tuneCents: 0, gain: 1, pan: 0,
  roundRobinGroup: 0, roundRobinIndex: 0, playbackMode: 'one-shot', startSec: 0, endSec: 2, crossfadeSec: 0, chokeGroup: 0, envelopeMode: 'trigger',
}

// The panel persists its params as JSON, so the stored row holds no undefined-valued keys.
const stored = <Params,>(params: Params): JsonValue => JSON.parse(JSON.stringify(params))

const SAMPLER_INSTANCE = 'instrument:sampler-fixture'
const GRANULAR_INSTANCE = 'instrument:granular-fixture'

const main = async () => {
  const project = await createLocalProject(`Mapped instruments ${crypto.randomUUID()}`)
  const repository = createLocalTimelineRepository(project.id)
  const samplerTrack = await repository.createTrack({ name: 'Sampler track', kind: 'instrument' })
  const granularTrack = await repository.createTrack({ name: 'Granular track', kind: 'instrument' })
  await setLocalEffect(project.id, samplerTrack.id, 'instrument', { kind: 'sampler', instanceId: SAMPLER_INSTANCE, params: stored({ ...createDefaultSamplerParams(), zones: [zone] }) })
  await setLocalEffect(project.id, granularTrack.id, 'instrument', { kind: 'granular', instanceId: GRANULAR_INSTANCE, params: stored(createDefaultGranularParams()) })
  const control = createProjectControlClient({ projectId: project.id, userId: 'local', convexClient, convexApi })

  history.replaceState(null, '', `?timeline&projectId=${project.id}`)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(['session'], null)

  const SelectInput = () => {
    const midi = useMidiAccess()

    createEffect(() => undefined, () => { void midi.requestAccess().then(() => midi.setInputSelected(input.id, true)) })

    return null
  }

  const route = createRootRoute({
    errorComponent: (props) => <pre>{String(props.error)} {props.error.stack}</pre>,
    component: () => <QueryClientProvider client={client}>
      <ColorModeProvider>
        <AppPreferencesProvider initialPreferences={defaultAppPreferences}>
          <MidiAccessProvider>
            <SelectInput />
            <Timeline bootstrapIfEmpty={false} dashboardEnabled={false} dashboardView={() => null} setDashboardParam={() => {}} />
          </MidiAccessProvider>
        </AppPreferencesProvider>
      </ColorModeProvider>
    </QueryClientProvider>,
  })

  const router = createRouter({ routeTree: route, history: createMemoryHistory({ initialEntries: ['/'] }) })
  render(() => <RouterProvider router={router} />, document.body)

  const element = (selector: string) => document.querySelector<HTMLElement>(selector)
  const knob = (label: string) => element(`[role="slider"][aria-label="${label}"]`)
  const value = (label: string) => Number(knob(label)?.getAttribute('aria-valuenow'))

  const pointerDown = (target: HTMLElement | null) => target?.dispatchEvent(new PointerEvent('pointerdown', {
    bubbles: true, cancelable: true, button: 0, isPrimary: true, pointerId: 1, pointerType: 'mouse',
  }))

  const selectTrack = async (name: string) => {
    const row = [...document.querySelectorAll<HTMLElement>('[data-track-name]')].find((candidate) => candidate.textContent?.includes(name))
    row?.click()
  }

  const openEffects = async () => {
    await eventually(() => [...document.querySelectorAll('button')].some((button) => button.textContent?.trim() === 'Effects'))
    const tab = [...document.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Effects')
    tab?.click()
  }

  const mapModeActive = () => element('button[aria-label="MIDI Map Mode"]')?.getAttribute('aria-pressed') === 'true'
  const toggleMapMode = () => element('button[aria-label="MIDI Map Mode"]')?.click()
  const mappings = async () => (await control.snapshotV2()).midiMappings

  const savedInstrument = async (trackId: string) => {
    const row = (await control.snapshotV2()).processors.find((entry) => entry.processor.kind === 'instrument' && 'trackId' in entry.target && entry.target.trackId === trackId)

    return normalizeTrackInstrumentParams(row?.processor.params ?? null)
  }

  // Learns `label` from a CC, moves it live, and returns what the panel and the project hold afterwards.
  const story = async (
    device: string,
    trackId: string,
    label: string,
    parameterId: string,
    controller: number,
    max: number,
    read: (instrument: ReturnType<typeof normalizeTrackInstrumentParams>) => number | undefined,
  ) => {
    scenarios[`${device}-knob-is-in-the-panel`] = await eventually(() => knob(label) !== null)
    scenarios[`${device}-knob-is-assignable-in-map-mode`] = await eventually(() => knob(label)?.hasAttribute('data-midi-map-assignable') === true)
    const before = await mappings()

    pointerDown(knob(label))
    scenarios[`${device}-click-picks-the-knob`] = await eventually(() => knob(label)?.hasAttribute('data-midi-map-selected') === true)
    send(0xb0, controller, 64)
    const learned = await eventually(async () => (await mappings()).length === before.length + 1)
    const added = (await mappings()).find((mapping) => !before.some((known) => known.id === mapping.id))

    scenarios[`${device}-learn-stores-the-stable-instrument-parameter-id`] = learned && added !== undefined
      && 'trackId' in added.target && added.target.trackId === trackId && added.target.parameterId === parameterId

    if (mapModeActive()) toggleMapMode()
    await eventually(() => !mapModeActive())

    send(0xb0, controller, 127)
    scenarios[`${device}-the-knob-follows-the-controller`] = await eventually(() => Math.abs(value(label) - max) < 1e-6)

    scenarios[`${device}-the-settled-value-is-saved`] = await eventually(async () => read(await savedInstrument(trackId)) === max)
  }

  await eventually(() => element('[data-track-name]') !== null)
  await selectTrack('Sampler track')
  await openEffects()
  toggleMapMode()
  await eventually(mapModeActive)
  await story('sampler', samplerTrack.id, 'Amp Attack', instrumentAutomationKey(samplerTrack.id, SAMPLER_INSTANCE, 'amp.attack'), 20, 60, (instrument) => instrument?.kind === 'sampler' ? instrument.params.ampEnvelope.attackSec : undefined)

  await selectTrack('Granular track')
  toggleMapMode()
  await eventually(mapModeActive)
  await story('granular', granularTrack.id, 'Position', granularAutomationKey(granularTrack.id, GRANULAR_INSTANCE, 'position'), 21, 1, (instrument) => instrument?.kind === 'granular' ? instrument.params.position : undefined)

  Object.defineProperty(window, '__browserFixtureData', { value: { settleMs: MAPPED_MOVE_SETTLE_MS } })
  Object.defineProperty(window, '__browserFixtureResults', { value: scenarios })
}

main().catch((error) => { Object.assign(window, { __browserFixtureError: String(error instanceof Error ? error.stack : error) }) })
