// Page side of the Delete-key routing E2E (driver: device-delete-key.browser.test.ts).
//
// The real Timeline mounts over a local project with three Reverb devices on a Synth track. A device is selected the way a
// user does, by pointer down on its title or on one of its knobs (a knob drag starts without the browser focusing anything),
// and Delete goes to the element that holds focus, as the browser would deliver it.
//
// How the key could fail, and the scenario that catches each
// - Delete after a knob click opens "Delete this track?"        -> knob-click-delete-removes-the-device, no-track-dialog-after-a-knob-click
// - Delete after a title click opens "Delete this track?"       -> title-click-delete-removes-the-device, no-track-dialog-after-a-title-click
// - Delete removes the track or the clips with the device       -> the track and its clip are still there
// - Delete in a text field or on a focused knob removes it      -> device-stays-when-typing, device-stays-on-a-focused-knob
// - Delete with a clip selected stops deleting the clip         -> clip-selected-delete-removes-the-clip
// - Delete with only a track selected stops asking              -> track-selected-delete-asks
// - Delete on a device focused from the keyboard asks or does nothing -> keyboard-focus-delete-removes-the-device, no-track-dialog-after-keyboard-focus
// - Delete on the arpeggiator, which cannot be deleted, asks to delete the track -> arp-device-is-shown, no-track-dialog-on-the-arpeggiator
import '~/index.css'
import { render } from '@solidjs/web'
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/solid-router'
import { QueryClient, QueryClientProvider } from '@tanstack/solid-query'
import { ColorModeProvider } from '@kobalte/core/color-mode'
import { createAudioEffectInstanceId, createDefaultArpeggiatorParams, createDefaultReverbParams, type MidiNote } from '@daw-browser/shared'
import Timeline from '~/components/Timeline'
import { AppPreferencesProvider } from '~/context/app-preferences'
import { MidiAccessProvider } from '~/context/midi-access'
import { setLocalEffect, setLocalEffectInstance } from '~/lib/local-effects'
import { createLocalProject } from '~/lib/local-project-db'
import { defaultAppPreferences } from '~/lib/preferences/app-preferences'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

// The fixture waits for the page to settle; the product code under test never polls.
const eventually = async (check: () => boolean) => {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (check()) return true
    await sleep(25)
  }

  return false
}

const notes: MidiNote[] = [{ id: 'c', beat: 0, length: 2, pitch: 60, velocity: 1 }]
const results: Record<string, boolean> = {}

const nameButton = (name: string) => [...document.querySelectorAll<HTMLElement>('[data-track-name]')].find((candidate) => candidate.textContent === name)
const devices = () => [...document.querySelectorAll<HTMLElement>('[data-effect-kind="reverb"]')]
const device = () => devices()[0]
const clip = () => document.querySelector<HTMLElement>('[data-timeline-clip="1"]')
const trackDialog = () => [...document.querySelectorAll('[role="dialog"]')].some((dialog) => dialog.textContent?.includes('Delete this track?'))

// A dispatched pointerdown has no live pointer to capture, which would throw inside the knob's drag start.
HTMLElement.prototype.setPointerCapture = () => undefined

const pointerDown = (target: Element | null | undefined) => target?.dispatchEvent(new PointerEvent('pointerdown', {
  bubbles: true, cancelable: true, composed: true, button: 0, isPrimary: true, pointerId: 1, pointerType: 'mouse',
}))

const pointerUp = (target: Element | null | undefined) => target?.dispatchEvent(new PointerEvent('pointerup', {
  bubbles: true, cancelable: true, composed: true, button: 0, isPrimary: true, pointerId: 1, pointerType: 'mouse',
}))

const press = (target: Element | null, init: KeyboardEventInit) => (target ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, composed: true, ...init }))
const pressOnFocus = (init: KeyboardEventInit) => press(document.activeElement, init)
const title = () => device()?.querySelector('[data-effect-shell-header] > div span')
const knobOf = () => device()?.querySelector<HTMLElement>('[role="slider"]')

const main = async () => {
  const project = await createLocalProject(`Device delete key ${crypto.randomUUID()}`)
  const repository = createLocalTimelineRepository(project.id)
  const keys = await repository.createTrack({ name: 'Keys', kind: 'instrument' })
  await repository.createClip({ trackId: keys.id, startSec: 0, duration: 1, name: 'Keys clip', midi: { wave: 'sine', notes } })

  for (let index = 0; index < 3; index++) await setLocalEffectInstance(project.id, keys.id, 'reverb', createDefaultReverbParams(), { instanceId: createAudioEffectInstanceId() })

  await setLocalEffect(project.id, keys.id, 'arp', createDefaultArpeggiatorParams())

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
  // A selected track that holds clips asks before it is deleted.
  nameButton('Keys')?.click()
  await sleep(200)
  press(document.body, { key: 'Delete', code: 'Delete' })
  results['track-selected-delete-asks'] = await eventually(trackDialog)
  ;[...document.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Cancel')?.click()
  await eventually(() => !trackDialog())

  nameButton('Keys')?.click()
  await eventually(() => [...document.querySelectorAll('button')].some((button) => button.textContent?.trim() === 'Effects'))
  ;[...document.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Effects')?.click()
  await eventually(() => device() !== null)

  await eventually(() => devices().length === 3)

  // Delete on a focused knob and in a text field belongs to that control.
  knobOf()?.focus()
  pressOnFocus({ key: 'Delete', code: 'Delete' })
  await sleep(200)
  results['device-stays-on-a-focused-knob'] = devices().length === 3 && !trackDialog()

  const field = document.createElement('input')
  document.body.append(field)
  pointerDown(title())
  field.focus()
  pressOnFocus({ key: 'Backspace', code: 'Backspace' })
  await sleep(200)
  field.remove()
  results['device-stays-when-typing'] = devices().length === 3 && !trackDialog()

  // Delete after selecting a device by its title removes that device, not the track.
  pointerDown(title())
  pressOnFocus({ key: 'Delete', code: 'Delete' })
  await sleep(300)
  results['no-track-dialog-after-a-title-click'] = !trackDialog()
  results['title-click-delete-removes-the-device'] = await eventually(() => devices().length === 2)
  results['title-click-delete-keeps-track-and-clip'] = nameButton('Keys') !== undefined && clip() !== null

  // A knob drag starts without focusing anything, so the key arrives from the page body.
  const knob = knobOf()
  pointerDown(knob)
  pointerUp(knob)
  // The knob gesture settles on the next task; a person releases the mouse well before pressing a key.
  await sleep(500)
  pressOnFocus({ key: 'Delete', code: 'Delete' })
  await sleep(300)
  results['no-track-dialog-after-a-knob-click'] = !trackDialog()
  results['knob-click-delete-removes-the-device'] = await eventually(() => devices().length === 1)

  // A selected clip is deleted by Delete, and the device stays.
  // Only the title bar selects a clip on press; the body places the insert marker at the pointer.
  const clipTitle = clip()?.querySelector<HTMLElement>('[data-clip-title-bar]')
  pointerDown(clipTitle)
  clipTitle?.click()
  await sleep(200)
  pressOnFocus({ key: 'Delete', code: 'Delete' })
  results['clip-selected-delete-removes-the-clip'] = await eventually(() => clip() === null) && devices().length === 1 && !trackDialog()
  press(document.body, { key: 'z', code: 'KeyZ', ctrlKey: true })
  await eventually(() => clip() !== null)

  // A device focused from the keyboard has no pointer selection; the focus alone names it.
  const last = device()
  last?.focus()
  pressOnFocus({ key: 'Delete', code: 'Delete' })
  await sleep(300)
  results['no-track-dialog-after-keyboard-focus'] = !trackDialog()
  results['keyboard-focus-delete-removes-the-device'] = await eventually(() => devices().length === 0)

  // The arpeggiator has no delete of its own; Delete there must not fall through to the track.
  const arp = [...document.querySelectorAll<HTMLElement>('span, div, h3')].find((element) => element.children.length === 0 && element.textContent?.trim() === 'Arpeggiator')
  results['arp-device-is-shown'] = arp !== undefined
  arp?.setAttribute('tabindex', '-1')
  arp?.focus()
  pressOnFocus({ key: 'Delete', code: 'Delete' })
  await sleep(300)
  results['no-track-dialog-on-the-arpeggiator'] = !trackDialog()

  Object.defineProperty(window, '__browserFixtureResults', { value: results })
}

main().catch((error) => { Object.assign(window, { __browserFixtureError: String(error instanceof Error ? error.stack : error) }) })
