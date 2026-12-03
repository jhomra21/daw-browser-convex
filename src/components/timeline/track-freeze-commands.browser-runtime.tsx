// Page side of the Freeze and Unfreeze command E2E (driver: track-freeze-commands.browser.test.ts).
//
// The real Timeline mounts over a seeded local project, with a real AudioContext, the WASM core and the browser render of a
// freeze. Every scenario goes through the product's own entry points: the track context menu, the Edit menu, the keyboard.
//
// How the commands could fail, and the scenario that catches each
// - the track menu has no Freeze Track, or it is enabled for a track that cannot be frozen  -> menu items and their enabled state, per track
// - a refusal gives no reason                                                           -> the reason sits in the menu under the disabled item
// - the Edit menu does not follow the selected track                                    -> its Freeze Track entry, state and shortcut text
// - the render shows no progress                                                        -> the export progress overlay names the freeze while it runs
// - the freeze never commits, or commits a record without files                         -> badge "Frozen · 120 BPM", hatched lane, a record and two assets in the project
// - a frozen track is silent, or its devices play on                                    -> the real engine plays the frozen track: output peak
// - Unfreeze keeps the badge, the lane or the record                                    -> all three are gone
// - undo of Unfreeze or of Freeze does nothing                                          -> the freeze record comes back, then goes again
// - the shortcut on a track that cannot be frozen does nothing                          -> an app message with the reason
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

const until = async (condition: () => boolean, what: string, attempts = 400) => {
  for (let attempt = 0; attempt < attempts && !condition(); attempt += 1) await sleep(50)

  if (!condition()) throw new Error(`${what} did not settle.`)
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

// ---- output tap: the loudest sample of every 128 frame block, with the context frame it left at ----
const tapModule = `
class Tap extends AudioWorkletProcessor {
  constructor() { super(); this.blocks = [] }
  process(inputs, outputs) {
    const input = inputs[0]
    let peak = 0
    input.forEach((channel, index) => { outputs[0][index]?.set(channel); channel.forEach((value) => { peak = Math.max(peak, Math.abs(value)) }) })
    this.blocks.push([currentFrame, peak])
    if (this.blocks.length >= 16) { this.port.postMessage(this.blocks); this.blocks = [] }
    return true
  }
}
registerProcessor('freeze-commands-tap', Tap)`

const createTap = async () => {
  const context = new AudioContext({ latencyHint: 'interactive' })
  const blocks: [number, number][] = []
  await context.resume()
  const url = URL.createObjectURL(new Blob([tapModule], { type: 'text/javascript' }))

  try { await context.audioWorklet.addModule(url) } finally { URL.revokeObjectURL(url) }

  const node = new AudioWorkletNode(context, 'freeze-commands-tap', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] })
  node.port.onmessage = (event: MessageEvent<[number, number][]>) => { blocks.push(...event.data) }

  node.connect(context.destination)
  Object.defineProperty(context, 'destination', { value: node })
  Object.defineProperty(window, 'AudioContext', { configurable: true, writable: true, value: function lent() { return context } })

  // The loudest block that left after the call, over the next `seconds`.
  return { peakAfter: async (seconds: number) => {
    const from = Math.round(context.currentTime * context.sampleRate)
    await sleep(seconds * 1000)

    return Math.max(0, ...blocks.flatMap(([frame, peak]) => (frame >= from ? [peak] : [])))
  } }
}

// ---- the page ----
const nameButton = (name: string) => [...document.querySelectorAll<HTMLElement>('[data-track-name]')].find((candidate) => candidate.textContent === name)
const lane = (trackId: string) => document.querySelector(`[data-timeline-track-lane="${trackId}"]`)
const menuItems = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
const menuItem = (label: string) => menuItems().find((item) => item.textContent?.startsWith(label))
const isDisabled = (item: HTMLElement | undefined) => item?.hasAttribute('data-disabled') === true || item?.getAttribute('aria-disabled') === 'true'

// Kobalte selects a menu item on pointer up, not on a bare click event.
const activate = (item: HTMLElement | undefined) => {
  if (!item) throw new Error('The menu item is missing.')

  const init = { bubbles: true, cancelable: true, button: 0, pointerType: 'mouse' }

  item.dispatchEvent(new PointerEvent('pointerdown', init))
  item.dispatchEvent(new PointerEvent('pointerup', init))
  item.click()
}

const menuText = () => document.querySelector('[role="menu"]')?.textContent ?? ''

const badge = (name: string) => nameButton(name)?.parentElement?.querySelector('[role="status"][title]')?.textContent ?? ''

const devicePanel = () => document.querySelector<HTMLElement>('.device-chain-scroll')
const badgeElement = (name: string) => nameButton(name)?.parentElement?.querySelector<HTMLElement>('[role="status"][title]')

// Whether an ancestor that clips its content cuts off part of the element.
const isClipped = (element: HTMLElement) => {
  const box = element.getBoundingClientRect()

  for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
    const { overflowX } = getComputedStyle(ancestor)
    const bounds = ancestor.getBoundingClientRect()

    if (overflowX !== 'visible' && (box.right > bounds.right + 0.5 || box.left < bounds.left - 0.5)) return true
  }

  return element.scrollWidth > element.clientWidth
}

const key = (init: KeyboardEventInit) => document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, composed: true, ...init }))
const pressUndo = () => key({ key: 'z', code: 'KeyZ', ctrlKey: true })
const pressRedo = () => key({ key: 'y', code: 'KeyY', ctrlKey: true })
const pressFreeze = () => key({ key: 'F', code: 'KeyF', ctrlKey: true, altKey: true, shiftKey: true })
const transportButton = (label: 'Play' | 'Pause') => document.querySelector<HTMLElement>(`[aria-label="${label}"]`)
const closeMenus = async () => { key({ key: 'Escape', code: 'Escape' }); await sleep(250) }

const openTrackMenu = async (name: string) => {
  await closeMenus()
  const row = nameButton(name)?.closest('.track-row-divider')

  if (!row) throw new Error(`No header for ${name}.`)
  row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 120, clientY: 160 }))
  await until(() => menuItem('Open effects') !== undefined, `The context menu of ${name}`, 60)
  await until(() => menuItem('Freeze Track') !== undefined || menuItem('Unfreeze Track') !== undefined, `The Freeze Track item of ${name}`, 20)
}

const selectTrack = async (name: string) => { nameButton(name)?.click(); await sleep(400) }

const openEditMenu = async () => {
  await closeMenus()
  const trigger = [...document.querySelectorAll<HTMLElement>('[role="menubar"] button, [role="menubar"] [role="menuitem"]')].find((candidate) => candidate.textContent === 'Edit')

  if (!trigger) throw new Error(`The Edit trigger is missing. Menubar: ${document.querySelector('[role="menubar"]')?.outerHTML.slice(0, 600) ?? 'none'}`)
  // Kobalte opens a menubar trigger on pointer down.
  trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, pointerType: 'mouse' }))
  await until(() => menuItem('Undo') !== undefined, 'The Edit menu', 40)
}

const progressLabel = () => document.querySelector('.fixed.bottom-4.right-4')?.textContent ?? ''

const run = async () => {
  const results: Record<string, boolean> = {}
  const data: Record<string, JsonValue> = {}

  try {
    const tap = await createTap()
    const project = await createLocalProject('Track freeze commands')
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
    await instrument('Long', [1, 30, 60, 90, 120, 150])
    await repository.createTrack({ name: 'Bus', kind: 'audio', channelRole: 'group' })
    await repository.createTrack({ name: 'Empty', kind: 'audio' })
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
    await until(() => nameButton('Empty') !== undefined, 'The track headers')
    await sleep(1_000)

    // Plays from the start through the real engine and returns the loudest output block while it plays.
    const play = async (seconds: number) => {
      transportButton('Play')?.click()
      await until(() => transportButton('Pause') !== null || document.querySelector('[role="dialog"]') !== null, 'The transport to start', 300).catch(() => undefined)

      if (!transportButton('Pause')) throw new Error(`Playback did not start. Dialog: ${document.querySelector('[role="dialog"]')?.textContent ?? 'none'}. Play button: ${transportButton('Play')?.outerHTML.slice(0, 300)}`)
      const peak = await tap.peakAfter(seconds)
      transportButton('Pause')?.click()
      await until(() => transportButton('Play') !== null, 'The transport to pause')
      document.querySelector<HTMLElement>('[aria-label="Stop"]')?.click()
      await sleep(300)

      return peak
    }

    const freezes = () => listLocalTrackFreezes(project.id)
    const freezeAssets = async () => (await (await openLocalProjectDb(project.id)).getAll('assets')).filter((asset) => asset.sourceKind === 'freeze')

    // Menus: what each kind of track offers.
    const menuOf = async (name: string) => {
      await openTrackMenu(name)
      const item = menuItem('Freeze Track')
      const state = { enabled: item !== undefined && !isDisabled(item), text: menuText(), shortcut: item?.textContent ?? '' }
      await closeMenus()

      return state
    }

    const onSynth = await menuOf('Synth')
    const onBus = await menuOf('Bus')
    const onEmpty = await menuOf('Empty')
    const onPlug = await menuOf('Plug')
    results['the-track-menu-offers-freeze-track-on-a-synth-track'] = onSynth.enabled
    results['the-track-menu-shows-the-shortcut'] = onSynth.shortcut.includes('Alt + Shift + F')
    results['a-group-track-cannot-be-frozen-and-says-why'] = !onBus.enabled && onBus.text.includes('Only tracks can be frozen, not groups or returns.')
    results['an-empty-track-cannot-be-frozen-and-says-why'] = !onEmpty.enabled && onEmpty.text.includes('This track has no clips to freeze.')
    results['a-vst3-track-cannot-be-frozen-in-the-browser-and-says-why'] = !onPlug.enabled && onPlug.text.includes('Tracks with VST3 plug-ins can only be frozen in the desktop app.')

    await selectTrack('Synth')
    await openEditMenu()
    results['the-edit-menu-offers-freeze-track-for-the-selected-track'] = menuItem('Freeze Track') !== undefined && !isDisabled(menuItem('Freeze Track')) && (menuItem('Freeze Track')?.textContent ?? '').includes('Alt + Shift + F')
    await selectTrack('Bus')
    await openEditMenu()
    results['the-edit-menu-disables-freeze-track-for-a-group'] = isDisabled(menuItem('Freeze Track'))
    await closeMenus()

    // Freeze from the track menu, watching the export progress overlay while it renders.
    const labels = new Set<string>()

    const observer = new MutationObserver(() => {
      const label = progressLabel()

      if (label) labels.add(label)
    })

    observer.observe(document.body, { childList: true, subtree: true, characterData: true })

    await openTrackMenu('Synth')
    const startedAt = performance.now()

    activate(menuItem('Freeze Track'))
    await until(() => badge('Synth') === 'Frozen · 120 BPM' || document.querySelector('[role="dialog"]') !== null, 'The frozen badge', 1_200).catch(() => undefined)

    if (badge('Synth') !== 'Frozen · 120 BPM') throw new Error(`The freeze reported: ${document.querySelector('[role="dialog"]')?.textContent ?? 'nothing'}. Progress: ${[...labels].join(' | ')}. Records: ${(await freezes()).length}, files: ${(await freezeAssets()).length}, badge: ${badge('Synth')}, lane frozen: ${lane(synth.id)?.hasAttribute('data-frozen-lane')}, header: ${nameButton('Synth')?.parentElement?.outerHTML.slice(0, 700)}`)

    const freezeMs = Math.round(performance.now() - startedAt)
    observer.disconnect()

    const [record] = await freezes()
    results['the-freeze-shows-progress-named-after-the-track'] = [...labels].some((label) => label.includes('Freeze Synth'))
    results['the-header-says-frozen-at-the-project-tempo'] = badge('Synth') === 'Frozen · 120 BPM'
    results['the-frozen-lane-is-hatched-and-has-a-tail'] = lane(synth.id)?.hasAttribute('data-frozen-lane') === true && (lane(synth.id)?.querySelectorAll('[data-frozen-tail]').length ?? 0) > 0
    results['the-project-holds-one-record-and-its-files'] = (await freezes()).length === 1 && (await freezeAssets()).length === (record?.segments.length ?? -1) && (record?.segments.length ?? 0) > 0
    results['the-menu-now-offers-unfreeze-track'] = await (async () => {
      await openTrackMenu('Synth')
 
      const offered = menuItem('Unfreeze Track') !== undefined && menuItem('Freeze Track') === undefined
      await closeMenus()

      return offered
    })()

    // A frozen track keeps its devices in the panel, under the lock; the badge text fits its row.
    await selectTrack('Synth')
    await until(() => devicePanel()?.textContent?.includes('Reverb') === true, 'The devices of the frozen track', 60).catch(() => undefined)
    const panelText = devicePanel()?.textContent ?? ''
    const tag = badgeElement('Synth')
    results['a-frozen-track-still-shows-its-devices'] = panelText.includes('Synth') && panelText.includes('Reverb') && !panelText.includes('No devices on this track')
    results['a-frozen-track-locks-its-devices'] = document.querySelector('[data-frozen-device-lock]') !== null
    results['the-frozen-badge-text-fits'] = tag instanceof HTMLElement && !isClipped(tag)
    data.frozenPanel = { panelText: panelText.slice(0, 200), badge: tag ? { scrollWidth: tag.scrollWidth, clientWidth: tag.clientWidth } : null }

    // Play the frozen track through the real engine.
    const playedFrozen = await play(2.5)
    results['a-frozen-track-plays'] = playedFrozen > 0.02

    // Unfreeze from the track menu, then undo it and undo the freeze.
    await openTrackMenu('Synth')
    activate(menuItem('Unfreeze Track'))
    await until(() => badge('Synth') === '', 'The unfrozen header')
    results['unfreeze-removes-the-badge-the-lane-marks-and-the-record'] = lane(synth.id)?.hasAttribute('data-frozen-lane') === false && (await freezes()).length === 0
    results['unfreeze-keeps-the-files-for-undo'] = (await freezeAssets()).length === (record?.segments.length ?? -1)
    const playedUnfrozen = await play(2.5)
    results['the-unfrozen-track-plays-again'] = playedUnfrozen > 0.02

    pressUndo()
    await until(() => badge('Synth') === 'Frozen · 120 BPM', 'The frozen badge after undoing the unfreeze')
    results['undo-of-unfreeze-brings-the-freeze-back'] = (await freezes()).length === 1
    pressUndo()
    await until(() => badge('Synth') === '', 'The header after undoing the freeze')
    results['undo-of-freeze-removes-it-again'] = (await freezes()).length === 0

    // The shortcut on a track that cannot be frozen says why.
    await selectTrack('Bus')
    pressFreeze()
    await until(() => document.body.textContent?.includes('Only tracks can be frozen, not groups or returns.') === true, 'The refusal message')
    results['the-shortcut-on-a-group-shows-the-refusal-reason'] = true
    await closeMenus()

    data.recordedAt = new Date().toISOString()
    data.freezeMs = freezeMs
    data.progressLabels = [...labels]
    data.peaks = { frozen: playedFrozen, unfrozen: playedUnfrozen }
    data.menus = { onSynth, onBus, onEmpty, onPlug }
    data.record = record ? { renderedBpm: record.renderedBpm, segments: record.segments.map(({ startSec, durationSec, sampleRate, channelCount }) => ({ startSec, durationSec, sampleRate, channelCount })), windows: record.windows.length } : null

    // Screenshots: the driver asks for each section once the results are published; each puts the page in that state.
    const dismissMessage = async () => { document.querySelector<HTMLElement>('[role="dialog"] button')?.click(); await sleep(300) }

    const sections = {
      menu: async () => { await selectTrack('Synth'); await openTrackMenu('Synth') },
      refusal: async () => { await selectTrack('Bus'); await openTrackMenu('Bus') },
      'refusal-notice': async () => { await closeMenus(); await selectTrack('Bus'); pressFreeze(); await until(() => document.querySelector('[role="dialog"]') !== null, 'The message dialog') },
      frozen: async () => { await dismissMessage(); await closeMenus(); pressRedo(); await until(() => badge('Synth') === 'Frozen · 120 BPM', 'The redone freeze'); await selectTrack('Synth'); await sleep(500) },
      progress: async () => { await closeMenus(); await openTrackMenu('Long'); activate(menuItem('Freeze Track')); await until(() => progressLabel().includes('Freeze Long'), 'The progress overlay') },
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

void run()
