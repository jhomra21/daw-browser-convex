// Page side of the clip title-bar / body gesture E2E (driver: clip-body-selection.browser.test.ts).
//
// The real Timeline mounts over a local project; every gesture is a pointer event dispatched at screen coordinates on whatever
// element is there, so the clip's own handlers, the lane handler and the move/resize hooks run as they do for a person.
//
// How the contract could fail, and the scenario that catches each
// - Body drag moves the clip again                    -> body-drag-does-not-move-the-clip
// - Title drag stops moving the clip                  -> title-drag-moves-the-clip, multi-selected-title-drag-moves-the-clips-together
// - Ctrl-drag from the title stops duplicating        -> ctrl-drag-from-the-title-duplicates
// - Body drag stops selecting time                    -> body-drag-selects-a-time-range, body-drag-replaces-the-clip-selection
// - Body click stops selecting / placing the marker   -> body-click-selects-the-clip, body-click-places-the-insert-marker-at-the-click
// - Shift extends nothing from the body               -> shift-drag-from-the-body-extends-the-range
// - Edges lose to the body                            -> resize-handle-wins-over-the-body
// - Touch body drag moves or selects                  -> touch-body-drag-neither-moves-nor-selects, touch-tap-selects-the-clip
// - Tiny clips cannot be moved                        -> tiny-clip-moves-from-the-body
import '~/index.css'
import { render } from '@solidjs/web'
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/solid-router'
import { QueryClient, QueryClientProvider } from '@tanstack/solid-query'
import { ColorModeProvider } from '@kobalte/core/color-mode'
import Timeline from '~/components/Timeline'
import { AppPreferencesProvider } from '~/context/app-preferences'
import { MidiAccessProvider } from '~/context/midi-access'
import { defaultAppPreferences } from '~/lib/preferences/app-preferences'
import { createLocalAsset } from '~/lib/local-assets'
import { setLocalTrackFreeze } from '~/lib/freeze/local-track-freeze-store'
import { createLocalProject } from '~/lib/local-project-db'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'
import { bodySec, freezeOf, freezeWav, rate, renderedBpm, tailSec } from '~/components/timeline/track-freeze-rig'

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

// The fixture waits for the page to settle; the product code under test never polls.
const eventually = async (check: () => boolean) => {
  for (let attempt = 0; attempt < 80; attempt++) {
    if (check()) return true
    await sleep(25)
  }

  return false
}

const results: Record<string, boolean> = {}
const notes = [{ id: 'n', beat: 0, length: 2, pitch: 60, velocity: 1 }]
const midi = { wave: 'sine' as const, notes }

// A dispatched pointerdown has no live pointer to capture.
HTMLElement.prototype.setPointerCapture = () => undefined

type Mods = { shiftKey?: boolean; ctrlKey?: boolean; pointerType?: string; detail?: number }

const pointer = (target: EventTarget, type: string, x: number, y: number, mods: Mods = {}) => target.dispatchEvent(new PointerEvent(type, {
  bubbles: true, cancelable: true, composed: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, isPrimary: true, pointerId: 1,
  pointerType: 'mouse', clientX: x, clientY: y, ...mods,
}))

const targetAt = (x: number, y: number) => document.elementFromPoint(x, y) ?? document.body

const press = (x: number, y: number, mods?: Mods) => pointer(targetAt(x, y), 'pointerdown', x, y, mods)

const drag = async (from: Point, to: Point, mods?: Mods) => {
  press(from.x, from.y, mods)

  for (let step = 1; step <= 6; step++) {
    pointer(window, 'pointermove', from.x + (to.x - from.x) * step / 6, from.y + (to.y - from.y) * step / 6, mods)
    // Resize and move frame their pointer moves, so a person's moves arrive over time.
    await sleep(30)
  }

  pointer(window, 'pointerup', to.x, to.y, mods)
  await sleep(150)
}

const click = async (at: Point, mods?: Mods) => drag(at, at, mods)

type Point = { x: number; y: number }

const clipEl = (id: string) => document.querySelector<HTMLElement>('[data-timeline-clip-id="' + id + '"]')
const rectOf = (id: string) => clipEl(id)?.getBoundingClientRect()
const leftOf = (id: string) => rectOf(id)?.left ?? Number.NaN
const selected = (id: string) => clipEl(id)?.getAttribute('aria-pressed') === 'true'
const clipCount = () => document.querySelectorAll('[data-timeline-clip-id]').length
const rangeRects = () => [...document.querySelectorAll<HTMLElement>('div[class*="bg-blue-400/12"]')].map((element) => element.getBoundingClientRect())
const markers = () => [...document.querySelectorAll<HTMLElement>('.insert-marker')].map((element) => element.getBoundingClientRect())
const near = (a: number, b: number, tolerance: number) => Math.abs(a - b) <= tolerance

const clipPoint = (id: string, fraction: number, offsetPx: number): Point => {
  const box = rectOf(id)

  return { x: (box?.left ?? 0) + (box?.width ?? 0) * fraction, y: (box?.top ?? 0) + offsetPx }
}

const titlePoint = (id: string, fraction = 0.5) => clipPoint(id, fraction, 8)
const bodyPoint = (id: string, fraction = 0.5) => clipPoint(id, fraction, 60)
const clipTab = () => [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.trim() === 'Clip')
const keyboard = (init: KeyboardEventInit) => window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, composed: true, ...init }))

// An empty spot left of a clip on the same lane: a click there clears the clip, the range and the marker position.
const reset = async (id: string) => {
  const r = rectOf(id)

  if (r) await click({ x: r.left - 30, y: r.top + 60 })
}

const main = async () => {
  const project = await createLocalProject('Clip body selection ' + crypto.randomUUID())
  const repository = createLocalTimelineRepository(project.id)
  const keys = await repository.createTrack({ name: 'Keys', kind: 'instrument' })
  const a = await repository.createClip({ trackId: keys.id, startSec: 2, duration: 4, name: 'Clip A', midi })
  const b = await repository.createClip({ trackId: keys.id, startSec: 8, duration: 3, name: 'Clip B', midi })
  const tinyTrack = await repository.createTrack({ name: 'Tiny', kind: 'instrument' })
  const tiny = await repository.createClip({ trackId: tinyTrack.id, startSec: 2, duration: 0.12, name: 'Tiny', midi })
  const audioTrack = await repository.createTrack({ name: 'Audio', kind: 'audio' })
  const asset = await createLocalAsset({ projectId: project.id, file: freezeWav(), metadata: { sourceKind: 'upload', durationSec: bodySec + tailSec, sampleRate: rate, channelCount: 2 } })

  const audio = await repository.createClip({
    trackId: audioTrack.id, startSec: 2, duration: 2, name: 'Audio clip', sourceAssetId: asset.id, sourceKind: 'upload',
    sourceDurationSec: bodySec + tailSec, sourceSampleRate: rate, sourceChannelCount: 2,
  })

  const frozenTrack = await repository.createTrack({ name: 'Frozen', kind: 'instrument' })
  const frozen = await repository.createClip({ trackId: frozenTrack.id, startSec: 2, duration: 2, name: 'Frozen clip', midi })
  const freezeAsset = await createLocalAsset({ projectId: project.id, file: freezeWav(), metadata: { sourceKind: 'freeze', durationSec: bodySec + tailSec, sampleRate: rate, channelCount: 2 } })
  // The freeze names another clip as its window, so this one has none and a split is refused.
  await setLocalTrackFreeze(project.id, freezeOf(frozenTrack.id, freezeAsset.id, renderedBpm, bodySec, tailSec, 'another-clip'))

  history.replaceState(null, '', '?timeline&projectId=' + project.id)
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
  await eventually(() => [a.id, b.id, tiny.id, audio.id, frozen.id].every((id) => clipEl(id) !== null))
  await sleep(300)

  const aLeft = leftOf(a.id)
  const pps = (rectOf(a.id)?.width ?? 0) / 4

  // Title bar: the only drag handle.
  await drag(titlePoint(a.id), { ...titlePoint(a.id), x: titlePoint(a.id).x + 100 })
  results['title-drag-moves-the-clip'] = await eventually(() => leftOf(a.id) > aLeft + 40)
  const movedLeft = leftOf(a.id)
  await reset(a.id)
  await drag(bodyPoint(a.id), { x: bodyPoint(a.id).x + 100, y: bodyPoint(a.id).y + 6 })
  results['body-drag-does-not-move-the-clip'] = near(leftOf(a.id), movedLeft, 1)
  results['body-drag-selects-a-time-range'] = rangeRects().length > 0 && near(rangeRects()[0]?.width ?? 0, 100, 30)
  results['body-drag-replaces-the-clip-selection'] = !selected(a.id)
  // Shift-drag from the body extends the range to the pointer.
  const rangeWidth = rangeRects()[0]?.width ?? 0
  await drag(bodyPoint(a.id, 0.9), { x: bodyPoint(a.id, 0.9).x + 80, y: bodyPoint(a.id, 0.9).y + 6 }, { shiftKey: true })
  results['shift-drag-from-the-body-extends-the-range'] = (rangeRects()[0]?.width ?? 0) > rangeWidth + 20 && near(leftOf(a.id), movedLeft, 1)

  // Click: selects the clip and puts the insert marker at the click.
  await reset(a.id)
  const clickAt = bodyPoint(a.id, 0.5)
  await click(clickAt)
  results['body-click-selects-the-clip'] = selected(a.id) && rangeRects().length === 0
  results['body-click-places-the-insert-marker-at-the-click'] = markers().length > 0 && near(markers()[0]?.left ?? 0, clickAt.x, Math.max(30, pps / 4))
  results['body-click-does-not-move-the-clip'] = near(leftOf(a.id), movedLeft, 1)

  // Edge handles win over the body and the title bar.
  const edge = rectOf(a.id)
  const before = edge?.width ?? 0
  await drag({ x: (edge?.right ?? 0) - 2, y: (edge?.top ?? 0) + 60 }, { x: (edge?.right ?? 0) + 100, y: (edge?.top ?? 0) + 60 })
  results['resize-handle-wins-over-the-body'] = await eventually(() => (rectOf(a.id)?.width ?? 0) > before + 40) && near(leftOf(a.id), movedLeft, 1) && rangeRects().length === 0
  const edgeAfter = rectOf(a.id)
  await drag({ x: (edgeAfter?.right ?? 0) - 2, y: (edgeAfter?.top ?? 0) + 8 }, { x: (edgeAfter?.right ?? 0) - 100, y: (edgeAfter?.top ?? 0) + 8 })
  results['resize-handle-wins-over-the-title-bar'] = await eventually(() => (rectOf(a.id)?.width ?? 0) < (edgeAfter?.width ?? 0) - 40) && near(leftOf(a.id), movedLeft, 1)

  // Fade handles of a selected audio clip win over the body and the title bar.
  await click(bodyPoint(audio.id))
  const fadeHandle = clipEl(audio.id)?.querySelector<HTMLElement>('[role="slider"][aria-label^="Adjust fade in end"]')
  const fadeBox = fadeHandle?.getBoundingClientRect()
  const audioLeft = leftOf(audio.id)

  if (fadeBox) {
    await drag({ x: fadeBox.left + fadeBox.width / 2, y: fadeBox.top + fadeBox.height / 2 }, { x: fadeBox.left + 60, y: fadeBox.top + fadeBox.height / 2 })
    results['fade-handle-wins-over-the-body'] = near(leftOf(audio.id), audioLeft, 1) && rangeRects().length === 0
  } else {
    results['fade-handle-wins-over-the-body'] = false
  }

  // Double click and the menu.
  await reset(a.id)
  press(bodyPoint(a.id).x, bodyPoint(a.id).y)
  pointer(window, 'pointerup', bodyPoint(a.id).x, bodyPoint(a.id).y)
  press(bodyPoint(a.id).x, bodyPoint(a.id).y, { detail: 2 })
  pointer(window, 'pointerup', bodyPoint(a.id).x, bodyPoint(a.id).y)
  results['double-click-on-the-body-opens-the-midi-editor'] = await eventually(() => clipTab()?.getAttribute('aria-pressed') === 'true')
  await reset(audio.id)
  press(bodyPoint(audio.id).x, bodyPoint(audio.id).y)
  pointer(window, 'pointerup', bodyPoint(audio.id).x, bodyPoint(audio.id).y)
  press(bodyPoint(audio.id).x, bodyPoint(audio.id).y, { detail: 2 })
  pointer(window, 'pointerup', bodyPoint(audio.id).x, bodyPoint(audio.id).y)
  results['double-click-on-the-body-opens-the-sample-editor'] = await eventually(() => clipTab()?.getAttribute('aria-pressed') === 'true' && document.body.textContent?.includes('Audio clip') === true)

  const menuAt = bodyPoint(b.id)
  targetAt(menuAt.x, menuAt.y).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, composed: true, button: 2, clientX: menuAt.x, clientY: menuAt.y }))
  results['right-click-on-the-body-opens-the-clip-menu-and-selects-the-clip'] = await eventually(() => document.querySelector('[role="menu"]')?.textContent?.includes('Open MIDI editor') === true) && selected(b.id)
  keyboard({ key: 'Escape', code: 'Escape' })
  await sleep(150)

  // Frozen track: selectable from the body, Split refused.
  const frozenAt = bodyPoint(frozen.id)
  await click(frozenAt)
  results['frozen-clip-is-selectable-from-the-body'] = selected(frozen.id)
  keyboard({ key: 'e', code: 'KeyE', metaKey: true, ctrlKey: true })
  await sleep(400)
  results['split-of-a-frozen-clip-is-refused'] = clipCount() === 5 && selected(frozen.id)

  // Touch: a drag on the body neither moves nor selects; a tap selects.
  await reset(b.id)
  const touchLeft = leftOf(b.id)
  await drag(bodyPoint(b.id), { x: bodyPoint(b.id).x + 80, y: bodyPoint(b.id).y + 6 }, { pointerType: 'touch' })
  results['touch-body-drag-neither-moves-nor-selects'] = near(leftOf(b.id), touchLeft, 1) && rangeRects().length === 0 && !selected(b.id)
  await click(bodyPoint(b.id), { pointerType: 'touch' })
  results['touch-tap-selects-the-clip'] = selected(b.id)

  // A clip under 16 px wide has no usable title strip, so it moves from its body (the edge handles keep their 2 px).
  const tinyBox = rectOf(tiny.id)
  const tinyLeft = leftOf(tiny.id)
  results['tiny-clip-is-narrower-than-the-move-threshold'] = (tinyBox?.width ?? 99) < 16 && (tinyBox?.width ?? 0) >= 10
  await drag({ x: (tinyBox?.left ?? 0) + (tinyBox?.width ?? 0) / 2, y: (tinyBox?.top ?? 0) + 60 }, { x: (tinyBox?.left ?? 0) + (tinyBox?.width ?? 0) / 2 + 100, y: (tinyBox?.top ?? 0) + 60 })
  results['tiny-clip-moves-from-the-body'] = await eventually(() => leftOf(tiny.id) > tinyLeft + 40)

  // Two selected clips move together from the title bar.
  await reset(a.id)
  await click(titlePoint(a.id))
  await click(titlePoint(b.id), { shiftKey: true })
  const pair = [leftOf(a.id), leftOf(b.id)]
  await drag(titlePoint(b.id), { ...titlePoint(b.id), x: titlePoint(b.id).x - 60 })
  results['multi-selected-title-drag-moves-the-clips-together'] = await eventually(() => leftOf(a.id) < pair[0] - 20) && near(pair[0] - leftOf(a.id), pair[1] - leftOf(b.id), 2)

  // Cmd+E after a body click splits where the click was.
  await reset(a.id)
  const splitAt = bodyPoint(a.id, 0.5)
  const countBefore = clipCount()
  await click(splitAt)
  keyboard({ key: 'e', code: 'KeyE', metaKey: true, ctrlKey: true })
  results['cmd-e-after-a-body-click-splits-at-the-click'] = await eventually(() => clipCount() === countBefore + 1 && near(rectOf(a.id)?.right ?? 0, splitAt.x, Math.max(30, pps / 4)))

  // Ctrl-drag from the title duplicates; the original stays.
  const countDup = clipCount()
  const bLeft = leftOf(b.id)
  await drag(titlePoint(b.id, 0.3), { ...titlePoint(b.id, 0.3), x: titlePoint(b.id, 0.3).x + 120 }, { ctrlKey: true })
  results['ctrl-drag-from-the-title-duplicates'] = await eventually(() => clipCount() === countDup + 1) && near(leftOf(b.id), bLeft, 1)

  Object.defineProperty(window, '__browserFixtureResults', { value: results })
}

main().catch((error) => { Object.assign(window, { __browserFixtureError: String(error instanceof Error ? error.stack : error) }) })
