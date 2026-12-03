// E2E for /devices against a running dev server or preview.
// Usage: bun tools/marketing/devices-e2e.ts [url]   (default http://localhost:3000)  Artifacts: /tmp/devices-e2e/
//
// Failure modes this run is built to catch, listed before the code:
//  1. A thumbnail 404s or never decodes (a device was added to the page without a screenshot, or the capture was skipped).
//  2. A row is missing: fewer or more than the 23 built-in devices the page promises.
//  3. A row expands but the guide lacks one of its three parts (What it does, When to use it, How to use it).
//  4. A row expands but the panel never mounts, or mounts empty (a panel that needs an audio engine or a provider and throws).
//  5. The panel mounts but is inert: a control changes nothing, so the "try it" promise is false.
//  6. Collapsing and reopening a row leaves a stale or doubled panel.
//  7. A page error or console error is raised while any row opens or any control is used.
//  8. A panel wider than the page breaks the page layout instead of scrolling inside its own container (checked at 390 px).
import { mkdir, writeFile } from 'node:fs/promises'
import { agentBrowser } from '../../src/test-support/agent-browser'

const baseUrl = process.argv[2] ?? 'http://localhost:3000'
const artifacts = '/tmp/devices-e2e'
const browser = agentBrowser('devices-e2e', { timeoutMs: 60_000 })
const failures: string[] = []
const expected = 23
const parts = ['What it does', 'When to use it', 'How to use it']

// Every probe returns JSON.stringify(...); agent-browser prints that string JSON-encoded again, so it is decoded twice.
const evaluate = async (script: string) => JSON.parse(JSON.parse(await browser('eval', script)))

const frames = 'await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))'

// Controls without a slider are exercised through one named button; the panel text must change.
const buttonFallback = new Map([['spectrum', 'Spectrogram'], ['sampler', 'Simpler']])

await mkdir(artifacts, { recursive: true })

try {
  await browser('set', 'viewport', '1440', '2000', '1')
  await browser('set', 'media', 'dark')
  await browser('open', `${baseUrl}/devices`)
  await browser('wait', 'article#utility')

  const rows = await evaluate(`(async () => JSON.stringify([...document.querySelectorAll('article[id]')].map((row) => {
    const image = row.querySelector('img')
    return { id: row.id, loaded: Boolean(image && image.complete && image.naturalWidth > 0) }
  })))()`)

  // Lazy thumbnails below the fold are not decoded yet: scroll each into view, then read again.
  const decoded = await evaluate(`(async () => {
    const out = []
    for (const row of document.querySelectorAll('article[id]')) {
      const image = row.querySelector('img')
      image.loading = 'eager'
      image.scrollIntoView()
      await image.decode().catch(() => {})
      out.push({ id: row.id, loaded: image.complete && image.naturalWidth > 0 })
    }
    return JSON.stringify(out)
  })()`)

  if (rows.length !== expected) failures.push(`expected ${expected} rows, found ${rows.length}`)

  for (const row of decoded) if (!row.loaded) failures.push(`${row.id}: thumbnail did not load`)

  const results: Record<string, { mounted: { panels: number; controls: number }; change: { kind: string; label?: string; before?: string; after?: string; changed?: boolean } | undefined }> = {}

  for (const { id } of rows) {
    const probe = `(async () => {
      const row = document.getElementById('${id}')
      const toggle = row.querySelector(':scope > button')
      toggle.click()
      ${frames}
      const details = row.querySelector('[data-device-details]')
      const playground = row.querySelector('[data-device-playground]')
      const text = details ? details.innerText : ''
      return JSON.stringify({
        parts: ${JSON.stringify(parts)}.map((part) => text.includes(part) || text.toUpperCase().includes(part.toUpperCase())),
        panels: row.querySelectorAll('[data-device-playground]').length,
        controls: playground ? playground.querySelectorAll('button, [role=slider], select, input').length : 0,
      })
    })()`

    const mounted = await evaluate(probe)

    if (mounted.parts.some((present: boolean) => !present)) failures.push(`${id}: guide is missing a part`)

    if (mounted.panels !== 1) failures.push(`${id}: expected one mounted panel, found ${mounted.panels}`)

    if (mounted.controls === 0) failures.push(`${id}: panel mounted without controls`)

    // One knob by keyboard: its value text must change.
    const change = await evaluate(`(async () => {
      const root = document.querySelector('[data-device-playground="${id}"]')
      const sliders = [...root.querySelectorAll('[role=slider]')].filter((element) => element.getAttribute('aria-valuetext') && element.getAttribute('aria-disabled') !== 'true')
      if (sliders.length === 0) return JSON.stringify({ kind: 'none' })
      // A knob at an end of its range, or one that needs a sample, may not move: any one that does proves the panel is live.
      for (const slider of sliders) {
        slider.focus()
        const before = slider.getAttribute('aria-valuetext')
        for (const key of ['ArrowUp', 'ArrowDown', 'ArrowDown']) {
          slider.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
          ${frames}
          if (slider.getAttribute('aria-valuetext') !== before) return JSON.stringify({ kind: 'slider', label: slider.getAttribute('aria-label'), before, after: slider.getAttribute('aria-valuetext') })
        }
      }
      return JSON.stringify({ kind: 'slider-unchanged', label: sliders.length + ' sliders' })
    })()`)

    if (change.kind === 'none') {
      const label = buttonFallback.get(id)

      const clicked = label === undefined ? undefined : await evaluate(`(async () => {
        const root = document.querySelector('[data-device-playground="${id}"]')
        const before = root.innerHTML
        const button = [...root.querySelectorAll('button')].find((element) => element.textContent.trim().toUpperCase() === '${label}'.toUpperCase())
        if (!button) return JSON.stringify({ kind: 'no-button' })
        button.click()
        ${frames}
        return JSON.stringify({ kind: 'button', label: '${label}', changed: root.innerHTML !== before })
      })()`)

      if (clicked?.kind !== 'button' || !clicked.changed) failures.push(`${id}: no slider and the ${label ?? 'fallback'} button changed nothing`)
      results[id] = { mounted, change: clicked }
    } else {
      if (change.kind !== 'slider') failures.push(`${id}: slider ${change.label} did not change by keyboard`)
      results[id] = { mounted, change }
    }

    if (id === 'synth' || id === 'eq') await browser('screenshot', `article#${id}`, `${artifacts}/${id}-expanded.png`)

    // Closing and reopening must leave exactly one fresh panel.
    const reopened = await evaluate(`(async () => {
      const row = document.getElementById('${id}')
      const toggle = row.querySelector(':scope > button')
      toggle.click()
      ${frames}
      const closed = row.querySelectorAll('[data-device-playground]').length
      toggle.click()
      ${frames}
      return JSON.stringify({ closed, reopened: row.querySelectorAll('[data-device-playground]').length })
    })()`)

    if (reopened.closed !== 0 || reopened.reopened !== 1) failures.push(`${id}: collapse/reopen left ${reopened.closed} then ${reopened.reopened} panels`)

    await evaluate(`(async () => { document.getElementById('${id}').querySelector(':scope > button').click(); ${frames}; return JSON.stringify(true) })()`)
  }

  // At phone width a wide panel scrolls inside its container and the page itself does not overflow sideways.
  await browser('set', 'viewport', '390', '844', '2')
  await browser('open', `${baseUrl}/devices`)
  await browser('wait', 'article#synth')

  const phone = await evaluate(`(async () => {
    document.getElementById('synth').querySelector(':scope > button').click()
    ${frames}
    const root = document.querySelector('[data-device-playground="synth"]')
    return JSON.stringify({ pageOverflow: document.documentElement.scrollWidth > window.innerWidth, scrolls: root.parentElement.scrollWidth > root.parentElement.clientWidth })
  })()`)

  if (phone.pageOverflow) failures.push('390 px: the page scrolls sideways')

  if (!phone.scrolls) failures.push('390 px: the Synth panel does not scroll inside its container')

  const errors = await browser('errors')
  await writeFile(`${artifacts}/console-errors.txt`, errors)
  const errorLines = errors.split('\n').filter((line) => line.trim() !== '' && !line.startsWith('[warning]') && !line.includes('STRICT_READ_UNTRACKED') && !line.startsWith('  '))

  if (errorLines.length > 0) failures.push(`console or page errors: ${errorLines.slice(0, 5).join(' | ')}`)

  await writeFile(`${artifacts}/results.json`, JSON.stringify({ baseUrl, rows: rows.length, phone, results, failures }, null, 2))
} finally {
  await browser('close')
}

if (failures.length > 0) {
  console.error(`FAILED (${failures.length}):\n${failures.join('\n')}`)
  process.exit(1)
}

console.log(`PASSED: ${expected} rows, thumbnails, guides, live panels, keyboard changes, reopen, 390 px layout, no console errors. Artifacts in ${artifacts}`)
