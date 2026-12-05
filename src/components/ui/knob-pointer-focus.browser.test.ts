import { expect, test } from 'bun:test'
import { runBrowserFixture } from '~/test-support/browser-fixture-test-support'

test('real pointer clicks focus value controls for typed entry and arrows', async () => {
  const results = await runBrowserFixture(new URL('./knob-pointer-focus.browser-runtime.tsx', import.meta.url), {
    styled: true,
    interact: async (browser) => {
      for (const selector of ['[aria-label="Device amount"]', '[aria-label="Track pan"]', '[aria-label="Track volume"]']) {
        await browser('click', selector)
        await browser('eval', `window.__focusFixtureResults ??= {}; window.__focusFixtureResults[${JSON.stringify(selector)}] = document.activeElement === document.querySelector(${JSON.stringify(selector)})`)
        await browser('keyboard', 'type', '5')
        await browser('press', 'Enter')
        await browser('press', 'ArrowUp')
        await browser('eval', `window.__focusFixtureResults[${JSON.stringify(`${selector}-after-typing`)}] = document.activeElement === document.querySelector(${JSON.stringify(selector)})`)
      }

      await browser('eval', `const values = window.__focusFixtureValues(); window.__browserFixtureResults = {
        'device-knob-focused-after-real-click': window.__focusFixtureResults['[aria-label="Device amount"]'],
        'device-knob-keeps-focus-after-typing': window.__focusFixtureResults['[aria-label="Device amount"]-after-typing'],
        'device-knob-value-changed': values.knob !== 25,
        'pan-knob-focused-after-real-click': window.__focusFixtureResults['[aria-label="Track pan"]'],
        'pan-knob-keeps-focus-after-typing': window.__focusFixtureResults['[aria-label="Track pan"]-after-typing'],
        'pan-knob-value-changed': values.pan !== 0,
        'volume-slider-focused-after-real-click': window.__focusFixtureResults['[aria-label="Track volume"]'],
        'volume-slider-keeps-focus-after-typing': window.__focusFixtureResults['[aria-label="Track volume"]-after-typing'],
        'volume-slider-value-changed': values.volume !== 1
      }`)
    },
  })

  expect(results).toEqual({
    'device-knob-focused-after-real-click': true,
    'device-knob-keeps-focus-after-typing': true,
    'device-knob-value-changed': true,
    'pan-knob-focused-after-real-click': true,
    'pan-knob-keeps-focus-after-typing': true,
    'pan-knob-value-changed': true,
    'volume-slider-focused-after-real-click': true,
    'volume-slider-keeps-focus-after-typing': true,
    'volume-slider-value-changed': true,
  })
}, 120_000)
