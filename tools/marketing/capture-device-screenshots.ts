// Captures the default state of every device panel on the running /devices page into public/devices/<kind>.png.
// Usage: bun tools/marketing/capture-device-screenshots.ts [devServerUrl]   (default http://localhost:3000)
import { mkdir } from 'node:fs/promises'
import { agentBrowser } from '../../src/test-support/agent-browser'

const kinds = [
  'utility', 'eq', 'autofilter', 'gate', 'compressor', 'saturator', 'limiter', 'lofi', 'chorus', 'flanger', 'phaser', 'tremolo', 'autopan',
  'ensemble', 'delay', 'reverb', 'spectral', 'spectrum', 'synth', 'sampler', 'drum-rack', 'granular', 'arpeggiator',
]

const baseUrl = process.argv[2] ?? 'http://localhost:3000'
const outputDirectory = `${process.cwd()}/public/devices`
const browser = agentBrowser('device-screenshots', { timeoutMs: 60_000 })

// A script click, not a pointer click: lazily loaded thumbnails shift the rows, so pointer coordinates go stale.
// Two animation frames after it: the panel is mounted and laid out before it is photographed.
const toggle = (kind: string) => `(async () => { document.querySelector('article#${kind} > button').click(); await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))); return true })()`

await mkdir(outputDirectory, { recursive: true })

try {
  // The viewport is taller than the page, so it never scrolls: element screenshots are cropped from the unscrolled page.
  await browser('set', 'viewport', '1600', '6000', '2')
  await browser('set', 'media', 'dark')
  await browser('open', `${baseUrl}/devices`)
  await browser('wait', 'article#utility')

  for (const kind of kinds) {
    const panel = `[data-device-playground="${kind}"]`

    await browser('eval', toggle(kind))
    await browser('wait', panel)
    await browser('screenshot', panel, `${outputDirectory}/${kind}.png`)
    await browser('eval', toggle(kind))
    console.log(`Captured ${kind}`)
  }
} finally {
  await browser('close')
}
