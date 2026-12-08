// Captures the images the /about page shows into public/about/*.webp, from signed-in sessions on a cloud demo project.
// Usage: bun tools/marketing/capture-about-screenshots.ts <baseUrl> <projectId> <ownerStatePath> [guestStatePath]
//   Each state is an agent-browser storage state. The owner owns the project. The guest is a second account: the owner's
//   share link gives it access, and its chat reply is what the collaboration image shows. Without a guest state the chat
//   shows only the owner's messages and the Members list stays empty.
// Column images are at most 640 px wide: the page shows them in a 320 px column at device pixel ratio 2. Also writes og.jpg
// (1200x630, the top of the hero) for the link previews in index.html: they need JPEG or PNG, not WebP.
// Needs ffmpeg and cwebp. Build the demo project with tools/marketing/about-demo-project.ts (File > Import .dawproject, then Move to cloud).
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { agentBrowser } from '../../src/test-support/agent-browser'

const [baseUrl, projectId, ownerStatePath, guestStatePath] = process.argv.slice(2)

if (!baseUrl || !projectId || !ownerStatePath) throw new Error('Usage: bun tools/marketing/capture-about-screenshots.ts <baseUrl> <projectId> <ownerStatePath> [guestStatePath]')

const outputDirectory = process.cwd() + '/public/about'
const scratch = await mkdtemp(tmpdir() + '/about-shots-')
const browser = agentBrowser('about-screenshots', { timeoutMs: 60_000 })
const guest = agentBrowser('about-screenshots-guest', { timeoutMs: 60_000 })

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

type Browser = typeof browser

// Script clicks and DOM lookups: pointer coordinates go stale when panels reflow, so rows are found by their text.
const click = (label: string, session: Browser = browser) => session('eval', '(() => { const match = [...document.querySelectorAll("button")].find((button) => button.textContent.trim().toLowerCase() === ' + JSON.stringify(label.toLowerCase()) + '); if (!match) throw new Error("No button " + ' + JSON.stringify(label) + '); match.click(); return true })()')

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

const tracksLoaded = '["Drums", "Bass", "Keys", "Lead", "Pluck", "Texture", "A Reverb"].every((name) => document.body.innerText.includes(name))'

const openProject = async () => {
  await browser('open', projectUrl)
  await browser('wait', '--fn', tracksLoaded)
  await viewMenu('Zoom to Fit')
  await settle()
}

// Left edge of the arrangement and the width of one bar once zoomed to fit the 16 bars of the song.
const arrangementLeft = 281
const barWidth = 53.2

// The CSS-pixel box of the first leaf element with this text, below minTop and right of minLeft.
const boxOf = async (text: string, region: { minLeft?: number; maxTop?: number } = {}): Promise<Crop> => JSON.parse(JSON.parse(await browser('eval', 'JSON.stringify((() => { const match = [...document.querySelectorAll("*")].find((element) => element.children.length === 0 && element.textContent.trim() === ' + JSON.stringify(text) + ' && element.getBoundingClientRect().left >= ' + (region.minLeft ?? 0) + ' && element.getBoundingClientRect().top <= ' + (region.maxTop ?? 99999) + '); if (!match) throw new Error("No text " + ' + JSON.stringify(text) + '); const box = match.getBoundingClientRect(); return { x: box.left, y: box.top, width: box.width, height: box.height } })())')))

// A device panel is the touch-none ancestor of its title, which is found inside the device chain so the browser list is skipped.
const boxOfDevice = async (title: string): Promise<Crop> => JSON.parse(JSON.parse(await browser('eval', 'JSON.stringify((() => { const match = [...document.querySelectorAll(".device-chain-scroll *")].find((element) => element.children.length === 0 && element.textContent.trim() === ' + JSON.stringify(title) + '); const box = match.closest(".touch-none").getBoundingClientRect(); return { x: box.left, y: box.top, width: box.width, height: box.height } })())')))

const boxOfSelector = async (selector: string): Promise<Crop> => JSON.parse(JSON.parse(await browser('eval', 'JSON.stringify((() => { const box = document.querySelector(' + JSON.stringify(selector) + ').getBoundingClientRect(); return { x: box.left, y: box.top, width: box.width, height: box.height } })())')))

// The note editor scrolls vertically over all 128 pitches; this puts pitch 72 at its top edge.
const scrollMidiEditor = () => browser('eval', '(() => { const editor = [...document.querySelectorAll("div.overflow-y-auto")].find((element) => element.scrollHeight > 1500); editor.scrollTop = (127 - 72) * (editor.scrollHeight / 128); return true })()')

// The browser's own clipboard write is captured instead, so the share link can be handed to the guest session.
const captureClipboard = () => browser('eval', '(() => { window.__copied = ""; Object.defineProperty(navigator, "clipboard", { value: { writeText: (text) => { window.__copied = text; return Promise.resolve() } }, configurable: true }); return true })()')

const copyShareLink = async () => {
  await captureClipboard()
  // The button shows before the session and project role load, and is disabled until then.
  await browser('wait', '--fn', '[...document.querySelectorAll("button")].some((button) => button.textContent.trim() === "Copy share link" && !button.disabled)')
  await click('copy share link')
  await browser('wait', '--text', 'Copied')
}

const dashboardUrl = projectUrl + '&dashboard=projects'

// The owner copies the share link from the project settings; the guest opens it, which accepts the invite and opens the project.
const inviteGuest = async () => {
  await browser('open', dashboardUrl)
  await browser('wait', '--text', 'Copy share link')
  await copyShareLink()
  const shareUrl: string = JSON.parse(await browser('eval', 'window.__copied'))

  await guest('open', shareUrl)
  await guest('wait', '--fn', tracksLoaded)
}

const guestReply = 'Opened your link, the pluck sounds great with the extra reverb.'

// The guest answers in the project chat once; an earlier run's reply stays in the history, so a rerun does not repeat it.
const guestChat = async () => {
  await guest('open', projectUrl)
  await guest('wait', '--fn', tracksLoaded)
  await click('room chat', guest)
  await guest('wait', 'textarea')
  await guest('wait', '--text', 'Drop the Lead in')

  if (await guest('eval', 'document.body.innerText.includes(' + JSON.stringify(guestReply) + ')') === 'true') return

  await guest('click', 'textarea')
  await guest('type', 'textarea', guestReply)
  await guest('key', 'Enter')
  await guest('wait', '--text', guestReply)
}

await mkdir(outputDirectory, { recursive: true })

try {
  // The state loads when the browser launches, so it comes first; the viewport applies to the launched browser.
  await browser('--state', ownerStatePath, 'open', 'about:blank')
  await browser('set', 'viewport', String(viewport.width), String(viewport.height), '2')
  await browser('set', 'media', 'dark')

  if (guestStatePath) {
    await guest('--state', guestStatePath, 'open', 'about:blank')
    await guest('set', 'viewport', String(viewport.width), String(viewport.height), '2')
    await guest('set', 'media', 'dark')
  }

  await openProject()

  // Keys is selected, so the bottom panel shows its Synth and EQ.
  const keysY = (await boxOf('Keys', { minLeft: 1000 })).y + 12
  await clickPoint(arrangementLeft + barWidth * 0.5, keysY)
  await click('effects')
  await settle()
  const hero = await shot('hero')
  await writeImage('hero', [{ shot: hero, crop: { x: 0, y: 0, width: viewport.width, height: viewport.height } }], { quality: 80, maxWidth: 2400 })

  await run('ffmpeg', '-y', '-loglevel', 'error', '-i', hero, '-vf', 'crop=' + viewport.width * 2 + ':' + Math.round(viewport.width * 2 * 630 / 1200) + ':0:0,scale=1200:630:flags=lanczos', '-q:v', '3', outputDirectory + '/og.jpg')

  // Effects: the EQ Eight and Delay of the Keys chain, one above the other. A device is wider than the 320 px column, so each
  // crop keeps its header and its left controls; together they are about as tall as the card, so the card shows both. Scrolling the chain puts both on screen at once.
  await browser('eval', '(() => { [...document.querySelectorAll("*")].find((element) => element.children.length === 0 && element.textContent.trim() === "Effects" && element.getBoundingClientRect().top < 120).click(); return true })()')
  await settle()
  await browser('eval', '(() => { document.querySelector(".device-chain-scroll").scrollLeft += ' + ((await boxOfDevice('EQ Eight')).x - 4) + '; return true })()')
  await settle()
  const effects = await shot('effects')
  const [eq, delay] = await Promise.all([boxOfDevice('EQ Eight'), boxOfDevice('Delay')])
  await writeImage('effects', [
    { shot: effects, crop: { x: eq.x, y: eq.y, width: 320, height: 215 } },
    { shot: effects, crop: { x: delay.x, y: delay.y, width: 320, height: 145 } },
  ], { quality: 82, maxWidth: 640 })

  // Browser and desktop: the left edge of the whole app. The device browser lists the built-in effects beside the first clips
  // of the arrangement, over the open device chain of the Drums track (a Drum Rack with its Compressor); none of it needs a
  // plug-in. A cloud project cannot hold a VST3 (moving it to the cloud is refused) and the browser only labels tracks of
  // local projects "Desktop only", so that label cannot be photographed from the demo project.
  await clickPoint(arrangementLeft + barWidth * 0.5, (await boxOf('Drums', { minLeft: 1000 })).y + 12)
  await click('effects')
  await settle()
  const overview = await shot('overview')
  const chain = await boxOfSelector('.device-chain-scroll')
  await writeImage('desktop', [
    { shot: overview, crop: { x: 0, y: 0, width: 320, height: 285 } },
    { shot: overview, crop: { x: 0, y: chain.y, width: 320, height: 100 } },
  ], { quality: 82, maxWidth: 640 })

  // Clips and the loop brace: bars 1 to 6 of the arrangement.
  await clickPoint(arrangementLeft + barWidth * 12, (await boxOf('Lead', { minLeft: 1000 })).y + 12)
  await settle()
  const clips = await shot('clips')
  await writeImage('clips', [{ shot: clips, crop: { x: arrangementLeft - 1, y: 36, width: 320, height: 576 } }], { quality: 82, maxWidth: 640 })

  // The Synth of the Keys track over its MIDI notes. The note editor is tall so the card's column stays filled when a taller
  // neighbour stretches it.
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
    { shot: synth, crop: { x: 0, y: synthTop - 8, width: 330, height: 200 } },
    { shot: notes, crop: { x: 0, y: editorTop - 6, width: 330, height: 350 } },
  ], { quality: 82, maxWidth: 640 })

  // Collaboration: the project chat, with the guest's reply beside the owner's messages.
  if (guestStatePath) {
    await inviteGuest()
    await guestChat()
  }

  await openProject()
  await click('room chat')
  await browser('wait', 'textarea')
  // The demo project's chat history loads after the panel opens; photograph it with its messages.
  await browser('wait', '--text', guestStatePath ? guestReply : 'Drop the Lead in')
  await settle()
  const collaboration = await shot('collaboration')
  const chat = await boxOfSelector('div.fixed.z-50')
  await writeImage('collaboration', [{ shot: collaboration, crop: { x: chat.x, y: chat.y, width: chat.width, height: chat.height } }], { quality: 82, maxWidth: 640 })

  // Cloud projects: the project settings with the Copy share link button and its members, above the project list. At this
  // width the settings column fits without clipping its buttons. The crop is taller than the card's column so object-cover
  // trims its bottom, never its sides.
  await browser('set', 'viewport', '780', '1000', '2')
  await browser('open', dashboardUrl)
  await browser('wait', '--text', 'Copy share link')

  if (guestStatePath) await browser('wait', '--text', 'Remove')

  // A member row names the guest by its display name, above its role; blur it so the image does not publish it.
  await browser('eval', '(() => { const name = [...document.querySelectorAll("div")].find((element) => element.children.length === 0 && /^(editor|viewer)$/.test(element.nextElementSibling?.textContent.trim() ?? "")); if (name) name.style.filter = "blur(6px)"; return true })()')
  await settle()
  const dashboard = await shot('projects')
  const settings = await boxOf('Project settings')
  const dialog = await boxOfSelector('[role=dialog]')
  const left = settings.x - 12
  const top = settings.y - 14
  await writeImage('projects', [{ shot: dashboard, crop: { x: left, y: top, width: dialog.x + dialog.width - left, height: dialog.y + dialog.height - top } }], { quality: 82, maxWidth: 640 })
} finally {
  await browser('close')

  if (guestStatePath) await guest('close')
  await rm(scratch, { recursive: true, force: true })
}
