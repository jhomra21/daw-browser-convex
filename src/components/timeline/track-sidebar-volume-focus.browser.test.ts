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

test('the first typed value on an off send keeps the send knob focused for the next key', async () => {
  const sendKnob = '[role="slider"][aria-label$="send Reverb"]'

  const results = await runBrowserFixture(new URL('./track-sidebar-volume-focus.browser-runtime.tsx', import.meta.url), {
    styled: true,
    interact: async (browser) => {
      await browser('click', sendKnob)
      await browser('press', '-')
      await browser('press', '1')
      await browser('press', '2')
      await browser('press', 'Enter')
      await browser('eval', `window.__browserFixtureResults = {
        'keeps-focus-after-first-send-commit': document.activeElement === document.querySelector('${sendKnob}'),
        'shows-first-send-value': document.querySelector('${sendKnob}')?.getAttribute('aria-valuetext') === '-12.0',
        'send-position-before-arrow-up': document.querySelector('${sendKnob}')?.getAttribute('aria-valuenow'),
      }`)
      await browser('press', 'ArrowUp')
      await browser('eval', `window.__browserFixtureResults['keeps-focus-after-arrow-up'] = document.activeElement === document.querySelector('${sendKnob}')`)
      await browser('eval', `window.__browserFixtureResults['arrow-up-changes-send-value'] = document.querySelector('${sendKnob}')?.getAttribute('aria-valuenow') !== window.__browserFixtureResults['send-position-before-arrow-up']`)
      await browser('eval', `delete window.__browserFixtureResults['send-position-before-arrow-up']`)
    },
  })

  expect(results).toEqual({
    'keeps-focus-after-first-send-commit': true,
    'shows-first-send-value': true,
    'keeps-focus-after-arrow-up': true,
    'arrow-up-changes-send-value': true,
  })
}, 120_000)
