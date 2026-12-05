import { expect, test } from 'bun:test'
import { z } from 'zod'
import { runBrowserFixture } from '~/test-support/browser-fixture-test-support'

type Browser = (...args: string[]) => Promise<string>

const rect = z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() })
const locatorsSchema = z.array(z.object({ id: z.string(), timeSec: z.number(), name: z.string().optional() }))

// Everything below goes through Chromium's real mouse and keyboard; the page is only read, never poked.
const session = (browser: Browser) => {
  const read = async <Schema extends z.ZodType>(schema: Schema, expression: string): Promise<z.infer<Schema>> => (
    schema.parse(JSON.parse(JSON.parse(await browser('eval', `(async () => JSON.stringify(await (${expression})))()`))))
  )

  const boxOf = (selector: string) => read(rect, `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height } })()`)
  const ruler = '[data-timeline-ruler]'
  const marker = (id: string) => `[data-locator-id="${id}"]`
  const button = (label: string) => `button[aria-label="${label}"]`

  const move = (x: number, y: number) => browser('mouse', 'move', String(Math.round(x)), String(Math.round(y)))

  // A point inside the ruler at a time; the markers live in its lower half.
  const rulerPoint = async (sec: number, lower = true) => {
    const box = await boxOf(ruler)

    return { x: box.x + sec * 100, y: box.y + (lower ? box.height - 6 : 4) }
  }

  const markerPoint = async (id: string) => {
    const box = await boxOf(marker(id))

    return { x: box.x + 4, y: box.y + box.height / 2 }
  }

  return {
    read,
    boxOf,
    ruler,
    marker,
    button,
    menuItemPoint: (label: string) => read(z.object({ x: z.number(), y: z.number() }), `(() => { const item = [...document.querySelectorAll('[role="menuitem"]')].find((entry) => entry.textContent.trim() === ${JSON.stringify(label)}); const r = item.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`),
    locators: () => read(locatorsSchema, 'window.__locatorFixture.truth()'),
    playhead: () => read(z.number(), 'window.__locatorFixture.playhead()'),
    history: () => read(z.array(z.string()), 'window.__locatorFixture.history()'),
    exists: (selector: string) => read(z.boolean(), `document.querySelector(${JSON.stringify(selector)}) !== null`),
    label: (selector: string) => read(z.string(), `document.querySelector(${JSON.stringify(selector)})?.getAttribute('aria-label') ?? ''`),
    disabled: (selector: string) => read(z.boolean(), `(() => { const el = document.querySelector(${JSON.stringify(selector)}); return el === null || el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true' || el.hasAttribute('data-disabled') })()`),
    when: (expression: string) => browser('wait', '--fn', expression).catch((error) => { throw new Error(`${expression}: ${error}`) }),
    move,
    click: async (point: { x: number; y: number }, button?: 'right') => {
      await move(point.x, point.y)
      await browser('mouse', 'down', ...(button ? [button] : []))
      await browser('mouse', 'up', ...(button ? [button] : []))
    },
    drag: async (from: { x: number; y: number }, to: { x: number; y: number }) => {
      await move(from.x, from.y)
      await browser('mouse', 'down')
      await move((from.x + to.x) / 2, to.y)
      await move(to.x, to.y)
      await browser('mouse', 'up')
    },
    rulerPoint,
    markerPoint,
    mount: async (kind: 'local' | 'cloud', viewer = false) => {
      const outcome = await browser('eval', `window.__locatorFixture.mount(${JSON.stringify(kind)}, ${viewer}).then(() => 'ok', (error) => String(error.stack))`)

      if (outcome !== '"ok"') throw new Error(outcome)
    },
  }
}

type Session = ReturnType<typeof session>

// One project, driven end to end. Every claim is read back from the stored locators or the page, never from the editing code.
const exercise = async (browser: Browser, ui: Session, kind: 'local' | 'cloud') => {
  const results: Record<string, boolean> = {}
  const check = (name: string, ok: boolean) => { results[`${kind}-${name}`] = ok }

  await ui.mount(kind)

  await ui.when(`!!document.querySelector('[data-locator-id="locator-verse"]')`)
  const ruler = await ui.boxOf(ui.ruler)
  const verse = await ui.boxOf(ui.marker('locator-verse'))
  check('renders-at-its-time', Math.abs(verse.x - (ruler.x + 200)) < 2)

  check('renders-name', await ui.read(z.boolean(), `document.querySelector('[data-locator-id="locator-chorus"]').textContent.includes('Chorus')`))

  await ui.click(await ui.markerPoint('locator-chorus'))
  check('click-locates', await ui.playhead() === 6)
  check('click-is-no-edit', (await ui.history()).length === 0)
  check('button-deletes-on-locator', await ui.label(ui.button('Delete locator')) === 'Delete locator')

  // Drag Verse from 2 s to 3 s: one stored change, one history entry, undoable.
  await ui.drag(await ui.markerPoint('locator-verse'), { x: ruler.x + 304, y: ruler.y + ruler.height - 6 })
  await ui.when(`window.__locatorFixture.history().length === 1`)
  check('drag-moves', (await ui.locators()).find((locator) => locator.id === 'locator-verse')?.timeSec === 3)
  check('drag-is-one-undo-step', (await ui.history()).join() === 'locator-change')
  check('drag-does-not-locate', await ui.playhead() === 6)
  await browser('eval', 'window.__locatorFixture.undo().then(() => "ok")')
  await ui.when(`document.querySelector('[data-locator-id="locator-verse"]').getBoundingClientRect().x < ${ruler.x + 202}`)
  check('undo-restores-position', (await ui.locators()).find((locator) => locator.id === 'locator-verse')?.timeSec === 2)
  await browser('eval', 'window.__locatorFixture.redo().then(() => "ok")')
  await ui.when(`document.querySelector('[data-locator-id="locator-verse"]').getBoundingClientRect().x > ${ruler.x + 299}`)
  check('redo-moves-again', (await ui.locators()).find((locator) => locator.id === 'locator-verse')?.timeSec === 3)

  // Rename: Enter commits, Escape cancels.
  const name = '[aria-label="Locator name"]'
  await browser('dblclick', ui.marker('locator-verse'))
  await ui.when(`document.activeElement === document.querySelector('[aria-label="Locator name"]')`)
  check('rename-input-focused', true)
  await browser('fill', name, 'Bridge')
  await browser('press', 'Enter')
  await ui.when(`window.__locatorFixture.history().length === 2`)
  check('rename-enter-commits', (await ui.locators()).find((locator) => locator.id === 'locator-verse')?.name === 'Bridge')
  check('rename-closes-input', !await ui.exists(name))

  await browser('dblclick', ui.marker('locator-verse'))
  await ui.when(`document.activeElement === document.querySelector('[aria-label="Locator name"]')`)
  await browser('fill', name, 'Nope')
  await browser('press', 'Escape')
  await ui.when(`!document.querySelector('[aria-label="Locator name"]')`)
  check('rename-escape-cancels', (await ui.locators()).find((locator) => locator.id === 'locator-verse')?.name === 'Bridge' && (await ui.history()).length === 2)

  // Previous / Next walk the locators, then the arrangement start and end.
  await ui.click(await ui.markerPoint('locator-chorus'))
  await browser('click', ui.button('Previous locator'))
  await ui.when('window.__locatorFixture.playhead() === 3')
  check('previous-jumps-back', true)
  await browser('click', ui.button('Previous locator'))
  await ui.when('window.__locatorFixture.playhead() === 0')
  check('previous-from-first-goes-to-start', true)
  await browser('click', ui.button('Next locator'))
  await ui.when('window.__locatorFixture.playhead() === 3')
  await browser('click', ui.button('Next locator'))
  await ui.when('window.__locatorFixture.playhead() === 6')
  await browser('click', ui.button('Next locator'))
  await ui.when('window.__locatorFixture.playhead() === 20')
  check('next-from-last-goes-to-end', true)

  // Set Locator becomes Delete Locator while the playhead sits on one.
  check('button-sets-off-a-locator', await ui.exists(ui.button('Set locator')))
  await browser('click', ui.button('Set locator'))
  await ui.when(`window.__locatorFixture.history().length === 3`)
  check('set-adds-at-playhead', (await ui.locators()).some((locator) => locator.timeSec === 20))
  await ui.when(`!!document.querySelector('button[aria-label="Delete locator"]')`)
  check('set-becomes-delete', true)
  await browser('click', ui.button('Delete locator'))
  await ui.when(`window.__locatorFixture.history().length === 4`)
  check('delete-removes-it', !(await ui.locators()).some((locator) => locator.timeSec === 20))
  await ui.when(`!!document.querySelector('button[aria-label="Set locator"]')`)
  check('delete-becomes-set', true)

  // The scrub-area context menu.
  await ui.click(await ui.rulerPoint(8), 'right')
  await ui.when(`!!document.querySelector('[role="menuitem"]')`)
  const items = await ui.read(z.array(z.string()), `[...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent.trim())`)
  check('empty-ruler-menu-only-adds', items.join() === 'Add Locator')
  await ui.click(await ui.menuItemPoint('Add Locator'))
  await ui.when(`window.__locatorFixture.history().length === 5`)
  check('menu-adds-at-clicked-time', (await ui.locators()).some((locator) => Math.abs(locator.timeSec - 8) < 0.05))

  const added = (await ui.locators()).find((locator) => Math.abs(locator.timeSec - 8) < 0.05)
  await ui.click(await ui.markerPoint(added?.id ?? 'missing'), 'right')
  await ui.when(`!!document.querySelector('[role="menuitem"]')`)
  const markerItems = await ui.read(z.array(z.string()), `[...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent.trim())`)
  check('marker-menu-renames-and-deletes', markerItems.join() === 'Rename,Delete')
  await ui.click(await ui.menuItemPoint('Delete'))
  await ui.when(`window.__locatorFixture.history().length === 6`)
  check('menu-deletes', !(await ui.locators()).some((locator) => locator.id === added?.id))
  await browser('eval', 'window.__locatorFixture.undo().then(() => "ok")')
  await ui.when(`!!document.querySelector('[data-locator-id="${added?.id}"]')`)
  check('undo-delete-restores', (await ui.locators()).some((locator) => locator.id === added?.id))

  await ui.click(await ui.markerPoint(added?.id ?? 'missing'), 'right')
  await ui.when(`!!document.querySelector('[role="menuitem"]')`)
  await ui.click(await ui.menuItemPoint('Rename'))
  await ui.when(`document.activeElement === document.querySelector('[aria-label="Locator name"]')`)
  check('menu-rename-opens-input', true)
  await browser('press', 'Escape')

  return results
}

const viewer = async (ui: Session) => {
  const results: Record<string, boolean> = {}
  await ui.mount('cloud', true)
  await ui.when(`!!document.querySelector('[data-locator-id="locator-verse"]')`)
  const ruler = await ui.boxOf(ui.ruler)

  await ui.click(await ui.markerPoint('locator-chorus'))
  results['viewer-can-still-locate'] = await ui.playhead() === 6
  await ui.drag(await ui.markerPoint('locator-verse'), { x: ruler.x + 404, y: ruler.y + ruler.height - 6 })
  results['viewer-drag-edits-nothing'] = (await ui.locators()).find((locator) => locator.id === 'locator-verse')?.timeSec === 2 && (await ui.history()).length === 0
  results['viewer-set-disabled'] = await ui.disabled(ui.button('Delete locator'))
  await ui.click(await ui.markerPoint('locator-verse'))
  results['viewer-set-disabled-off-a-locator'] = await ui.disabled(ui.button('Set locator'))
  await ui.click(await ui.markerPoint('locator-verse'), 'right')
  const open = await ui.read(z.boolean(), `!!document.querySelector('[role="menuitem"]')`)
  const enabled = open ? await ui.read(z.array(z.boolean()), `[...document.querySelectorAll('[role="menuitem"]')].map((item) => !item.hasAttribute('data-disabled') && item.getAttribute('aria-disabled') !== 'true')`) : []
  results['viewer-menu-items-disabled'] = enabled.every((item) => !item)
  await ui.click({ x: ruler.x + 900, y: ruler.y + 4 })
  results['viewer-no-rename-input'] = !(await ui.exists('[aria-label="Locator name"]'))
  results['viewer-history-empty'] = (await ui.history()).length === 0

  return results
}

test('locators render, locate, drag, rename, set, delete, jump and undo through real input on local and cloud projects', async () => {
  const outcome: Record<string, boolean> = {}

  await runBrowserFixture(new URL('./locators.browser-runtime.tsx', import.meta.url), {
    styled: true,
    interact: async (browser) => {
      const ui = session(browser)
      Object.assign(outcome, await exercise(browser, ui, 'local'), await exercise(browser, ui, 'cloud'), await viewer(ui))
      await browser('eval', `window.__browserFixtureResults = ${JSON.stringify(outcome)}`)
    },
  })

  expect(Object.entries(outcome).filter(([, ok]) => !ok).map(([name]) => name)).toEqual([])
  expect(Object.keys(outcome).length).toBeGreaterThan(50)
}, 300_000)
