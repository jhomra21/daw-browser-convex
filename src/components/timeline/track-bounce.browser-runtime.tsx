// Page side of the Bounce Track in Place E2E (driver: track-bounce.browser.test.ts).
//
// The real Timeline mounts over a seeded local project with the WASM core and the browser render. Every step goes through the
// product's own entry points: the track context menu, the Edit menu, the keyboard.
//
// How Bounce Track in Place could fail in the UI, and the step that catches each
// - the entry is missing, or not after Flatten Track                            -> track menu order: Freeze, Flatten, Bounce
// - a sidechain target or a VST3 track can be bounced, or says nothing          -> disabled, with the freeze reason under it
// - the Edit menu entry does not follow the selection                           -> enabled for the synth track, disabled for the sidechain target
// - the render shows no progress                                                -> the export progress overlay names the bounce while it runs
// - a frozen state shows between the render and the result                      -> no freeze record and no badge at any mutation during the bounce
// - the result keeps devices, MIDI or the old name                              -> audio track, no effect rows, audio clips of recordings, "Long (Bounce)"
// - undo does not bring devices, MIDI clips and the name back                   -> instrument track "Long", its effects and MIDI clips are back
// - redo does not bounce again                                                  -> "Long (Bounce)" with audio clips, no render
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
import { setLocalExternalProcessor } from '~/lib/external-plugins'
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

const vst3 = (targetId: string) => ({
  instanceId: crypto.randomUUID(), targetId, index: 0,
  manifest: {
    identity: { format: 'vst3' as const, classId: 'fixture-class', vendor: 'Fixture Vendor', name: 'Fixture VST3', version: '1', architecture: 'arm64' as const, binaryFingerprint: 'a'.repeat(64) },
    role: 'effect' as const, audioInputs: [{ name: 'Input', channels: 2, enabled: true }], audioOutputs: [{ name: 'Output', channels: 2, enabled: true }],
    sidechainInputs: [], parameters: [], latencyFrames: 0, tailFrames: 0, supportsBypass: true, supportsEditor: false, supportsState: false,
  },
  parameterOverrides: {}, latencyFrames: 0, tailFrames: 0, bypassed: false, health: { state: 'ready' as const, updatedAt: 1 }, updatedAt: 1,
})

const nameButton = (name: string) => [...document.querySelectorAll<HTMLElement>('[data-track-name]')].find((candidate) => candidate.textContent === name)
const menuItem = (label: string) => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent?.startsWith(label))
const isDisabled = (item: HTMLElement | undefined) => item?.hasAttribute('data-disabled') === true || item?.getAttribute('aria-disabled') === 'true'
const menuText = () => document.querySelector('[role="menu"]')?.textContent ?? ''
const badge = (name: string) => nameButton(name)?.parentElement?.querySelector('[role="status"][title]')?.textContent ?? ''
const progressLabel = () => document.querySelector('.fixed.bottom-4.right-4')?.textContent ?? ''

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
const pressRedo = () => key({ key: 'y', code: 'KeyY', ctrlKey: true })
const closeMenus = async () => { key({ key: 'Escape', code: 'Escape' }); await sleep(250) }
const selectTrack = async (name: string) => { nameButton(name)?.click(); await sleep(400) }

const openTrackMenu = async (name: string) => {
  await closeMenus()
  const row = nameButton(name)?.closest('.track-row-divider')

  if (!row) throw new Error(`No header for ${name}.`)
  row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 120, clientY: 160 }))
  await until(() => menuItem('Bounce Track in Place') !== undefined, `The Bounce Track in Place item of ${name}`, 60)
}

const openEditMenu = async () => {
  await closeMenus()
  const trigger = [...document.querySelectorAll<HTMLElement>('[role="menubar"] button, [role="menubar"] [role="menuitem"]')].find((candidate) => candidate.textContent === 'Edit')

  if (!trigger) throw new Error('The Edit trigger is missing.')
  trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, pointerType: 'mouse' }))
  await until(() => menuItem('Bounce Track in Place') !== undefined, 'The Edit menu', 40)
}

const run = async () => {
  const results: Record<string, boolean> = {}
  const data: Record<string, JsonValue> = {}

  try {
    const project = await createLocalProject('Track bounce')
    const repository = createLocalTimelineRepository(project.id)
    const midi = { wave: 'sine' as const, notes: chord }

    const instrument = async (name: string, startsSec: number[], devices = true) => {
      const track = await repository.createTrack({ name, kind: 'instrument' })

      if (devices) {
        await setLocalEffect(project.id, track.id, 'instrument', { kind: 'synth', instanceId: `synth:${track.id}`, params: createDefaultSynthParams() })
        await setLocalEffectInstance(project.id, track.id, 'reverb', createDefaultReverbParams(), { instanceId: createAudioEffectInstanceId() })
      }

      for (const startSec of startsSec) await repository.createClip({ trackId: track.id, startSec, duration: 1, name, midi })

      return track
    }

    const synth = await instrument('Synth', [1])
    // Far-apart clips render as separate groups, which keeps the progress overlay up long enough to see.
    const long = await instrument('Long', [1, 30, 60, 90, 120, 150])
    const second = await instrument('Second', [1, 30, 60, 90, 120, 150])
    const receiver = await instrument('Receiver', [1])
    const compressorId = createAudioEffectInstanceId()
    await setLocalEffectInstance(project.id, receiver.id, 'compressor', {}, { instanceId: compressorId })
    await repository.setSidechainRoute({ sourceTrackId: synth.id, targetTrackId: receiver.id, effectInstanceId: compressorId })
    const plug = await instrument('Plug', [1], false)
    await setLocalExternalProcessor(project.id, vst3(plug.id))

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
    await until(() => nameButton('Plug') !== undefined, 'The track headers')
    await sleep(1_000)

    const db = await openLocalProjectDb(project.id)
    const freezes = () => listLocalTrackFreezes(project.id)
    const effectCountOf = async (trackId: string) => (await db.getAllFromIndex('entities', 'by-kind', 'effect')).filter((row) => JSON.stringify(row.value).includes(trackId)).length

    const loadTrack = async (id: string) => {
      const snapshot = await repository.loadSnapshot()

      return { track: snapshot.tracks.find((candidate) => candidate.id === id), clips: snapshot.clips.filter((clip) => clip.trackId === id) }
    }

    // Menus: what each kind of track offers.
    const menuOf = async (name: string) => {
      await openTrackMenu(name)
      const item = menuItem('Bounce Track in Place')
      const text = menuText()
      const state = { enabled: item !== undefined && !isDisabled(item), text, order: [text.indexOf('Freeze Track'), text.indexOf('Flatten Track'), text.indexOf('Bounce Track in Place')] }
      await closeMenus()

      return state
    }

    const onSynth = await menuOf('Synth')
    const onReceiver = await menuOf('Receiver')
    const onPlug = await menuOf('Plug')
    results['the-track-menu-lists-bounce-track-in-place-after-flatten-track'] = onSynth.enabled && onSynth.order[0] >= 0 && onSynth.order[0] < onSynth.order[1] && onSynth.order[1] < onSynth.order[2]
    results['a-sidechain-target-cannot-be-bounced-and-says-why'] = !onReceiver.enabled && onReceiver.text.includes('A track that receives a sidechain cannot be frozen.')
    results['a-vst3-track-cannot-be-bounced-in-the-browser-and-says-why'] = !onPlug.enabled && onPlug.text.includes('Tracks with VST3 plug-ins can only be frozen in the desktop app.')

    await selectTrack('Synth')
    await openEditMenu()
    const editText = menuText()
    results['the-edit-menu-offers-bounce-track-in-place-after-flatten-track'] = !isDisabled(menuItem('Bounce Track in Place')) && editText.indexOf('Flatten Track') < editText.indexOf('Bounce Track in Place')
    await selectTrack('Receiver')
    await openEditMenu()
    results['the-edit-menu-disables-bounce-track-in-place-for-a-sidechain-target'] = isDisabled(menuItem('Bounce Track in Place'))
    await closeMenus()

    // Bounce Long from its menu, watching the progress overlay and the stored records while it renders.
    const labels = new Set<string>()
    let sawFreezeRecord = false
    let sawFrozenBadge = false

    const observer = new MutationObserver(() => {
      const label = progressLabel()

      if (label) labels.add(label)

      if (badge('Long').startsWith('Frozen')) sawFrozenBadge = true
      void freezes().then((records) => { if (records.length > 0) sawFreezeRecord = true })
    })

    observer.observe(document.body, { childList: true, subtree: true, characterData: true })
    const effectsBefore = await effectCountOf(long.id)
    const before = await loadTrack(long.id)

    await openTrackMenu('Long')
    activate(menuItem('Bounce Track in Place'))
    await until(() => nameButton('Long (Bounce)') !== undefined, 'The bounced track name', 1_200)
    await sleep(800)
    observer.disconnect()

    const bounced = await loadTrack(long.id)
    results['the-bounce-shows-progress-named-after-the-track'] = [...labels].some((label) => label.includes('Bounce Long'))
    results['no-frozen-state-is-ever-stored-or-shown-during-the-bounce'] = !sawFreezeRecord && !sawFrozenBadge && (await freezes()).length === 0
    results['the-track-keeps-its-id-and-is-an-audio-track-named-with-the-suffix'] = bounced.track?.name === 'Long (Bounce)' && bounced.track.kind === 'audio'
    results['the-devices-are-gone'] = effectsBefore > 0 && (await effectCountOf(long.id)) === 0
    results['the-clips-are-audio-clips-of-recordings'] = bounced.clips.length >= before.clips.length && bounced.clips.every((clip) => clip.midi === undefined && clip.sourceAssetKey !== undefined && clip.sourceKind === 'recording')
    results['the-bounce-leaves-no-badge'] = badge('Long (Bounce)') === ''
    results['the-other-tracks-are-untouched'] = (await effectCountOf(synth.id)) > 0 && nameButton('Synth') !== undefined

    // Undo: devices, MIDI clips and the name are back.
    pressUndo()
    await until(() => nameButton('Long') !== undefined, 'The restored name', 200)
    await sleep(500)
    const undone = await loadTrack(long.id)
    results['undo-restores-the-name-the-instrument-track-and-its-midi-clips'] = undone.track?.kind === 'instrument' && undone.clips.length === before.clips.length && undone.clips.every((clip) => clip.midi !== undefined)
    results['undo-restores-the-devices'] = (await effectCountOf(long.id)) === effectsBefore
    results['undo-leaves-the-track-unfrozen'] = (await freezes()).length === 0 && badge('Long') === ''

    pressRedo()
    await until(() => nameButton('Long (Bounce)') !== undefined, 'The redone bounce', 200)
    await sleep(500)
    const redone = await loadTrack(long.id)
    results['redo-bounces-again-without-a-freeze'] = redone.track?.kind === 'audio' && redone.clips.every((clip) => clip.midi === undefined && clip.sourceAssetKey !== undefined) && (await freezes()).length === 0

    data.recordedAt = new Date().toISOString()
    data.progressLabels = [...labels]
    data.menus = { onSynth, onReceiver, onPlug }
    data.long = { clipsBefore: before.clips.length, clipsAfter: bounced.clips.length, name: bounced.track?.name ?? '', kind: bounced.track?.kind ?? '', effectsBefore }

    const sections = {
      'menu': async () => { await selectTrack('Synth'); await openTrackMenu('Synth') },
      'refusal': async () => { await selectTrack('Receiver'); await openTrackMenu('Receiver') },
      'edit-menu': async () => { await selectTrack('Synth'); await openEditMenu() },
      'progress': async () => { await closeMenus(); await openTrackMenu('Second'); activate(menuItem('Bounce Track in Place')); await until(() => progressLabel().includes('Bounce Second'), 'The progress overlay') },
      'bounced': async () => { await until(() => nameButton('Second (Bounce)') !== undefined && progressLabel() === '', 'The second bounce', 600); await sleep(800)
        // Two renders back to back can starve the portable playback worker's control reply; the dialog is unrelated to the bounce.
        const dialogOk = [...document.querySelectorAll<HTMLElement>('[role="dialog"] button, [role="alertdialog"] button')].find((candidate) => candidate.textContent === 'OK')
        dialogOk?.click()
        await sleep(300) },
    }

    void second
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
}, 180_000)

void run()
