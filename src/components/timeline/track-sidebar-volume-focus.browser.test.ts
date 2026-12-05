import { expect, test } from 'bun:test'
import { runBrowserFixture } from '~/test-support/browser-fixture-test-support'

const volumeSlider = '[aria-label="Track 1 volume"]'

test('a typed volume commit in the track header keeps the slider focused for the next key', async () => {
  const results = await runBrowserFixture(new URL('./track-sidebar-volume-focus.browser-runtime.tsx', import.meta.url), {
    styled: true,
    interact: async (browser) => {
      await browser('click', volumeSlider)
      await browser('eval', `window.__browserFixtureResults = { 'focused-after-real-click': document.activeElement === document.querySelector('${volumeSlider}') }`)
      await browser('press', '-')
      await browser('press', '6')
      await browser('press', 'Enter')
      await browser('eval', `window.__browserFixtureResults['keeps-focus-after-typed-commit'] = document.activeElement === document.querySelector('${volumeSlider}')`)
      await browser('eval', `window.__browserFixtureResults['shows-the-typed-volume'] = document.querySelector('${volumeSlider}')?.getAttribute('aria-valuetext') === '-6.0'`)
      await browser('press', 'ArrowUp')
      await browser('eval', `window.__browserFixtureResults['keeps-focus-after-arrow-up'] = document.activeElement === document.querySelector('${volumeSlider}')`)
    },
  })

  expect(results).toEqual({
    'focused-after-real-click': true,
    'keeps-focus-after-typed-commit': true,
    'shows-the-typed-volume': true,
    'keeps-focus-after-arrow-up': true,
  })
}, 120_000)
