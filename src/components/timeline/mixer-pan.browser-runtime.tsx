// Page side of the pan E2E (driver: mixer-pan.browser.test.ts). The real Timeline runs over a local project with one audio track.
// View > Mixer shows the pan knob in the track header; a person drags it, double-clicks it and presses Ctrl+Z.
//
// How pan could fail, and the scenario that catches each
// - the mixer section shows by default, or View > Mixer does not show it   -> mixer-hidden-by-default, view-mixer-shows-the-pan-knob
// - the choice is not stored for the next session                          -> view-mixer-is-stored-in-the-app-preferences
// - dragging writes the project on every tick                               -> drag-previews-without-saving
// - the release does not save the pan, or saves another value                -> release-saves-the-previewed-pan
// - one gesture makes more than one undo entry                              -> one-undo-restores-the-pan-before-the-drag
// - double-click does not return to centre                                   -> double-click-saves-centre
// - the lane picker does not offer Pan                                      -> lane-picker-offers-pan, pan-lane-is-selectable
import '~/index.css'
import { render } from '@solidjs/web'
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/solid-router'
import { QueryClient, QueryClientProvider } from '@tanstack/solid-query'
import { ColorModeProvider } from '@kobalte/core/color-mode'
import Timeline from '~/components/Timeline'
import { AppPreferencesProvider } from '~/context/app-preferences'
import { MidiAccessProvider } from '~/context/midi-access'
import { createLocalProject } from '~/lib/local-project-db'
import { APP_PREFERENCES_STORAGE_KEY, defaultAppPreferences } from '~/lib/preferences/app-preferences'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

// The fixture waits for the page to settle; the product code under test never polls.
const eventually = async (check: () => boolean | Promise<boolean>) => {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (await check()) return true
    await sleep(25)
  }

  return false
}

const results: Record<string, boolean> = {}
HTMLElement.prototype.setPointerCapture = () => undefined

const knob = () => document.querySelector<HTMLElement>('[role="slider"][aria-label="Track 1 pan"]')
const pointer = (target: EventTarget | null | undefined, type: string, clientY: number) => target?.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, isPrimary: true, pointerId: 1, pointerType: 'mouse', clientX: 50, clientY }))
const pressUndo = () => document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'z', code: 'KeyZ', ctrlKey: true }))
const storedMixer = () => JSON.parse(localStorage.getItem(APP_PREFERENCES_STORAGE_KEY) ?? '{}').timeline?.mixer

const activate = (item: HTMLElement | undefined) => {
  const init = { bubbles: true, cancelable: true, button: 0, pointerType: 'mouse' }

  item?.dispatchEvent(new PointerEvent('pointerdown', init))
  item?.dispatchEvent(new PointerEvent('pointerup', init))
  item?.click()
}

const main = async () => {
  const project = await createLocalProject(`Pan ${crypto.randomUUID()}`)
  const repository = createLocalTimelineRepository(project.id)
  const track = await repository.createTrack({ name: 'Pan track', kind: 'audio' })
  const storedPan = async () => (await repository.loadSnapshot()).tracks.find((row) => row.id === track.id)?.pan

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
  await eventually(() => document.querySelector('[data-track-name]') !== null)
  results['mixer-hidden-by-default'] = knob() === null

  const view = [...document.querySelectorAll<HTMLElement>('[role="menubar"] button, [role="menubar"] [role="menuitem"]')].find((candidate) => candidate.textContent === 'View')
  view?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, pointerType: 'mouse' }))
  await eventually(() => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].some((item) => item.textContent?.startsWith('Mixer')))
  activate([...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent?.startsWith('Mixer')))
  results['view-mixer-shows-the-pan-knob'] = await eventually(() => knob() !== null && knob()?.getAttribute('aria-valuetext') === 'C')
  results['view-mixer-is-stored-in-the-app-preferences'] = await eventually(() => storedMixer() === true)

  pointer(knob(), 'pointerdown', 300)
  for (const y of [290, 280, 270, 260]) pointer(window, 'pointermove', y)
  await sleep(700)
  results['drag-previews-without-saving'] = knob()?.getAttribute('aria-valuetext') !== 'C' && await storedPan() === 0
  pointer(window, 'pointerup', 260)
  results['release-saves-the-previewed-pan'] = await eventually(async () => (await storedPan() ?? 0) > 0.3)
  pressUndo()
  results['one-undo-restores-the-pan-before-the-drag'] = await eventually(async () => await storedPan() === 0)

  pointer(knob(), 'pointerdown', 300)
  pointer(window, 'pointermove', 250)
  pointer(window, 'pointerup', 250)
  await eventually(async () => (await storedPan() ?? 0) > 0)
  knob()?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
  results['double-click-saves-centre'] = await eventually(async () => await storedPan() === 0)

  document.querySelector<HTMLElement>('button[aria-label="Show automation for track 1"]')?.click()
  const picker = () => [...document.querySelectorAll<HTMLElement>('button[aria-haspopup="listbox"]')][0]
  await eventually(() => picker() !== undefined)
  picker()?.click()
  const pan = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((option) => option.textContent?.trim() === 'Pan')
  results['lane-picker-offers-pan'] = await eventually(() => pan() !== undefined)
  pan()?.click()
  results['pan-lane-is-selectable'] = await eventually(() => picker()?.textContent?.includes('Pan') === true)

  Object.defineProperty(window, '__browserFixtureResults', { value: results })
}

main().catch((error) => { Object.assign(window, { __browserFixtureError: String(error instanceof Error ? error.stack : error) }) })
