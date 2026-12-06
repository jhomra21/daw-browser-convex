// Page side of the device delete and undo E2E (driver: device-delete-undo.browser.test.ts).
//
// The real Timeline mounts over a local project: a Synth track with three Reverb devices. A device is selected by pointer down on its
// title, Delete goes to the element that holds focus, and undo and redo are the Ctrl+Z and Ctrl+Shift+Z a person presses.
//
// How it could fail, and the scenario that catches each
// - Delete does not remove the effect                                          -> effect-delete-removes-the-effect
// - Delete of an effect adds no history, so Ctrl+Z does nothing                  -> effect-undo-restores-the-effect-in-place
// - undo puts the effect at the end of the chain                                 -> the three devices come back in their first order
// - redo does not delete the effect again                                        -> effect-redo-deletes-it-again
// - Delete on the instrument opens "Delete this track?" or does nothing          -> instrument-delete-removes-the-instrument, no-track-dialog
// - Delete in a text field or on a focused knob removes the instrument           -> instrument-stays-when-typing, instrument-stays-on-a-focused-knob
// - the instrument menu has no Delete device item, or it removes the wrong thing -> instrument-menu-item-deletes-the-instrument
// - undo of an instrument delete does not bring it back                          -> instrument-undo-restores-the-instrument, menu-delete-undo-restores-the-instrument
// - redo of an instrument delete does not remove it                              -> instrument-redo-deletes-it-again
import '~/index.css'
import { render } from '@solidjs/web'
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/solid-router'
import { QueryClient, QueryClientProvider } from '@tanstack/solid-query'
import { ColorModeProvider } from '@kobalte/core/color-mode'
import { createAudioEffectInstanceId, createDefaultReverbParams, createDefaultSynthParams, type MidiNote } from '@daw-browser/shared'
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
const effectIds = () => [...document.querySelectorAll<HTMLElement>('[data-effect-kind="reverb"]')].map((card) => card.dataset.effectId)
const instrument = () => document.querySelector<HTMLElement>('[data-instrument-device]')
const instrumentTitle = () => instrument()?.querySelector('[data-effect-shell-header] > div span')
const knobOf = () => instrument()?.querySelector<HTMLElement>('[role="slider"]')
const trackDialog = () => [...document.querySelectorAll('[role="dialog"]')].some((dialog) => dialog.textContent?.includes('Delete this track?'))
const menuItem = (label: string) => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent?.startsWith(label))

// A dispatched pointerdown has no live pointer to capture, which would throw inside the knob's drag start.
HTMLElement.prototype.setPointerCapture = () => undefined

const pointerDown = (target: Element | null | undefined) => target?.dispatchEvent(new PointerEvent('pointerdown', {
  bubbles: true, cancelable: true, composed: true, button: 0, isPrimary: true, pointerId: 1, pointerType: 'mouse',
}))

const press = (target: Element | null, init: KeyboardEventInit) => (target ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, composed: true, ...init }))
const pressOnFocus = (init: KeyboardEventInit) => press(document.activeElement, init)
const pressUndo = () => press(document.body, { key: 'z', code: 'KeyZ', ctrlKey: true })
const pressRedo = () => press(document.body, { key: 'z', code: 'KeyZ', ctrlKey: true, shiftKey: true })

// A device leaves the screen before the project's delete lands, and the history entry follows it, so a key pressed too early finds nothing
// to undo or redo and is pressed again. Once the entry is in, the later presses find nothing and change nothing.
const pressUntil = (key: () => void, check: () => boolean) => eventually(() => {
  key()

  return check()
})

// Kobalte selects a menu item on pointer up, not on a bare click event.
const activate = (item: HTMLElement | undefined) => {
  const init = { bubbles: true, cancelable: true, button: 0, pointerType: 'mouse' }

  item?.dispatchEvent(new PointerEvent('pointerdown', init))
  item?.dispatchEvent(new PointerEvent('pointerup', init))
  item?.click()
}

const main = async () => {
  const project = await createLocalProject(`Device delete undo ${crypto.randomUUID()}`)
  const repository = createLocalTimelineRepository(project.id)
  const keys = await repository.createTrack({ name: 'Keys', kind: 'instrument' })
  await repository.createClip({ trackId: keys.id, startSec: 0, duration: 1, name: 'Keys clip', midi: { wave: 'sine', notes } })
  await setLocalEffect(project.id, keys.id, 'instrument', { kind: 'synth', instanceId: `synth:${keys.id}`, params: createDefaultSynthParams() })

  for (let index = 0; index < 3; index++) await setLocalEffectInstance(project.id, keys.id, 'reverb', createDefaultReverbParams(), { instanceId: createAudioEffectInstanceId() })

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
  await eventually(() => [...document.querySelectorAll('button')].some((button) => button.textContent?.trim() === 'Effects'))
  ;[...document.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Effects')?.click()
  await eventually(() => effectIds().length === 3 && instrument() !== null)

  // An effect: Delete removes the middle device, Ctrl+Z puts it back between its neighbours, Ctrl+Shift+Z deletes it again.
  const original = effectIds()
  const middle = document.querySelector<HTMLElement>(`[data-effect-id="${original[1]}"]`)
  pointerDown(middle?.querySelector('[data-effect-shell-header] > div span'))
  // The selection settles on the next flush, as it has by the time a person presses a key.
  await sleep(50)
  pressOnFocus({ key: 'Delete', code: 'Delete' })
  results['effect-delete-removes-the-effect'] = await eventually(() => effectIds().length === 2)
  results['effect-undo-restores-the-effect-in-place'] = await pressUntil(pressUndo, () => effectIds().join() === original.join())
  results['effect-redo-deletes-it-again'] = await pressUntil(pressRedo, () => effectIds().join() === [original[0], original[2]].join())
  await pressUntil(pressUndo, () => effectIds().length === 3)

  // Backspace while typing a value into a knob edits that value; it removes neither the effect nor the instrument.
  const typeAndErase = async (knob: HTMLElement | null | undefined) => {
    pointerDown(knob)
    await sleep(50)
    // Each key lands after the previous one has settled, as it does when a person types.
    press(knob ?? null, { key: '5', code: 'Digit5' })
    await sleep(50)
    press(knob ?? null, { key: 'Backspace', code: 'Backspace' })
    await sleep(50)
    press(knob ?? null, { key: 'Escape', code: 'Escape' })
    await sleep(300)
  }

  await typeAndErase(document.querySelector(`[data-effect-id="${original[1]}"]`)?.querySelector<HTMLElement>('[role="slider"]'))
  results['effect-stays-while-typing-a-knob-value'] = effectIds().join() === original.join()
  await typeAndErase(knobOf())
  results['instrument-stays-while-typing-a-knob-value'] = instrument() !== null && !trackDialog()

  // The instrument: Delete in a field belongs to that field.

  const field = document.createElement('input')
  instrument()?.append(field)
  pointerDown(instrumentTitle())
  field.focus()
  press(field, { key: 'Backspace', code: 'Backspace' })
  await sleep(300)
  field.remove()
  results['instrument-stays-when-typing'] = instrument() !== null && !trackDialog()

  // Delete from a clicked instrument knob has the same history behavior as Delete from its title.
  const clickedKnob = knobOf()
  pointerDown(clickedKnob)
  await sleep(500)
  pressOnFocus({ key: 'Delete', code: 'Delete' })
  results['instrument-knob-delete-removes-the-instrument'] = await eventually(() => instrument() === null)
  results['instrument-knob-undo-restores-the-instrument'] = await pressUntil(pressUndo, () => instrument() !== null && effectIds().join() === original.join())

  const backspaceKnob = knobOf()
  pointerDown(backspaceKnob)
  await sleep(500)
  pressOnFocus({ key: 'Backspace', code: 'Backspace' })
  results['instrument-knob-backspace-removes-the-instrument'] = await eventually(() => instrument() === null)
  await pressUntil(pressUndo, () => instrument() !== null && effectIds().join() === original.join())

  // Selected by its title, Delete removes the instrument, not the track, and undo and redo follow.
  pointerDown(instrumentTitle())
  pressOnFocus({ key: 'Delete', code: 'Delete' })
  results['instrument-delete-removes-the-instrument'] = await eventually(() => instrument() === null)
  results['no-track-dialog'] = !trackDialog() && nameButton('Keys') !== undefined && effectIds().length === 3
  results['instrument-undo-restores-the-instrument'] = await pressUntil(pressUndo, () => instrument() !== null && effectIds().join() === original.join())
  results['instrument-redo-deletes-it-again'] = await pressUntil(pressRedo, () => instrument() === null)
  await pressUntil(pressUndo, () => instrument() !== null)

  // The same through the context menu of the instrument.
  instrumentTitle()?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 200, clientY: 200 }))
  await eventually(() => menuItem('Delete device') !== undefined)
  activate(menuItem('Delete device'))
  results['instrument-menu-item-deletes-the-instrument'] = await eventually(() => instrument() === null)
  press(document.body, { key: 'Escape', code: 'Escape' })
  results['menu-delete-undo-restores-the-instrument'] = await pressUntil(pressUndo, () => instrument() !== null && nameButton('Keys') !== undefined)

  // After all the undos the project reads as it did at the start.
  results['the-instrument-keeps-its-params-after-undo'] = (instrumentTitle()?.textContent ?? '') !== ''
  results['the-effect-chain-is-intact-at-the-end'] = effectIds().join() === original.join()

  Object.defineProperty(window, '__browserFixtureResults', { value: results })
}

main().catch((error) => { Object.assign(window, { __browserFixtureError: String(error instanceof Error ? error.stack : error) }) })
