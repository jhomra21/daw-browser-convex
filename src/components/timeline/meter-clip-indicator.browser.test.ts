import { expect, test } from 'bun:test'
import { runBrowserFixture } from '~/test-support/browser-fixture-test-support'

const clipped = (selector: string) => `document.querySelector('${selector}')?.getAttribute('data-clipped')`

test.each([
  ['Master', 'window.__emitMasterLevels'],
  ['Track 1', 'window.__emitTrackLevels'],
])('the %s clip indicator latches on a clipped meter frame and resets on click', async (name, emit) => {
  const indicator = `[aria-label="${name} clip indicator"]`

  const results = await runBrowserFixture(new URL('./meter-clip-indicator.browser-runtime.tsx', import.meta.url), {
    styled: true,
    viewport: { width: 800, height: 900 },
    interact: async (browser) => {
      await browser('eval', `window.__browserFixtureResults = { 'starts-unlit': ${clipped(indicator)} === 'false' }`)
      await browser('eval', `${emit}({ left: 0.4, right: 0.4, clipped: false })`)
      await browser('eval', `window.__browserFixtureResults['quiet-frame-stays-unlit'] = ${clipped(indicator)} === 'false'`)
      await browser('eval', `${emit}({ left: 1, right: 0.4, clipped: true })`)
      await browser('eval', `${emit}({ left: 0.2, right: 0.2, clipped: false })`)
      await browser('eval', `window.__browserFixtureResults['stays-lit-after-signal-drops'] = ${clipped(indicator)} === 'true'`)
      await browser('click', indicator)
      await browser('eval', `window.__browserFixtureResults['click-resets'] = ${clipped(indicator)} === 'false'`)
      await browser('eval', `${emit}({ left: 1, right: 1, clipped: true })`)
      await browser('eval', `window.__browserFixtureResults['relatches-on-next-clip'] = ${clipped(indicator)} === 'true'`)
    },
  })

  expect(results).toEqual({
    'starts-unlit': true,
    'quiet-frame-stays-unlit': true,
    'stays-lit-after-signal-drops': true,
    'click-resets': true,
    'relatches-on-next-clip': true,
  })
}, 120_000)
