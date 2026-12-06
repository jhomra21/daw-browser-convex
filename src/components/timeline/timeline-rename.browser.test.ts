import { expect, test } from 'bun:test'
import { z } from 'zod'
import { runBrowserFixture } from '~/test-support/browser-fixture-test-support'

type Browser = (...args: string[]) => Promise<string>

const truthSchema = z.object({ tracks: z.array(z.string()), clips: z.array(z.string()), edgeClips: z.array(z.string()), locators: z.array(z.string()) })
const keydownsSchema = z.array(z.object({ key: z.string(), ctrlKey: z.boolean(), defaultPrevented: z.boolean() }))

// Everything below goes through Chromium's real keyboard and mouse; the page is only read, never poked.
const session = (browser: Browser) => {
  const read = async <Schema extends z.ZodType>(schema: Schema, expression: string): Promise<z.infer<Schema>> => (
    schema.parse(JSON.parse(JSON.parse(await browser('eval', `(async () => JSON.stringify(await (${expression})))()`))))
  )

  const soon = (expression: string) => browser('wait', '--fn', expression).then(() => true, () => false)
  const trackInput = 'input[aria-label="Track name"]'
  const clipInput = 'input[aria-label="Clip name"]'
  const locatorInput = 'input[aria-label="Locator name"]'
  const trackName = (name: string) => `button[data-track-name][aria-label$=": ${name}"]`
  const clip = (id: string) => `[data-timeline-clip-id="${id}"]`
  const focused = (selector: string) => soon(`document.activeElement === document.querySelector(${JSON.stringify(selector)})`)
  const absent = (selector: string) => soon(`document.querySelector(${JSON.stringify(selector)}) === null`)
  const anyInput = `input[aria-label="Track name"], input[aria-label="Clip name"], input[aria-label="Locator name"]`

  const center = (selector: string) => read(z.object({ x: z.number(), y: z.number() }), `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)

  const mouse = async (point: { x: number; y: number }, button?: 'right') => {
    await browser('mouse', 'move', String(Math.round(point.x)), String(Math.round(point.y)))
    await browser('mouse', 'down', ...(button ? [button] : []))
    await browser('mouse', 'up', ...(button ? [button] : []))
  }

  return {
    read,
    soon,
    mouse,
    // The header shows a name once the timeline has rebuilt from the stored rows.
    clickTrack: async (name: string) => {
      await browser('wait', trackName(name))
      await browser('click', trackName(name))
    },
    rightClick: async (selector: string) => mouse(await center(selector), 'right'),
    trackInput,
    clipInput,
    locatorInput,
    trackName,
    clip,
    focused,
    absent,
    anyInput,
    truth: () => read(truthSchema, 'window.__renameFixture.truth()'),
    lastKeydown: async () => (await read(keydownsSchema, 'window.__renameFixture.keydowns()')).at(-1),
    keydowns: () => read(keydownsSchema, 'window.__renameFixture.keydowns()'),
    ids: () => read(z.object({ keys: z.string(), drums: z.string(), intro: z.string(), verse: z.string(), blip: z.string(), coda: z.string() }), 'window.__renameFixture.ids'),
    // The arrangement scrolls natively and recentres its runway after a move; moving the scroll position is what dragging its scrollbar does.
    scrollTimeline: async (to: 'start' | 'end') => {
      const area = `document.querySelector('[data-timeline-scroll-viewport]')`
      await browser('wait', '--fn', `${area}.scrollLeft > 1000`)
      await browser('eval', `${area}.scrollLeft = ${to === 'start' ? '0' : `${area}.scrollWidth`}`)
    },
    box: (selector: string) => read(z.object({ width: z.number(), height: z.number() }), `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { width: r.width, height: r.height } })()`),
    count: (selector: string) => read(z.number(), `document.querySelectorAll(${JSON.stringify(selector)}).length`),
    value: (selector: string) => read(z.string(), `document.querySelector(${JSON.stringify(selector)})?.value ?? ''`),
    selection: (selector: string) => read(z.tuple([z.number(), z.number()]), `(() => { const input = document.querySelector(${JSON.stringify(selector)}); return [input.selectionStart, input.selectionEnd] })()`),
    text: (selector: string) => read(z.string(), `document.querySelector(${JSON.stringify(selector)})?.textContent?.trim() ?? ''`),
    menuItems: () => read(z.array(z.string()), `[...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent.trim())`),
    menuRename: () => read(z.object({ x: z.number(), y: z.number() }), `(() => { const item = [...document.querySelectorAll('[role="menuitem"]')].find((entry) => entry.textContent.trim().startsWith('Rename')); const r = item.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`),
  }
}

type Session = ReturnType<typeof session>

const exercise = async (browser: Browser, ui: Session) => {
  const results: Record<string, boolean> = {}
  const check = (name: string, ok: boolean) => { results[name] = ok }
  const ids = await ui.ids()

  const rename = async (selector: string) => {
    await browser('press', 'Control+r')

    return ui.focused(selector)
  }

  // Nothing selected: the key stays the browser's.
  await browser('press', 'Control+r')
  const idle = await ui.lastKeydown()
  check('no-target-does-not-prevent-default', idle?.key === 'r' && idle.ctrlKey && !idle.defaultPrevented)
  check('no-target-opens-no-input', await ui.count(ui.anyInput) === 0)

  // Several clips and nothing else: nothing to rename.
  await browser('press', 'Control+a')
  check('select-all-selected-both-clips', await ui.soon(`document.querySelectorAll('[data-timeline-clip-id][aria-pressed="true"]').length >= 2`))
  await browser('press', 'Control+r')
  check('several-clips-do-not-prevent-default', !(await ui.lastKeydown())?.defaultPrevented)
  check('several-clips-open-no-input', await ui.count(ui.anyInput) === 0)

  // A focused locator marker.
  await browser('click', '[data-locator-id="locator-drop"]')
  check('focused-locator-opens-its-input', await rename(ui.locatorInput))
  check('focused-locator-prevents-default', (await ui.lastKeydown())?.defaultPrevented === true)
  await browser('keyboard', 'type', 'Chorus')
  await browser('press', 'Enter')
  check('locator-rename-persists', await ui.soon(`window.__renameFixture.truth().then((t) => t.locators.join() === 'Chorus')`))
  await browser('press', 'Control+z')
  check('locator-rename-undoes', await ui.soon(`window.__renameFixture.truth().then((t) => t.locators.join() === 'Drop')`))

  // A selected track: the input replaces its name, pre-filled and selected.
  await ui.clickTrack('Keys')
  check('selected-track-opens-its-input', await rename(ui.trackInput))
  check('track-input-prevents-default', (await ui.lastKeydown())?.defaultPrevented === true)
  check('track-input-is-prefilled', await ui.value(ui.trackInput) === 'Keys')
  check('track-input-is-fully-selected', (await ui.selection(ui.trackInput)).join() === '0,4')
  check('track-name-hidden-while-editing', await ui.count(ui.trackName('Keys')) === 0)
  await browser('keyboard', 'type', 'Lead')
  await browser('press', 'Enter')
  check('track-enter-persists', await ui.soon(`window.__renameFixture.truth().then((t) => t.tracks.join() === 'Lead,Drums')`))
  check('track-enter-closes-the-input', await ui.absent(ui.trackInput))
  check('track-header-shows-the-new-name', await ui.soon(`!!document.querySelector('button[data-track-name][aria-label$=": Lead"]')`))

  // Unchanged names write nothing: the next undo is the rename above.
  await ui.clickTrack('Lead')
  await rename(ui.trackInput)
  await browser('press', 'Enter')
  check('unchanged-track-name-closes-the-input', await ui.absent(ui.trackInput))
  await browser('press', 'Control+z')
  check('unchanged-name-left-no-history-entry', await ui.soon(`window.__renameFixture.truth().then((t) => t.tracks.join() === 'Keys,Drums')`))
  await browser('press', 'Control+Shift+z')
  check('track-redo-restores-the-name', await ui.soon(`window.__renameFixture.truth().then((t) => t.tracks.join() === 'Lead,Drums')`))

  // Escape and an empty name keep the old name.
  await ui.clickTrack('Lead')
  await rename(ui.trackInput)
  await browser('keyboard', 'type', 'Nope')
  await browser('press', 'Escape')
  check('track-escape-closes-the-input', await ui.absent(ui.trackInput))
  check('track-escape-keeps-the-name', (await ui.truth()).tracks.join() === 'Lead,Drums')
  await ui.clickTrack('Lead')
  await rename(ui.trackInput)
  await browser('press', 'Backspace')
  await browser('press', 'Enter')
  check('track-empty-closes-the-input', await ui.absent(ui.trackInput))
  check('track-empty-keeps-the-name', (await ui.truth()).tracks.join() === 'Lead,Drums')

  // Keys typed in the input belong to it.
  await ui.clickTrack('Lead')
  await rename(ui.trackInput)
  const before = (await ui.keydowns()).length
  await browser('keyboard', 'type', 'A B')
  const typed = (await ui.keydowns()).slice(before)
  check('space-types-into-the-input', await ui.value(ui.trackInput) === 'A B')
  check('space-is-not-consumed-by-the-timeline', typed.filter((event) => event.key === ' ').every((event) => !event.defaultPrevented))
  check('space-does-not-start-the-transport', await ui.count('button[aria-label="Pause"]') === 0)
  await browser('press', 'Control+r')
  check('rename-key-in-the-input-is-left-alone', !(await ui.lastKeydown())?.defaultPrevented && await ui.count(ui.trackInput) === 1)
  await browser('press', 'Control+a')
  await browser('keyboard', 'type', 'x'.repeat(130))
  check('name-length-is-limited', (await ui.value(ui.trackInput)).length === 120)
  await browser('press', 'Escape')

  // Blur commits.
  await ui.clickTrack('Lead')
  await rename(ui.trackInput)
  await browser('keyboard', 'type', 'Blurred')
  await ui.clickTrack('Drums')
  check('track-blur-commits', await ui.soon(`window.__renameFixture.truth().then((t) => t.tracks.join() === 'Blurred,Drums')`))

  // A selected clip.
  await browser('click', ui.clip(ids.intro))
  check('selected-clip-opens-its-input', await rename(ui.clipInput))
  check('clip-input-is-prefilled-and-selected', await ui.value(ui.clipInput) === 'Intro' && (await ui.selection(ui.clipInput)).join() === '0,5')
  await browser('keyboard', 'type', 'Hook')
  await browser('press', 'Enter')
  check('clip-enter-persists', await ui.soon(`window.__renameFixture.truth().then((t) => t.clips.join() === 'Hook,Verse')`))
  check('clip-label-shows-the-new-name', await ui.soon(`document.querySelector('[data-timeline-clip-id="${ids.intro}"]')?.textContent.includes('Hook')`))
  await browser('press', 'Control+z')
  check('clip-rename-undoes', await ui.soon(`window.__renameFixture.truth().then((t) => t.clips.join() === 'Intro,Verse')`))
  await browser('press', 'Control+Shift+z')
  check('clip-rename-redoes', await ui.soon(`window.__renameFixture.truth().then((t) => t.clips.join() === 'Hook,Verse')`))

  await browser('click', ui.clip(ids.intro))
  await rename(ui.clipInput)
  await browser('keyboard', 'type', 'Nope')
  await browser('press', 'Escape')
  check('clip-escape-cancels', await ui.absent(ui.clipInput) && (await ui.truth()).clips.join() === 'Hook,Verse')
  await browser('click', ui.clip(ids.intro))
  await rename(ui.clipInput)
  await browser('press', 'Backspace')
  await browser('press', 'Enter')
  check('clip-empty-cancels', await ui.absent(ui.clipInput) && (await ui.truth()).clips.join() === 'Hook,Verse')

  // The context menus.
  await ui.rightClick(ui.trackName('Blurred'))
  check('track-menu-has-rename', await ui.soon(`[...document.querySelectorAll('[role="menuitem"]')].some((item) => item.textContent.trim().startsWith('Rename'))`))
  const trackMenu = await ui.menuRename()
  await ui.mouse(trackMenu)
  check('track-menu-rename-opens-the-input', await ui.focused(ui.trackInput))
  await browser('press', 'Escape')

  await ui.rightClick(ui.clip(ids.verse))
  check('clip-menu-has-rename', await ui.soon(`[...document.querySelectorAll('[role="menuitem"]')].some((item) => item.textContent.trim().startsWith('Rename'))`))
  const clipMenu = await ui.menuRename()
  await ui.mouse(clipMenu)
  check('clip-menu-rename-opens-the-input', await ui.focused(ui.clipInput))
  await browser('press', 'Escape')

  // A clip too short to hold its name: the editor still gets room, above the clip, and is the topmost thing under its own centre.
  await browser('click', ui.clip(ids.blip))
  check('short-clip-opens-its-input', await rename(ui.clipInput))
  const shortInput = await ui.box(ui.clipInput)
  check('short-clip-input-is-readable', shortInput.width >= 60)
  check('short-clip-input-is-not-clipped', await ui.read(z.boolean(), `(() => { const input = document.querySelector('${ui.clipInput}'); const r = input.getBoundingClientRect(); return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === input })()`))
  await browser('press', 'Escape')

  // Clicking inside a clip's input places the caret and leaves the selection alone.
  await browser('click', ui.clip(ids.intro))
  await browser('press', 'Control+a')
  const selectedBefore = await ui.count('[data-timeline-clip-id][aria-pressed="true"]')
  await ui.rightClick(ui.clip(ids.verse))
  await ui.mouse(await ui.menuRename())
  check('menu-rename-opens-the-input-with-several-selected', await ui.focused(ui.clipInput))
  await browser('click', ui.clipInput)
  check('click-in-the-input-keeps-the-selection', await ui.count('[data-timeline-clip-id][aria-pressed="true"]') === selectedBefore && selectedBefore >= 2)
  await browser('press', 'Escape')

  // A selected clip scrolled out of the render range is brought back into view before its editor opens.
  await browser('click', ui.clip(ids.verse))
  await browser('press', 'Alt+ArrowRight')
  check('navigation-reveals-the-far-clip', await ui.soon(`!!document.querySelector('${ui.clip(ids.coda)}')`))
  await ui.scrollTimeline('start')
  check('far-clip-scrolled-out-of-the-render-range', await ui.absent(ui.clip(ids.coda)))
  await browser('press', 'Control+r')
  check('rename-reveals-an-unrendered-clip', await ui.soon(`!!document.querySelector('${ui.clip(ids.coda)}')`))
  check('rename-opens-the-revealed-clips-input', await ui.focused(ui.clipInput))
  check('rename-of-an-unrendered-clip-prevents-default', (await ui.lastKeydown())?.defaultPrevented === true)

  // An editor whose clip scrolls away is cancelled, so the clip never comes back with a stale editor.
  await ui.scrollTimeline('start')
  check('scrolled-away-clip-closes-its-input', await ui.absent(ui.clipInput) && await ui.absent(ui.clip(ids.coda)))
  await ui.scrollTimeline('end')
  check('clip-comes-back-without-an-editor', await ui.soon(`!!document.querySelector('${ui.clip(ids.coda)}')`) && await ui.count(ui.clipInput) === 0)
  check('scrolled-away-edit-saved-nothing', (await ui.truth()).edgeClips.join() === 'Blip,Coda')

  return results
}

test('Cmd/Ctrl+R renames the selected clip, locator or track through real keys, with undo and redo', async () => {
  const outcome: Record<string, boolean> = {}

  await runBrowserFixture(new URL('./timeline-rename.browser-runtime.tsx', import.meta.url), {
    styled: true,
    // The real Timeline starts the audio engine on the first key, which needs the served WASM core.
    served: true,
    viewport: { width: 1400, height: 1000 },
    interact: async (browser) => {
      Object.assign(outcome, await exercise(browser, session(browser)))
      await browser('eval', `window.__browserFixtureResults = ${JSON.stringify(outcome)}`)
    },
  })

  expect(Object.entries(outcome).filter(([, ok]) => !ok).map(([name]) => name)).toEqual([])
  expect(Object.keys(outcome).length).toBeGreaterThan(40)
}, 300_000)
