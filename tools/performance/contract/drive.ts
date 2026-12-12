// Page-level actions shared by the web and macOS drivers. All of them run over a CDP session that the caller closes before
// any memory or CPU window.
import { z } from "zod"
import { evaluate, type Cdp } from "../profile/cdp"

export const waitUntil = async (cdp: Cdp, expression: string, timeoutMs = 60_000) => {
  const startedAt = performance.now()

  for (;;) {
    const value = await evaluate(cdp, expression).catch(() => null)

    if (value) return value

    if (performance.now() - startedAt > timeoutMs) throw new Error(`Timed out waiting for ${expression.slice(0, 120)}`)
    await Bun.sleep(50)
  }
}

const importInput = "input[accept='.dawproject,application/vnd.dawproject,application/zip']"
const clickButton = (label: string) => `[...document.querySelectorAll('button')].find((e)=>e.textContent?.trim()===${JSON.stringify(label)})?.click()`
const projectIdInUrl = "new URL(location.href).searchParams.get('projectId')"

export const countsMatch = (tracks: number, clips: number) =>
  `document.querySelectorAll('[aria-label^="Select track "]').length===${tracks} && document.querySelectorAll('[title$=" Clip"]').length===${clips}`

// The New project button can render before its handler is attached; click until the editor mounts.
export const importFixture = async (cdp: Cdp, input: { archivePath: string; tracks: number; clips: number }) => {
  await waitUntil(cdp, "[...document.querySelectorAll('button')].some((e)=>e.textContent?.trim()==='New project')")
  const startedAt = performance.now()

  while (!(await evaluate(cdp, `${projectIdInUrl} !== null && document.querySelector('[data-timeline-ruler="1"]') !== null`))) {
    if (performance.now() - startedAt > 60_000) throw new Error("The editor never mounted after New project.")
    await evaluate(cdp, clickButton("New project"))
    await Bun.sleep(250)
  }

  const starterId = z.string().parse(await evaluate(cdp, projectIdInUrl))
  await Bun.sleep(1500)
  await cdp.send("DOM.enable")
  const { root } = await cdp.send("DOM.getDocument", { depth: 1 })
  const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: importInput })
  await cdp.send("DOM.setFileInputFiles", { nodeId, files: [input.archivePath] })

  await waitUntil(cdp, `(()=>{const id=${projectIdInUrl};return id && id!==${JSON.stringify(starterId)} && ${countsMatch(input.tracks, input.clips)}})()`, 180_000)
  await Bun.sleep(3000)

  return z.string().parse(await evaluate(cdp, projectIdInUrl))
}

export const openProjectByName = (cdp: Cdp, name: string) => evaluate(cdp, `(()=>{const button=[...document.querySelectorAll('button')].find((b)=>b.querySelector('div[title]')?.getAttribute('title')===${JSON.stringify(name)});if(!button)return false;button.click();return true})()`)

export const waitForProjectRow = (cdp: Cdp, name: string) => waitUntil(cdp, `[...document.querySelectorAll('button')].some((b)=>b.querySelector('div[title]')?.getAttribute('title')===${JSON.stringify(name)})`)

export const waitForLoadedProject = (cdp: Cdp, input: { tracks: number; clips: number }) =>
  waitUntil(cdp, `${countsMatch(input.tracks, input.clips)} && document.querySelector("button[aria-label='Play']") !== null`, 120_000)

// Presses Play inside the page the moment the opened project is complete, so no harness polling enters the timing. A browser needs
// a Play press before audio can start; the paused project alone never reaches ready-to-play.
export const armAutoPlay = (cdp: Cdp, input: { tracks: number; clips: number }) => evaluate(cdp, `(()=>{let clicked=false;const check=()=>{if(clicked)return;const play=document.querySelector("button[aria-label='Play']");if(!play||!(${countsMatch(input.tracks, input.clips)}))return;clicked=true;observer.disconnect();play.click()};const observer=new MutationObserver(check);observer.observe(document,{childList:true,subtree:true,attributes:true});return true})()`)

export const clickPlay = (cdp: Cdp) => evaluate(cdp, "document.querySelector(\"button[aria-label='Play']\")?.click()")

export const waitForPlaying = (cdp: Cdp) => waitUntil(cdp, "document.querySelector(\"button[aria-label='Pause']\") !== null", 60_000)

const markSchema = z.array(z.object({ name: z.string(), startTime: z.number(), epochMs: z.number() }))

// performance.mark entries with their wall-clock time (timeOrigin + startTime), so a main-process stamp can be compared with them.
export const readMarks = async (cdp: Cdp) => markSchema.parse(await evaluate(cdp, "performance.getEntriesByType('mark').filter((m)=>m.name.startsWith('daw:')).map((m)=>({name:m.name,startTime:m.startTime,epochMs:performance.timeOrigin+m.startTime}))"))

export const marksNamed = (marks: z.infer<typeof markSchema>, name: string) => marks.filter((mark) => mark.name === name)

// Adds ValhallaSupermassive to track 1 through the Effects browser, the same way the existing 30-track DSP harness does it.
export const addValhallaSupermassive = async (cdp: Cdp, firstTrackLabel: string) => {
  await evaluate(cdp, "(()=>{const url=new URL(location.href);url.searchParams.set('dashboard','plugins');history.pushState(null,'',url);window.dispatchEvent(new PopStateEvent('popstate'));return true})()")
  await waitUntil(cdp, "document.body.textContent?.includes('VST3 Plug-ins')", 30_000)
  await evaluate(cdp, "document.querySelector('input[type=checkbox]')?.click()")
  await waitUntil(cdp, "(()=>{const row=[...document.querySelectorAll('[role=\"dialog\"] *')].find((e)=>e.textContent?.trim()==='Catalog scan');return row?.parentElement?.textContent?.match(/[1-9]\\d* VST3 bundles? discovered/)})()", 90_000)
  // Discovery alone lists the bundle without classes; the rescan after the trust acknowledgement runs the scanner.
  await evaluate(cdp, "[...document.querySelectorAll('button')].find((b)=>b.textContent?.trim()==='Rescan')?.click()")
  await waitUntil(cdp, "window.dawDesktop.pluginCatalog.read().then((reply)=>reply.ok && reply.catalog.entries.some((entry)=>entry.scanHealth==='scanned'))", 90_000)
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 })
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 })
  await waitUntil(cdp, "document.querySelector('[data-timeline-left-browser=\"1\"]') !== null", 30_000)
  await evaluate(cdp, `document.querySelector(${JSON.stringify(`button[aria-label="${firstTrackLabel}"]`)})?.click()`)
  await evaluate(cdp, "[...document.querySelectorAll('[data-timeline-left-browser=\"1\"] button')].find((button)=>button.textContent?.trim()==='Effects')?.click()")
  await evaluate(cdp, `document.querySelector('[data-timeline-left-browser="1"] input[type=search]').focus()`)
  await cdp.send("Input.insertText", { text: "ValhallaSupermassive" })
  const row = "[...document.querySelectorAll('[data-timeline-left-browser=\"1\"] button')].find((b)=>b.textContent?.trim()==='ValhallaSupermassive')"
  await waitUntil(cdp, `(()=>{const row=${row};return row && !row.disabled})()`, 90_000)
  await evaluate(cdp, `${row}.click()`)
  await waitUntil(cdp, `${row}?.getAttribute('aria-description')?.includes('Enabled · Preflight passed')`, 90_000)
}
