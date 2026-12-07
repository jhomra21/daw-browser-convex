// Captures the images the /about page shows into public/about/*.webp, from a signed-in session on a cloud demo project.
// Usage: bun tools/marketing/capture-about-screenshots.ts <baseUrl> <projectId> [authStatePath]
//   authStatePath is an agent-browser storage state of a signed-in user that can open the project.
// Also writes og.jpg (1200x630, the top of the hero) for the link previews in index.html: they need JPEG or PNG, not WebP.
// Needs ffmpeg and cwebp. Build the demo project with tools/marketing/about-demo-project.ts (File > Import .dawproject, then Move to cloud).
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { agentBrowser } from '../../src/test-support/agent-browser'

const [baseUrl, projectId, authStatePath] = process.argv.slice(2)

if (!baseUrl || !projectId) throw new Error('Usage: bun tools/marketing/capture-about-screenshots.ts <baseUrl> <projectId> [authStatePath]')

const outputDirectory = process.cwd() + '/public/about'
const scratch = await mkdtemp(tmpdir() + '/about-shots-')
const browser = agentBrowser('about-screenshots', { timeoutMs: 60_000 })

// A viewport CSS size; screenshots are device pixel ratio 2, so every crop below is in CSS pixels.
const viewport = { width: 1600, height: 1250 }
const projectUrl = baseUrl + '/?projectId=' + encodeURIComponent(projectId)

const run = async (...command: string[]) => {
  const child = Bun.spawn(command, { stdout: 'pipe', stderr: 'pipe' })
  const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()])

  if (await child.exited !== 0) throw new Error(command[0] + ' failed: ' + (stderr || stdout))
}

type Crop = { x: number; y: number; width: number; height: number }

// Crops a CSS-pixel region of a 2x screenshot. Stacked regions share one width and are joined top to bottom.
const writeImage = async (name: string, sources: { shot: string; crop: Crop }[], options: { quality: number; maxWidth?: number }) => {
  const filters = sources.map(({ crop }, index) => '[' + index + ':v]crop=' + crop.width * 2 + ':' + crop.height * 2 + ':' + crop.x * 2 + ':' + crop.y * 2 + '[c' + index + ']').join(';')
  const stacked = sources.length > 1 ? filters + ';' + sources.map((_, index) => '[c' + index + ']').join('') + 'vstack=inputs=' + sources.length + '[out]' : filters.replace('[c0]', '[out]')
  const scaled = options.maxWidth ? stacked + ';[out]scale=\'min(' + options.maxWidth + ',iw)\':-2:flags=lanczos[final]' : stacked.replace(/\[out\]$/, '[final]')
  const png = scratch + '/' + name + '.png'

  await run('ffmpeg', '-y', '-loglevel', 'error', ...sources.flatMap(({ shot }) => ['-i', shot]), '-filter_complex', scaled, '-map', '[final]', '-frames:v', '1', png)
  await run('cwebp', '-quiet', '-q', String(options.quality), '-m', '6', '-sharp_yuv', png, '-o', outputDirectory + '/' + name + '.webp')
  console.log('Captured ' + name)
}

const shot = async (name: string) => {
  const path = scratch + '/' + name + '-full.png'
  await browser('screenshot', path)

  return path
}

// Script clicks and DOM lookups: pointer coordinates go stale when panels reflow, so rows are found by their text.
const click = (label: string) => browser('eval', '(() => { const match = [...document.querySelectorAll("button")].find((button) => button.textContent.trim().toLowerCase() === ' + JSON.stringify(label.toLowerCase()) + '); if (!match) throw new Error("No button " + ' + JSON.stringify(label) + '); match.click(); return true })()')

const settle = () => browser('eval', 'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))')

const clickPoint = async (x: number, y: number) => {
  await browser('mouse', 'move', String(Math.round(x)), String(Math.round(y)))
  await browser('mouse', 'down')
  await browser('mouse', 'up')
}

const viewMenu = async (item: string) => {
  await browser('find', 'role', 'menuitem', 'click', '--name', 'View')
  await browser('find', 'text', item, 'click')
}

const openProject = async () => {
  await browser('open', projectUrl)
  await browser('wait', '--fn', '["Drums", "Bass", "Keys", "Lead", "Pluck", "Texture", "A Reverb"].every((name) => document.body.innerText.includes(name))')
  await viewMenu('Zoom to Fit')
  await settle()
}

// Left edge of the arrangement and the width of one bar once zoomed to fit the 16 bars of the song.
const arrangementLeft = 281
const barWidth = 53.2

// The CSS-pixel box of the first leaf element with this text, below minTop and right of minLeft.
const boxOf = async (text: string, region: { minLeft?: number; maxTop?: number } = {}): Promise<Crop> => JSON.parse(JSON.parse(await browser('eval', 'JSON.stringify((() => { const match = [...document.querySelectorAll("*")].find((element) => element.children.length === 0 && element.textContent.trim() === ' + JSON.stringify(text) + ' && element.getBoundingClientRect().left >= ' + (region.minLeft ?? 0) + ' && element.getBoundingClientRect().top <= ' + (region.maxTop ?? 99999) + '); if (!match) throw new Error("No text " + ' + JSON.stringify(text) + '); const box = match.getBoundingClientRect(); return { x: box.left, y: box.top, width: box.width, height: box.height } })())')))

const dialogBox = async (): Promise<Crop> => JSON.parse(JSON.parse(await browser('eval', 'JSON.stringify((() => { const box = document.querySelector("[role=dialog]").getBoundingClientRect(); return { x: box.left, y: box.top, width: box.width, height: box.height } })())')))

// The note editor scrolls vertically over all 128 pitches; this puts pitch 72 at its top edge.
const scrollMidiEditor = () => browser('eval', '(() => { const editor = [...document.querySelectorAll("div.overflow-y-auto")].find((element) => element.scrollHeight > 1500); editor.scrollTop = (127 - 72) * (editor.scrollHeight / 128); return true })()')

await mkdir(outputDirectory, { recursive: true })

try {
  // The state loads when the browser launches, so it comes first; the viewport applies to the launched browser.
  await browser(...(authStatePath ? ['--state', authStatePath] : []), 'open', 'about:blank')
  await browser('set', 'viewport', String(viewport.width), String(viewport.height), '2')
  await browser('set', 'media', 'dark')
  await openProject()

  // Keys is selected, so the bottom panel shows its Synth and EQ.
  const keysY = (await boxOf('Keys', { minLeft: 1000 })).y + 12
  await clickPoint(arrangementLeft + barWidth * 0.5, keysY)
  await click('effects')
  await settle()
  const hero = await shot('hero')
  await writeImage('hero', [{ shot: hero, crop: { x: 0, y: 0, width: viewport.width, height: viewport.height } }], { quality: 80, maxWidth: 2400 })

  await run('ffmpeg', '-y', '-loglevel', 'error', '-i', hero, '-vf', 'crop=' + viewport.width * 2 + ':' + Math.round(viewport.width * 2 * 630 / 1200) + ':0:0,scale=1200:630:flags=lanczos', '-q:v', '3', outputDirectory + '/og.jpg')

  // Clips and the loop brace: bars 1 to 6 of the arrangement.
  await clickPoint(arrangementLeft + barWidth * 12, (await boxOf('Lead', { minLeft: 1000 })).y + 12)
  await settle()
  const clips = await shot('clips')
  await writeImage('clips', [{ shot: clips, crop: { x: arrangementLeft - 1, y: 36, width: 330, height: 576 } }], { quality: 82 })

  // The Synth of the Keys track over its MIDI notes.
  await clickPoint(arrangementLeft + barWidth * 0.5, keysY)
  await click('effects')
  await settle()
  const synth = await shot('synth')
  const synthTop = (await boxOf('Synth', { maxTop: 99999, minLeft: 0 })).y
  await click('clip')
  await scrollMidiEditor()
  await settle()
  const notes = await shot('notes')
  const editorTop = (await boxOf('MIDI Editor')).y

  await writeImage('midi', [
    { shot: synth, crop: { x: 0, y: synthTop - 8, width: 330, height: 290 } },
    { shot: notes, crop: { x: 0, y: editorTop - 6, width: 330, height: 290 } },
  ], { quality: 82 })

  // Collaboration: the project chat over the shared arrangement.
  await click('room chat')
  await browser('wait', 'textarea')
  // The demo project's chat history loads after the panel opens; photograph it with its messages.
  await browser('wait', '--text', 'Drop the Lead in')
  await settle()
  const collaboration = await shot('collaboration')
  const chat = await boxOf('Room Chat', { minLeft: 200 })
  await writeImage('collaboration', [{ shot: collaboration, crop: { x: chat.x - 20, y: chat.y - 140, width: 380, height: 660 } }], { quality: 82 })

  // Browser and desktop: the built-in effects need no plug-ins, so the browser lists them all.
  await openProject()
  await browser('eval', '(() => { [...document.querySelectorAll("*")].find((element) => element.children.length === 0 && element.textContent.trim() === "Effects" && element.getBoundingClientRect().top < 120).click(); return true })()')
  await settle()
  const devices = await shot('devices')
  await writeImage('desktop', [{ shot: devices, crop: { x: 0, y: 28, width: 280, height: 490 } }], { quality: 82 })

  // The cloud projects list, at a narrow viewport so the dashboard is a tall card.
  await browser('set', 'viewport', '640', '1120', '2')
  await browser('open', baseUrl + '/')
  await browser('wait', '--text', 'Cloud projects')
  await settle()
  const dashboard = await shot('projects')
  const dialog = await dialogBox()
  const heading = await boxOf('Open a local project')
  await writeImage('projects', [{ shot: dashboard, crop: { x: heading.x - 24, y: dialog.y, width: dialog.x + dialog.width - heading.x + 24, height: dialog.height } }], { quality: 82 })
} finally {
  await browser('close')
  await rm(scratch, { recursive: true, force: true })
}
