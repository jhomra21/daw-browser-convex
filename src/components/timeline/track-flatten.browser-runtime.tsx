// Page side of the Flatten Track E2E (driver: track-flatten.browser.test.ts).
//
// The real Timeline mounts over a seeded local project with the WASM core and the browser render of a freeze. Every step goes through the
// product's own entry points: the track context menu, the Edit menu, the confirmation dialog, the keyboard.
//
// How Flatten Track could fail in the UI, and the step that catches each
// - the entry is missing, or enabled on a track that is not frozen          -> the track menu of an unfrozen track: disabled, with the reason under it
// - the Edit menu entry does not follow the selection                       -> disabled for the unfrozen track, enabled for the frozen one
// - Flatten runs without asking                                              -> the confirmation dialog opens first and nothing has changed behind it
// - Cancel flattens anyway                                                   -> the record is still there after Cancel
// - Confirm leaves devices, the record, the badge or the hatched lane        -> all four gone; the clips are audio clips of the freeze files; the track is audio
// - the flattened track keeps a locked device panel                          -> the device panel says it has no devices
// - undo does not bring the frozen instrument track back                     -> badge, record, devices and MIDI clips are back
import '~/index.css'
import { render } from '@solidjs/web'
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/solid-router'
import { QueryClient, QueryClientProvider } from '@tanstack/solid-query'
import { ColorModeProvider } from '@kobalte/core/color-mode'
import { createAudioEffectInstanceId, createDefaultReverbParams, createDefaultSynthParams } from '@daw-browser/shared'
import type { JsonValue, MidiNote } from '@daw-browser/shared'
import Timeline from '~/components/Timeline'
import { AppPreferencesProvider } from '~/context/app-preferences'
import { MidiAccessProvider } from '~/context/midi-access'
import { listLocalTrackFreezes } from '~/lib/freeze/local-track-freeze-store'
import { setLocalEffect, setLocalEffectInstance } from '~/lib/local-effects'
import { createLocalProject, openLocalProjectDb } from '~/lib/local-project-db'
import { defaultAppPreferences } from '~/lib/preferences/app-preferences'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

let lastStep = 'start'

const until = async (condition: () => boolean | Promise<boolean>, what: string, attempts = 400) => {
  lastStep = what

  for (let attempt = 0; attempt < attempts && !(await condition()); attempt += 1) await sleep(50)

  if (!(await condition())) throw new Error(`${what} did not settle.`)
}

const chord: MidiNote[] = [
  { id: 'c', beat: 0, length: 2, pitch: 60, velocity: 1 },
  { id: 'g', beat: 0, length: 2, pitch: 67, velocity: 1 },
]

const nameButton = (name: string) => [...document.querySelectorAll<HTMLElement>('[data-track-name]')].find((candidate) => candidate.textContent === name)
const lane = (trackId: string) => document.querySelector(`[data-timeline-track-lane="${trackId}"]`)
const menuItem = (label: string) => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent?.startsWith(label))
const isDisabled = (item: HTMLElement | undefined) => item?.hasAttribute('data-disabled') === true || item?.getAttribute('aria-disabled') === 'true'
const menuText = () => document.querySelector('[role="menu"]')?.textContent ?? ''
const badge = (name: string) => nameButton(name)?.parentElement?.querySelector('[role="status"][title]')?.textContent ?? ''
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')
const dialogButton = (label: string) => [...(dialog()?.querySelectorAll<HTMLElement>('button') ?? [])].find((button) => button.textContent?.trim() === label)

// Kobalte selects a menu item on pointer up, not on a bare click event.
const activate = (item: HTMLElement | undefined) => {
  if (!item) throw new Error('The menu item is missing.')
  const init = { bubbles: true, cancelable: true, button: 0, pointerType: 'mouse' }

  item.dispatchEvent(new PointerEvent('pointerdown', init))
  item.dispatchEvent(new PointerEvent('pointerup', init))
  item.click()
}

const key = (init: KeyboardEventInit) => document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, composed: true, ...init }))
const pressUndo = () => key({ key: 'z', code: 'KeyZ', ctrlKey: true })
const closeMenus = async () => { key({ key: 'Escape', code: 'Escape' }); await sleep(250) }
const selectTrack = async (name: string) => { nameButton(name)?.click(); await sleep(400) }

const openTrackMenu = async (name: string) => {
  await closeMenus()
  const row = nameButton(name)?.closest('.track-row-divider')

  if (!row) throw new Error(`No header for ${name}.`)
  row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 120, clientY: 160 }))
  await until(() => menuItem('Flatten Track') !== undefined, `The Flatten Track item of ${name}`, 60)
}

const openEditMenu = async () => {
  await closeMenus()
  const trigger = [...document.querySelectorAll<HTMLElement>('[role="menubar"] button, [role="menubar"] [role="menuitem"]')].find((candidate) => candidate.textContent === 'Edit')

  if (!trigger) throw new Error('The Edit trigger is missing.')
  trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, pointerType: 'mouse' }))
  await until(() => menuItem('Flatten Track') !== undefined, 'The Edit menu', 40)
}

const run = async () => {
  const results: Record<string, boolean> = {}
  const data: Record<string, JsonValue> = {}

  try {
    const project = await createLocalProject('Track flatten')
    const repository = createLocalTimelineRepository(project.id)
    const midi = { wave: 'sine' as const, notes: chord }
    const synth = await repository.createTrack({ name: 'Synth', kind: 'instrument' })
    const plain = await repository.createTrack({ name: 'Plain', kind: 'instrument' })

    for (const track of [synth, plain]) {
      await setLocalEffect(project.id, track.id, 'instrument', { kind: 'synth', instanceId: `synth:${track.id}`, params: createDefaultSynthParams() })
      await setLocalEffectInstance(project.id, track.id, 'reverb', createDefaultReverbParams(), { instanceId: createAudioEffectInstanceId() })
      await repository.createClip({ trackId: track.id, startSec: 1, duration: 1, name: track.name, midi })
    }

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
    await until(() => nameButton('Plain') !== undefined, 'The track headers')
    await sleep(1_000)

    const db = await openLocalProjectDb(project.id)
    const rowsOf = async (kind: string) => (await db.getAllFromIndex('entities', 'by-kind', kind))
    const freezes = () => listLocalTrackFreezes(project.id)

    // An unfrozen track: Flatten Track is offered, disabled, and says why.
    await selectTrack('Plain')
    await openTrackMenu('Plain')
    const unfrozenMenu = { disabled: isDisabled(menuItem('Flatten Track')), text: menuText() }
    results['the-track-menu-lists-flatten-track-after-freeze-track'] = menuText().indexOf('Freeze Track') >= 0 && menuText().indexOf('Freeze Track') < menuText().indexOf('Flatten Track')
    results['flatten-track-is-disabled-on-an-unfrozen-track-and-says-why'] = unfrozenMenu.disabled && unfrozenMenu.text.includes('Freeze the track first')
    await openEditMenu()
    results['the-edit-menu-disables-flatten-track-for-an-unfrozen-track'] = isDisabled(menuItem('Flatten Track'))
    await closeMenus()

    // Freeze Synth from its menu.
    await selectTrack('Synth')
    await openTrackMenu('Synth')
    activate(menuItem('Freeze Track'))
    await until(() => badge('Synth') === 'Frozen · 120 BPM', 'The frozen badge', 1_200)
    const frozenRecord = (await freezes())[0]
    results['the-freeze-committed'] = frozenRecord !== undefined

    await openTrackMenu('Synth')
    results['flatten-track-is-enabled-on-a-frozen-track'] = !isDisabled(menuItem('Flatten Track')) && menuItem('Unfreeze Track') !== undefined
    await closeMenus()
    await selectTrack('Synth')
    await openEditMenu()
    results['the-edit-menu-enables-flatten-track-for-the-frozen-track'] = !isDisabled(menuItem('Flatten Track'))
    await closeMenus()

    // Ask, cancel, ask again, confirm.
    const effectCountOf = async (trackId: string) => (await rowsOf('effect')).filter((row) => JSON.stringify(row.value).includes(trackId)).length
    const effectsBefore = await effectCountOf(synth.id)
    await openTrackMenu('Synth')
    activate(menuItem('Flatten Track'))
    await until(() => dialog()?.textContent?.includes('Flatten Track') === true && dialogButton('Flatten') !== undefined, 'The confirmation dialog')
    results['flatten-asks-before-it-changes-anything'] = (await freezes()).length === 1 && badge('Synth') === 'Frozen · 120 BPM'
    data.confirmation = { text: dialog()?.textContent ?? '', buttons: [...(dialog()?.querySelectorAll('button') ?? [])].map((button) => button.textContent?.trim() ?? '') }

    dialogButton('Cancel')?.click()
    await until(() => dialog() === null, 'The dialog to close')
    results['cancel-keeps-the-freeze'] = (await freezes()).length === 1 && badge('Synth') === 'Frozen · 120 BPM'

    await openTrackMenu('Synth')
    activate(menuItem('Flatten Track'))
    await until(() => dialogButton('Flatten') !== undefined, 'The confirmation dialog again')
    data.shotReadyConfirm = true
    results['the-confirmation-names-the-undo'] = (dialog()?.textContent ?? '').includes('undo')

    dialogButton('Flatten')?.click()
    await until(async () => (await freezes()).length === 0 && dialog() === null, 'The flatten to finish', 200)
    await sleep(600)

    const snapshot = await repository.loadSnapshot()
    const flatTrack = snapshot.tracks.find((track) => track.name === 'Synth')
    const flatClips = snapshot.clips.filter((clip) => clip.trackId === flatTrack?.id)
    const flatEffects = await effectCountOf(synth.id)
    results['flatten-removes-the-record-and-the-badge'] = (await freezes()).length === 0 && badge('Synth') === ''
    results['the-hatched-lane-is-gone'] = lane(flatTrack?.id ?? '')?.hasAttribute('data-frozen-lane') === false
    results['the-track-is-an-audio-track'] = flatTrack?.kind === 'audio'
    results['the-devices-are-gone'] = effectsBefore > 0 && flatEffects === 0
    results['the-clips-are-audio-clips-of-the-freeze-files'] = flatClips.length >= 1 && flatClips.every((clip) => clip.midi === undefined && clip.sourceAssetKey !== undefined && clip.sourceKind === 'recording')
    results['the-other-track-keeps-its-devices'] = (await effectCountOf(plain.id)) > 0
    data.flattened = { clips: flatClips.length, kind: flatTrack?.kind ?? '', effectsBefore, effectsAfter: flatEffects }

    await selectTrack('Synth')
    await sleep(500)
    results['the-device-panel-has-no-devices'] = (document.querySelector<HTMLElement>('.device-chain-scroll')?.textContent ?? '').includes('Reverb') === false
    results['no-device-lock-is-left'] = document.querySelector('[data-frozen-device-lock]') === null

    // Undo: the frozen instrument track is back.
    pressUndo()
    await until(() => badge('Synth') === 'Frozen · 120 BPM', 'The frozen badge after undo', 200)
    const restored = await repository.loadSnapshot()
    const restoredTrack = restored.tracks.find((track) => track.name === 'Synth')
    results['undo-brings-back-the-freeze-and-the-instrument-track'] = (await freezes()).length === 1 && restoredTrack?.kind === 'instrument'
    results['undo-brings-back-the-devices-and-the-midi-clips'] = (await effectCountOf(synth.id)) === effectsBefore
      && restored.clips.filter((clip) => clip.trackId === restoredTrack?.id).every((clip) => clip.midi !== undefined)

    data.recordedAt = new Date().toISOString()

    const sections = {
      'menu-unfrozen': async () => { await selectTrack('Plain'); await openTrackMenu('Plain') },
      'menu-frozen': async () => { await selectTrack('Synth'); await openTrackMenu('Synth') },
      'edit-menu': async () => { await selectTrack('Synth'); await openEditMenu() },
      confirm: async () => { await closeMenus(); await openTrackMenu('Synth'); activate(menuItem('Flatten Track')); await until(() => dialogButton('Flatten') !== undefined, 'The confirmation dialog') },
      flattened: async () => {
        dialogButton('Flatten')?.click()
        await until(async () => (await freezes()).length === 0 && dialog() === null, 'The flatten to finish', 400)
        await selectTrack('Synth')
        await sleep(800)
      },
    }

    const isSection = (name: string): name is keyof typeof sections => Object.hasOwn(sections, name)

    Object.defineProperty(window, '__showFixtureSection', { value: async (name: string) => {
      if (isSection(name)) await sections[name]()
      Object.defineProperty(window, '__browserFixtureShown', { value: name, configurable: true })
    } })

    Object.defineProperty(window, '__browserFixtureData', { value: data, configurable: true })
    Object.defineProperty(window, '__browserFixtureResults', { value: results, configurable: true })
  } catch (error) {
    Object.assign(window, { __browserFixtureError: String(error instanceof Error ? error.stack : error) })
  }
}

// Test-only watchdog: a page that hangs reports the step it hung in instead of timing the driver out.
setTimeout(() => {
  if (!Object.hasOwn(window, '__browserFixtureResults')) Object.assign(window, { __browserFixtureError: `The page hung after: ${lastStep}` })
}, 120_000)

void run()
